package com.biliscript.android

import android.content.Context
import com.biliscript.android.auth.registerAuthCommands
import com.biliscript.android.model.AsrRecovery
import com.biliscript.android.model.ReaderSnapshotModel
import com.biliscript.android.model.VideoClip
import com.biliscript.mobile.core.ReadingInput
import com.biliscript.mobile.core.decodeReadingInput
import com.biliscript.mobile.reader.PartSearchRequest
import com.biliscript.mobile.reader.parsePartSearchResults
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.emitAll
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.onSubscription
import kotlinx.coroutines.launch
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import org.json.JSONArray
import org.json.JSONObject

private fun JSONObject.shallowCopy() = JSONObject(this, keys().asSequence().toList().toTypedArray())

internal fun JSONObject.editClip(): JSONObject =
    getJSONObject("clip").shallowCopy().also { put("clip", it) }

internal fun JSONArray.shallowCopy(): JSONArray {
    val copy = JSONArray()
    for (index in 0 until length()) copy.put(get(index))
    return copy
}

internal fun JSONObject.editActiveTasks(): JSONArray =
    getJSONArray("activeTasks").shallowCopy().also { put("activeTasks", it) }

internal class ReaderEvent private constructor(
    val payload: JSONObject,
    val offset: Long,
    previous: ReaderEvent?
) {
    constructor(payload: JSONObject, offset: Long = 0) : this(payload, offset, null)

    val requestId: String = payload.optString("requestId")
    val type: String = payload.getString("type")
    val clipKey: String = payload.getString("clipKey")
    val snapshotModel: ReaderSnapshotModel? = ReaderSnapshotModel.fromEventJson(payload, previous)
    val json: String by lazy { payload.toString() }

    // 已发布的字段由各代快照共享，嵌套写入须先用 editClip 或 editActiveTasks 分离。
    fun editSnapshot(edit: (JSONObject) -> Unit): ReaderEvent {
        val next = payload.getJSONObject("snapshot").shallowCopy()
        edit(next)
        return ReaderEvent(payload.shallowCopy().put("snapshot", next), offset, this)
    }
}

internal typealias ReaderCommand = suspend (JSONArray) -> String

// Android 要求在提交任务的界面仍可见时申请保活，不能先等待共享 QuickJS 的锁。
internal suspend fun KeepAlivePort?.submit(
    input: JSONObject,
    clip: JSONObject,
    cancel: () -> Unit,
    schedule: suspend (KeepAliveLease?) -> Unit
): String {
    var lease: KeepAliveLease? = null
    try {
        lease = this?.acquire(input, clip, cancel)
        schedule(lease)
        return "null"
    } catch (error: Throwable) {
        try {
            cancel()
        } finally {
            lease?.release()
        }
        throw error
    }
}

internal suspend fun KeepAliveLease?.finish(run: suspend (release: (ReaderEvent) -> Unit) -> ReaderEvent): ReaderEvent {
    var held = this
    var terminal: ReaderEvent? = null
    try {
        terminal = run { stopped ->
            val lease = held
            held = null
            lease?.release(stopped)
        }
        return terminal
    } finally {
        held?.release(terminal)
    }
}

private fun JSONArray.taskArgument(): JsonObject {
    val raw = if (length() == 1) opt(0) as? JSONObject else null
    val task = raw?.toWorkerJsonObject()
    val identity = task?.let { runCatching { decodeWorker<TaskIdentity>(it) }.getOrNull() }
    require(identity != null && identity.clipKey.isNotBlank() && identity.requestId.isNotBlank()) {
        "任务参数无效，请指定视频标识和请求编号。"
    }
    return checkNotNull(task)
}

internal class ReaderHost(
    context: Context,
    internal val storage: NativeStorage = NativeStorage(context),
    internal val http: NativeHttp = NativeHttp(),
    private val keepAlive: KeepAlivePort? = null
) {
    private val application = context.applicationContext
    private val jobs = SupervisorJob()
    private val scope = CoroutineScope(jobs + Dispatchers.Default)
    private val subtitleTasks = ConcurrentHashMap<String, SubtitleTask>()
    // 取消短链或图文请求会销毁对应的 QuickJS 引擎，须与当前视频的字幕会话隔离。
    private val readingRuntimes = TaskRuntimes<NativeHttp>(application, storage) { current ->
        NativeHttp.bind(this, current)
    }
    private val speechRuntimes = speechRuntimes(application, storage)
    private val subtitleRuntimes = SubtitleTask.runtimes(application, storage)
    private var closed = false
    private val navigation = Mutex()
    private val runtimeAccess = Mutex()
    private val commands = ConcurrentHashMap<String, ReaderCommand>()
    private val current = MutableStateFlow<ReaderEvent?>(null)
    // 主阅读器复用同一个引擎，runtimeAccess 保证同一时刻只有一个字幕请求持有诊断上下文。
    private var subtitleDiagnostic: FeedbackLog.Task? = null
    private val runtime = CoreRuntime(application, storage, session = CoreRuntime.Session(http) { current.value = null }) {
        bindDiagnostics { subtitleDiagnostic }
    }
    private val updates = MutableSharedFlow<ReaderEvent>(extraBufferCapacity = 1)
    private val taskList = ReaderTaskList()
    val tasks = taskList.entries

    private val translations = ReaderTranslations(
        application, storage.feedback, http, runtimeAccess, current, ::evaluate, ::publish, taskList
    )

    private val steerSources = mutableMapOf<String, () -> JSONArray>()
    private val generations = ReaderGenerations(
        application, storage, http, keepAlive, runtimeAccess, current, ::evaluate, ::publish,
        taskList = taskList,
        transcribe = ::transcribeForChat,
        takeSteers = { id -> steerSources[id]?.invoke() },
        scheduleGeneralIndex = ::scheduleGeneralIndex
    )

    fun bindChatSteers(requestId: String, source: (() -> JSONArray)?) {
        if (source == null) steerSources.remove(requestId) else steerSources[requestId] = source
    }

    val state = current.asStateFlow()
    val events = updates.asSharedFlow()

    private val indexRequests = Channel<Unit>(Channel.CONFLATED)

    internal fun scheduleGeneralIndex() {
        indexRequests.trySend(Unit)
    }

    init {
        scope.launch {
            for (request in indexRequests) {
                try {
                    val done = runtimeAccess.withLock {
                        if (closed) return@launch
                        evaluate(
                            "biliscriptCore.reader.history.backfillGeneralIndex().then(JSON.stringify)",
                            "无法更新对话索引。"
                        )
                    }
                    if (done == "false") scheduleGeneralIndex()
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (_: Exception) {
                    // 原文仍可检索；下一次打开或保存对话时继续补建。
                }
            }
        }
        registerMobileCommands(application, storage, current, ::evaluate)
        registerHistoryCommands(runtimeAccess, current, ::evaluate)
        register("canCompactConversation") { args ->
            evaluate(
                WorkerScript.call("biliscriptCore.reader.history.canCompactConversation"),
                "无法读取对话，请检查设备存储空间后重试。", args.toString()
            )
        }
        register("compactConversation") { args ->
            generations.compactConversation(args.getJSONObject(0).toWorkerJsonObject())
        }
        registerAuthCommands()
        register("speechSettings") { args ->
            evaluate(
                WorkerScript.callSingle("biliscriptCore.speechSettings"),
                "无法访问语音合成设置，请重试。", args.getJSONObject(0).toString()
            )
        }
        register("prepareSpeech") { args ->
            evaluate("biliscriptCore.prepareSpeech(__winterInput()).then(JSON.stringify)", "无法读取朗读设置，请重试。", args.getString(0))
        }
        register("prepareDictation") {
            evaluate("biliscriptCore.prepareDictation().then(JSON.stringify)", "无法读取语音输入设置，请重试。")
        }
        register("confirmDictation") { args ->
            evaluate(
                "biliscriptCore.confirmDictation(__winterInput()).then(JSON.stringify)",
                "无法保存语音输入授权，请重新确认。", args.getString(0)
            )
        }
        register("transcribeDictation") { args ->
            // 取消听写必须能独立中止 HTTP，同时保留阅读器会话和正在生成的回答。
            http.fork().use { network ->
                val voice = CoreRuntime(application, storage, session = CoreRuntime.Session(network) {})
                try {
                    val key = WorkerScript.quote(args.getString(0))
                    val before = WorkerScript.quote(args.getString(2))
                    val after = WorkerScript.quote(args.getString(3))
                    voice.evaluate(
                        "biliscriptCore.transcribeDictation($key, __winterInput(), $before, $after).then(JSON.stringify)",
                        args.getString(1)
                    )
                } finally {
                    voice.close()
                }
            }
        }
        register("resolvePlayback") { args ->
            // 取消 QuickJS 求值会销毁引擎，识别任务不能连带销毁当前阅读器的字幕会话。
            http.fork().use { network ->
                val lookup = CoreRuntime(application) { network.bind(this) }
                try {
                    lookup.evaluate(
                        WorkerScript.callSingle("biliscriptCore.resolvePlayback"),
                        args.getJSONObject(0).toString()
                    )
                } finally {
                    lookup.close()
                }
            }
        }
        register("startTask") { args ->
            val task = args.taskArgument()
            when (task.stringOrNull("kind")) {
                "asr" -> startSubtitleTask(task)
                "translation" -> translations.start(task)
                "overview", "chat" -> generations.start(task)
                else -> error("当前版本不支持此任务，请检查可用功能。")
            }
        }
        register("discardAsrRecovery") { args ->
            val key = args.getString(0)
            withContext(Dispatchers.IO) {
                synchronized(subtitleTasks) {
                    require(!subtitleTasks.containsKey(key)) { "正在转写，请先取消任务。" }
                    storage.discardAsrRecovery(key, args.getLong(1))
                    current.updateSnapshot(key) { it.setAsrRecovery(null) }
                }
            }
            "null"
        }
        register("cancelTask") { args ->
            val task = args.taskArgument()
            val identity = decodeWorker<TaskIdentity>(task)
            val subtitle = subtitleTasks[identity.clipKey]
            if (subtitle != null && subtitle.requestId == identity.requestId) {
                withContext(NonCancellable + Dispatchers.IO) { subtitle.cancel() }
            } else if (!generations.cancel(identity)) {
                translations.cancel(identity)
            }
            "null"
        }
        register("loadSubtitles") { args ->
            val clipKey = args.opt(0)
            val trackId = args.opt(1)
            require(args.length() in 1..2 && clipKey is String && (trackId == null || trackId is String)) {
                "字幕请求参数无效，请指定视频标识和可选的字幕轨道编号。"
            }
            loadSubtitles(clipKey, trackId)
        }
    }

    fun register(method: String, command: ReaderCommand) {
        check(commands.putIfAbsent(method, command) == null) { "阅读器命令已注册，请检查模块配置。" }
    }

    internal suspend fun evaluateCore(script: String): String = runtimeAccess.withLock {
        check(!closed) { "阅读器已关闭，请重新打开应用。" }
        runtime.evaluate(script)
    }

    suspend fun dispatch(method: String, args: JSONArray): String {
        val command = commands[method] ?: error("当前版本不支持此阅读器命令，请检查可用功能。")
        return command(args)
    }

    suspend fun synthesizeSpeech(
        id: String,
        text: String,
        diagnostic: FeedbackLog.Task,
        rate: Double? = null
    ): SpeechAudioResult = http.fork().use { network ->
        val task = SpeechTask(network, diagnostic)
        val args = JSONArray().put(id).put(text)
        if (rate != null) args.put(rate)
        val error = speechRuntimes.evaluate(
            task, "biliscriptCore.synthesizeSpeech(...JSON.parse(__winterInput()))", args.toString()
        )
        if (error.isNotBlank()) throw SpeechFailure(error)
        SpeechAudioResult(checkNotNull(task.result), task.speedApplied)
    }

    suspend fun previewSpeechDraft(
        provider: JSONObject,
        apiKey: String,
        text: String,
        rate: Double? = null
    ): SpeechAudioResult =
        http.fork().use { network ->
            val task = SpeechTask(network, storage.feedback.task("speech"))
            val draft = JSONObject().put("provider", provider).put("apiKey", apiKey)
            val args = JSONArray().put(draft).put(text)
            if (rate != null) args.put(rate)
            val error = speechRuntimes.evaluate(
                task,
                "biliscriptCore.previewSpeechDraft(...JSON.parse(__winterInput()))",
                args.toString()
            )
            if (error.isNotBlank()) throw SpeechFailure(error)
            SpeechAudioResult(checkNotNull(task.result), task.speedApplied)
        }

    suspend fun listSpeechVoices(provider: JSONObject, apiKey: String): JSONArray =
        http.fork().use { network ->
            val task = SpeechTask(network, storage.feedback.task("speech"))
            val draft = JSONObject().put("provider", provider).put("apiKey", apiKey)
            val raw = speechRuntimes.evaluate(
                task,
                "JSON.stringify(await biliscriptCore.listSpeechVoices(...JSON.parse(__winterInput())))",
                JSONArray().put(draft).toString()
            )
            val result = JSONObject(raw)
            val err = result.optString("error")
            if (err.isNotBlank()) throw SpeechFailure(err)
            result.optJSONArray("voices") ?: JSONArray()
        }

    fun activeTask(clipKey: String, conversationId: String? = null): Pair<String, String?>? =
        generations.activeTask(clipKey, conversationId?.takeIf(String::isNotBlank)) ?: subtitleTasks[clipKey]?.let { it.kind to null }

    fun chatBusy(key: String, conversationId: String, segmentId: String?) =
        generations.chatBusy(key, conversationId, segmentId)

    fun activeChatPreview(clipKey: String, conversationId: String? = null, segmentId: String? = null): JSONObject? =
        generations.activeChatPreview(clipKey, conversationId, segmentId)

    fun subscribe(clipKey: String) = flow {
        // 订阅建立后、快照取出前到达的增量已包含在快照中。
        val offsets = mutableMapOf<String, Long>()
        emitAll(events.onSubscription {
            val snapshot = runtimeAccess.withLock {
                current.value?.takeIf { it.clipKey == clipKey }
                    ?.let { generations.replay(translations.replay(it, offsets), offsets) }
                    ?: generations.replayActiveEvent(clipKey, offsets)
            }
            if (snapshot != null) emit(snapshot)
            subtitleTasks[clipKey]?.replayPreview()?.let { emit(it) }
        }.filter {
            it.clipKey == clipKey && (it.offset == 0L || it.offset > (offsets[it.requestId] ?: 0L))
        })
    }

    suspend fun publish(event: ReaderEvent) {
        require(event.type != "snapshot") { "只有打开视频时才能切换阅读器快照，请调用 open。" }
        updates.emit(event)
    }

    private suspend fun <T> observeSubtitle(operation: suspend FeedbackLog.Task.() -> T) =
        storage.feedback.observe("subtitle") {
            subtitleDiagnostic = this
            try {
                operation()
            } finally {
                subtitleDiagnostic = null
            }
        }

    private suspend fun readVideo(expression: String, message: String): JsonObject = observeSubtitle {
        val result = parseWorkerObject(evaluate(expression, message))
        val clip = result["clip"] as? JsonObject
        finish(failed = clip?.stringOrNull("subtitleFetchState") == "error")
        result
    }

    suspend fun resolveReadingInput(input: String): ReadingInput = http.fork().use { network ->
        val result = try {
            readingRuntimes.evaluate(
                network, "biliscriptCore.reader.resolveReadingInput(__winterInput()).then(JSON.stringify)", input
            )
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            error("无法读取 B 站内容，请检查链接、访问权限和网络后重试。")
        }
        decodeReadingInput(result)
    }

    suspend fun searchParts(clipKey: String, request: PartSearchRequest) = http.fork().use { network ->
        val json = try {
            network.runSessionCommand {
                readingRuntimes.evaluate(
                    network,
                    "biliscriptCore.reader.searchParts(${WorkerScript.quote(clipKey)}, JSON.parse(__winterInput())).then(JSON.stringify)",
                    request.json()
                )
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            error("无法搜索分 P 字幕，请检查视频访问权限和网络后重试。")
        }
        parsePartSearchResults(json)
    }

    suspend fun readForShare(input: String): VideoClip = runtimeAccess.withLock {
        check(!closed) { "阅读器已关闭，请重新打开应用。" }
        val result = readVideo(
            "biliscriptCore.reader.readForShare(${WorkerScript.quote(input)}).then(JSON.stringify)",
            "无法读取字幕，请检查视频链接、访问权限和网络连接。"
        )
        val key = result.stringOrNull("clipKey")
            ?: error("无法读取字幕，请检查视频链接、访问权限和网络连接。")
        val clip = (result["clip"] as? JsonObject)?.toOrgJsonObject()
            ?: error("无法读取字幕，请检查视频链接、访问权限和网络连接。")
        withContext(Dispatchers.IO) { recordVisit(key, clip) }
        VideoClip.fromJson(key, clip)
    }

    private fun recordVisit(key: String, clip: JSONObject) {
        val bvid = clip.optString("bvid")
        val title = clip.optString("title").ifEmpty { bvid }
        val label = if (clip.optInt("pageCount") > 1 && bvid.startsWith("BV")) {
            val part = "P${clip.getInt("pageIndex")} ${clip.optString("pageTitle")}".trimEnd()
            listOf(title, part).filter(String::isNotEmpty).joinToString(" · ")
        } else title
        storage.history.visit(key, label, clip.getString("url"), clip.optString("author"), clip.optString("coverUrl"))
    }

    suspend fun open(input: String, expectedClip: String? = null): ReaderEvent = navigation.withLock {
        val event = runtimeAccess.withLock {
            check(!closed) { "阅读器已关闭，请重新打开应用。" }
            val (clipKey, snapshot) = try {
                readSnapshot(input).also { currentCoroutineContext().ensureActive() }
            } catch (error: CancellationException) {
                withContext(NonCancellable) {
                    evaluate("biliscriptCore.reader.finishOpen(null), 'null'", "无法释放视频信息，请重新打开。")
                }
                throw error
            }
            if (expectedClip != null) {
                val cues = snapshot.getJSONObject("clip").optJSONArray("subtitleBody")
                if (clipKey != expectedClip || cues == null || cues.length() == 0) {
                    evaluate("biliscriptCore.reader.finishOpen(null), 'null'", "无法释放视频信息，请重新打开。")
                    error("目标分 P 已变化或字幕不可用，请重新搜索。")
                }
            }
            // JS 的字幕轨来源与原生快照必须一起切换。
            withContext(NonCancellable) {
                withContext(Dispatchers.IO) { recordVisit(clipKey, snapshot.getJSONObject("clip")) }
                evaluate(
                    "biliscriptCore.reader.finishOpen(${WorkerScript.quote(clipKey)}), 'null'",
                    "无法切换视频，请重新打开。"
                )
                synchronized(subtitleTasks) {
                    updateActiveSubtitles(clipKey, snapshot)
                    ReaderEvent(JSONObject()
                        .put("type", "snapshot")
                        .put("clipKey", clipKey)
                        .put("snapshot", snapshot)).also { current.value = it }
                }
            }
        }
        // 快照按视频切换顺序发送，等待订阅者时允许其回调字幕命令。
        updates.emit(event)
        event
    }

    private suspend fun readSnapshot(input: String): Pair<String, JSONObject> {
        val result = readVideo(
            "biliscriptCore.reader.prepareOpen(${WorkerScript.quote(input)}).then(JSON.stringify)",
            "无法读取 B 站视频信息，请检查视频链接、访问权限和网络连接。"
        )
        val clipKey = result.stringOrNull("clipKey")
            ?: error("无法读取 B 站视频信息，请检查视频链接、访问权限和网络连接。")
        val clip = (result["clip"] as? JsonObject)?.toOrgJsonObject()
            ?: error("无法读取 B 站视频信息，请检查视频链接、访问权限和网络连接。")
        val pages = (result["pages"] as? JsonArray)?.toOrgJsonValue()
        val secondary = (result["secondary"] as? JsonObject)?.toOrgJsonObject()
        val offline = result["offline"]
        return withContext(Dispatchers.IO) {
            val history = storage.history
            val snapshot = JSONObject()
                .put("clip", clip)
                .put("asrEligible", result.booleanOrNull("asrEligible") ?: false)
                .apply {
                    if (offline != null) put("offline", offline.toOrgJsonValue())
                    if (pages != null) put("pages", pages)
                    if (secondary != null) put("secondary", secondary)
                }
                .put("conversationId", history.latestConversation(clipKey))
                .put("overview", history.overview(clipKey)?.let(::JSONObject) ?: JSONObject.NULL)
                .put("highlights", JSONArray(history.loadHighlights(clipKey)))
            if (snapshot.getBoolean("asrEligible")) snapshot.setAsrRecovery(storage.asrRecoveries()[clipKey])
            clipKey to snapshot
        }
    }

    private fun updateActiveSubtitles(clipKey: String, snapshot: JSONObject) {
        val active = JSONArray()
        subtitleTasks[clipKey]?.let { active.put(it.snapshot()) }
        snapshot.put("activeTasks", active)
    }

    private fun refresh(
        clipKey: String,
        fields: SubtitleTaskResult? = null,
        recovery: AsrRecovery? = null
    ) = current.updateSnapshot(clipKey) { snapshot ->
        snapshot.setAsrRecovery(recovery)
        if (fields != null && snapshot.getJSONObject("clip").getString("subtitleFetchState") != "ready") {
            val clip = snapshot.editClip()
            val values = fields.raw.toOrgJsonObject()
            values.keys().forEach { clip.put(it, values.get(it)) }
            snapshot.put("asrEligible", false)
        }
        updateActiveSubtitles(clipKey, snapshot)
    }

    private suspend fun startSubtitleTask(task: JsonObject): String {
        val clipKey = task.stringOrNull("clipKey")
            ?: error("任务参数无效，请指定视频标识和请求编号。")
        val kind = task.stringOrNull("kind") ?: ""
        fun eligibleSnapshot(): JSONObject {
            val currentVideo = current.value
            require(currentVideo != null && currentVideo.clipKey == clipKey) { "当前视频已切换，请重新打开视频。" }
            val snapshot = currentVideo.payload.getJSONObject("snapshot")
            require(snapshot.getBoolean("asrEligible")) { "仅可为已确认无字幕且可完整访问的视频生成字幕，请检查字幕列表和访问权限。" }
            require(!subtitleTasks.containsKey(clipKey)) { "该视频正在生成字幕，请等待完成或取消后重试。" }
            return snapshot
        }
        val start = try {
            decodeWorker<SubtitleTaskStart>(task)
        } catch (error: Exception) {
            throw IllegalArgumentException("转写参数无效，请检查平台编号和语言。", error)
        }
        val request = SubtitleTaskRequest(
            kind = kind,
            clipKey = start.clipKey,
            requestId = start.requestId,
            providerId = start.providerId,
            language = start.language
        )
        val clip = eligibleSnapshot().getJSONObject("clip")
        val running = SubtitleTask(
            application, storage, http.fork(), subtitleRuntimes, scope, request, clip.toWorkerJsonObject()
        )
        return keepAlive.submit(task.toOrgJsonObject(), clip, running::cancel) { lease ->
            // 字幕任务使用独立引擎，登记和停止不应等待其他视频的网络请求。
            synchronized(subtitleTasks) {
                eligibleSnapshot()
                val recovery = storage.asrRecoveries()[clipKey]
                if (recovery?.updatedAt != start.resumeAt) {
                    refresh(clipKey, recovery = recovery)
                    error("转写进度已变化，请在字幕页核对后手动继续。")
                }
                subtitleTasks[clipKey] = running
                refresh(clipKey)
                taskList.start(ReaderTaskEntry(clipKey, start.requestId, kind, clip.optString("title"), clip.optString("url")))
                scope.launch(start = CoroutineStart.UNDISPATCHED) {
                    publish(lease.finish { runSubtitleTask(running, lease) })
                }
            }
        }
    }

    private suspend fun transcribeForChat(
        chat: Generation,
        input: ChatTranscriptionRequest,
        progress: (String) -> Unit
    ): String {
        if (chat.finished.isCompleted) return "已停止回答。"
        val clipKey = input.clipKey
        val request = SubtitleTaskRequest(
            kind = "asr",
            clipKey = clipKey,
            requestId = "asr-${chat.id}",
            reuseTranscript = true
        )
        val (running, owned) = synchronized(subtitleTasks) {
            subtitleTasks[clipKey]?.let { return@synchronized it to false }
            if (storage.asrRecoveries().containsKey(clipKey)) return "该视频有未完成的转写，请打开对应视频，在字幕页手动继续。"
            SubtitleTask(application, storage, http.fork(), subtitleRuntimes, scope, request, input.clip).also {
                subtitleTasks[clipKey] = it
                refresh(clipKey)
                taskList.start(ReaderTaskEntry(
                    clipKey, request.requestId, request.kind,
                    input.clip.stringOrNull("title").orEmpty(), input.clip.stringOrNull("url").orEmpty()
                ))
            } to true
        }
        val terminal = if (owned) {
            // 对话持有前台服务，停止回答时只取消它启动的转写。
            coroutineScope {
                val stop = launch(Dispatchers.IO) {
                    chat.finished.await()
                    running.cancel()
                }
                try {
                    runSubtitleTask(running, null, progress).also { publish(it) }
                } finally {
                    stop.cancel()
                }
            }
        } else {
            select<ReaderEvent?> {
                chat.finished.onAwait { null }
                running.completion.onAwait { it }
            }
        }
        return when (terminal?.type) {
            "asr-ready" -> ""
            "failed" -> terminal.payload.getString("error")
            else -> "语音转写已取消，未读取视频正文。"
        }
    }

    private suspend fun runSubtitleTask(
        running: SubtitleTask,
        lease: KeepAliveLease?,
        onProgress: (String) -> Unit = {}
    ): ReaderEvent {
        val clipKey = running.clipKey
        var fields: SubtitleTaskResult? = null
        try {
            fields = running.run(lease) { event ->
                refresh(clipKey)
                val message = event.payload.getString("message")
                taskList.progress(clipKey, running.requestId, message)
                onProgress(message)
                publish(event)
            }
        } finally {
            fun finish() = synchronized(subtitleTasks) {
                if (subtitleTasks.remove(clipKey, running)) {
                    val recovery = if (fields == null) storage.asrRecoveries()[clipKey] else null
                    refresh(clipKey, fields, recovery)
                }
            }
            // 同一视频可能正在重新读取字幕缓存，成稿要在打开完成后再合入。
            if (fields == null) finish() else withContext(NonCancellable) {
                runtimeAccess.withLock { finish() }
            }
        }
        return running.terminal(fields).also {
            taskList.finish(it)
            running.diagnostic.complete(it)
            running.completion.complete(it)
        }
    }

    suspend fun loadSubtitles(clipKey: String, trackId: String? = null): String = runtimeAccess.withLock {
        require(clipKey == current.value?.clipKey) { "当前视频已切换，请重新打开视频。" }
        val args = buildJsonArray {
            add(JsonPrimitive(clipKey))
            if (trackId != null) add(JsonPrimitive(trackId))
        }
        observeSubtitle {
            evaluate(
                WorkerScript.call("biliscriptCore.reader.loadSubtitles"),
                "无法读取指定字幕，请检查轨道和网络连接后重试。",
                args.toJsonText()
            ).also { finish(failed = false) }
        }.also { json ->
            val track = decodeWorker<LoadedSubtitles>(json)
            current.updateSnapshot(clipKey) { snapshot ->
                val clip = snapshot.editClip()
                val body = track.body.toOrgJsonArray()
                val restored = track.secondary?.toOrgJsonObject()
                if (restored != null) {
                    snapshot.put("secondary", restored)
                } else if (snapshot.has("secondary") && (
                    clip.optString("selectedSubtitleId") != track.trackId.orEmpty() ||
                        clip.optJSONArray("subtitleBody")?.toString() != body.toString()
                )) {
                    snapshot.remove("secondary")
                }
                clip.put("selectedSubtitleId", track.trackId)
                    .put("selectedSubtitleLang", track.language)
                    .put("timestampsReliable", track.timestampsReliable)
                    .put("subtitleBody", body)
            }
        }
    }

    private suspend fun evaluate(expression: String, message: String, json: String? = null): String = try {
        runtime.evaluate(expression, json)
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        error(message)
    }

    suspend fun close() = withContext(NonCancellable + Dispatchers.IO) {
        http.close()
        runtimeAccess.withLock {
            closed = true
            synchronized(subtitleTasks) { current.value = null }
        }
        try {
            subtitleTasks.values.forEach { it.cancel() }
            generations.close()
            translations.close()
        } finally {
            jobs.cancelAndJoin()
            subtitleTasks.clear()
            try {
                readingRuntimes.close()
                speechRuntimes.close()
                subtitleRuntimes.close()
                runtime.close()
            } finally {
                storage.close()
            }
        }
    }
}
