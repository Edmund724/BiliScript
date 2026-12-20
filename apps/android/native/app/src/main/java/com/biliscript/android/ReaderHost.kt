package com.biliscript.android

import android.content.Context
import com.biliscript.android.auth.registerAuthCommands
import com.biliscript.android.model.ReaderSnapshotModel
import com.biliscript.android.model.VideoClip
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelAndJoin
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
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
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

private fun JSONArray.taskArgument(): JSONObject {
    val task = opt(0)
    require(length() == 1 && task is JSONObject &&
        !(task.opt("clipKey") as? String).isNullOrBlank() &&
        !(task.opt("requestId") as? String).isNullOrBlank()
    ) { "任务参数无效，请指定视频标识和请求编号。" }
    return task
}

internal class ReaderHost(
    context: Context,
    internal val storage: NativeStorage = NativeStorage(context),
    private val http: NativeHttp = NativeHttp(),
    private val keepAlive: KeepAlivePort? = null
) {
    private val application = context.applicationContext
    private val jobs = SupervisorJob()
    private val scope = CoroutineScope(jobs + Dispatchers.Default)
    private val asrTasks = ConcurrentHashMap<String, AsrTask>()
    private val asrRuntimes = AsrTask.runtimes(application, storage)
    private var closed = false
    private val navigation = Mutex()
    private val runtimeAccess = Mutex()
    private val commands = ConcurrentHashMap<String, ReaderCommand>()
    private val current = MutableStateFlow<ReaderEvent?>(null)
    private val runtime = CoreRuntime(application, storage, session = CoreRuntime.Session(http) { current.value = null })
    private val updates = MutableSharedFlow<ReaderEvent>(extraBufferCapacity = 1)

    private val translations = ReaderTranslations(
        application, http, runtimeAccess, current, ::evaluate, ::publish
    )

    private val generations = ReaderGenerations(
        application, storage, http, keepAlive, runtimeAccess, current, ::evaluate, ::publish
    )

    val state = current.asStateFlow()
    val events = updates.asSharedFlow()

    init {
        registerMobileCommands(application, storage, current, ::evaluate)
        registerHistoryCommands(runtimeAccess, current, ::evaluate)
        registerAuthCommands()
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
                    val key = JSONObject.quote(args.getString(0))
                    voice.evaluate(
                        "biliscriptCore.transcribeDictation($key, __winterInput()).then(JSON.stringify)",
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
                        "biliscriptCore.resolvePlayback(JSON.parse(__winterInput())).then(JSON.stringify)",
                        args.getJSONObject(0).toString()
                    )
                } finally {
                    lookup.close()
                }
            }
        }
        register("startTask") { args ->
            val task = args.taskArgument()
            when (task.opt("kind")) {
                "asr" -> startAsr(task)
                "translation" -> translations.start(task)
                "overview", "chat" -> generations.start(task)
                else -> error("当前版本不支持此任务，请检查可用功能。")
            }
        }
        register("cancelTask") { args ->
            val task = args.taskArgument()
            val asr = asrTasks[task.getString("clipKey")]
            if (asr != null && asr.requestId == task.getString("requestId")) {
                withContext(NonCancellable + Dispatchers.IO) { asr.cancel() }
            } else if (!generations.cancel(task)) {
                translations.cancel(task)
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

    fun activeTask(clipKey: String): Pair<String, String?>? =
        generations.activeTask(clipKey) ?: asrTasks[clipKey]?.let { "asr" to null }

    fun activeChatPreview(clipKey: String): JSONObject? = generations.activeChatPreview(clipKey)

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
            asrTasks[clipKey]?.replayPreview()?.let { emit(it) }
        }.filter {
            it.clipKey == clipKey && (it.offset == 0L || it.offset > (offsets[it.requestId] ?: 0L))
        })
    }

    suspend fun publish(event: ReaderEvent) {
        require(event.type != "snapshot") { "只有打开视频时才能切换阅读器快照，请调用 open。" }
        updates.emit(event)
    }

    suspend fun readForShare(input: String): VideoClip = runtimeAccess.withLock {
        check(!closed) { "阅读器已关闭，请重新打开应用。" }
        val result = JSONObject(evaluate(
            "biliscriptCore.reader.readForShare(${JSONObject.quote(input)}).then(JSON.stringify)",
            "无法读取字幕，请检查视频链接、访问权限和网络连接。"
        ))
        VideoClip.fromJson(result.getString("clipKey"), result.getJSONObject("clip"))
    }

    suspend fun open(input: String): ReaderEvent = navigation.withLock {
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
            // JS 的字幕轨来源与原生快照必须一起切换。
            withContext(NonCancellable) {
                evaluate("biliscriptCore.reader.finishOpen(${JSONObject.quote(clipKey)}), 'null'", "无法切换视频，请重新打开。")
                synchronized(asrTasks) {
                    updateActiveAsr(clipKey, snapshot)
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
        val result = JSONObject(evaluate(
            "biliscriptCore.reader.prepareOpen(${JSONObject.quote(input)}).then(JSON.stringify)",
            "无法读取 B 站视频信息，请检查视频链接、访问权限和网络连接。"
        ))
        val clipKey = result.getString("clipKey")
        val snapshot = JSONObject()
            .put("clip", result.getJSONObject("clip"))
            .put("asrEligible", result.getBoolean("asrEligible"))
            .put("pages", result.optJSONArray("pages"))
            .put("secondary", result.optJSONObject("secondary"))
            .put("conversationId", result.opt("conversationId"))
            .put("overview", result.get("overview"))
            .put("highlights", result.optJSONArray("highlights") ?: JSONArray())
        return clipKey to snapshot
    }

    private fun updateActiveAsr(clipKey: String, snapshot: JSONObject) {
        val active = JSONArray()
        asrTasks[clipKey]?.let { active.put(it.snapshot()) }
        snapshot.put("activeTasks", active)
    }

    private fun refresh(clipKey: String, fields: JSONObject? = null) = current.updateSnapshot(clipKey) { snapshot ->
        if (fields != null && snapshot.getJSONObject("clip").getString("subtitleFetchState") != "ready") {
            val clip = snapshot.editClip()
            fields.keys().forEach { clip.put(it, fields.get(it)) }
            snapshot.put("asrEligible", false)
        }
        updateActiveAsr(clipKey, snapshot)
    }

    private suspend fun startAsr(task: JSONObject): String {
        val clipKey = task.getString("clipKey")
        fun eligibleSnapshot(): JSONObject {
            val currentVideo = current.value
            require(currentVideo != null && currentVideo.clipKey == clipKey) { "当前视频已切换，请重新打开视频。" }
            val snapshot = currentVideo.payload.getJSONObject("snapshot")
            require(snapshot.getBoolean("asrEligible")) { "仅可转写已确认无字幕且可完整访问的视频，请检查字幕列表和访问权限。" }
            require(!asrTasks.containsKey(clipKey)) { "该视频正在转写，请等待完成或取消后重试。" }
            return snapshot
        }
        val request = JSONObject()
            .put("clipKey", clipKey)
            .put("requestId", task.getString("requestId"))
        for (name in listOf("providerId", "language")) {
            val option = task.opt(name) ?: continue
            require(option is String) { "转写参数无效，请检查平台编号和语言。" }
            request.put(name, option)
        }
        val clip = eligibleSnapshot().getJSONObject("clip")
        val running = AsrTask(application, storage, http.fork(), asrRuntimes, scope, request, clip)
        return keepAlive.submit(task, clip, running::cancel) { lease ->
            // 转写使用独立引擎，登记和停止不应等待其他视频的网络请求。
            synchronized(asrTasks) {
                eligibleSnapshot()
                asrTasks[clipKey] = running
                refresh(clipKey)
                scope.launch(start = CoroutineStart.UNDISPATCHED) {
                    publish(lease.finish { runAsr(running, lease) })
                }
            }
        }
    }

    private suspend fun runAsr(running: AsrTask, lease: KeepAliveLease?): ReaderEvent {
        val clipKey = running.clipKey
        var fields: JSONObject? = null
        try {
            fields = running.run(lease) { event ->
                refresh(clipKey)
                publish(event)
            }
        } finally {
            fun finish() = synchronized(asrTasks) {
                if (asrTasks.remove(clipKey, running)) refresh(clipKey, fields)
            }
            // 同一视频可能正在重新读取字幕缓存，成稿要在打开完成后再合入。
            if (fields == null) finish() else withContext(NonCancellable) {
                runtimeAccess.withLock { finish() }
            }
        }
        return running.terminal(fields)
    }

    suspend fun loadSubtitles(clipKey: String, trackId: String? = null): String = runtimeAccess.withLock {
        require(clipKey == current.value?.clipKey) { "当前视频已切换，请重新打开视频。" }
        val args = JSONArray().put(clipKey)
        if (trackId != null) args.put(trackId)
        evaluate(
            "biliscriptCore.reader.loadSubtitles(...$args).then(JSON.stringify)",
            "无法读取指定字幕，请检查轨道和网络连接后重试。"
        ).also { json ->
            val track = JSONObject(json)
            current.updateSnapshot(clipKey) { snapshot ->
                val clip = snapshot.editClip()
                val body = track.getJSONArray("body")
                val restored = track.optJSONObject("secondary")
                if (restored != null) {
                    snapshot.put("secondary", restored)
                } else if (snapshot.has("secondary") && (
                    clip.optString("selectedSubtitleId") != track.optString("trackId") ||
                        clip.optJSONArray("subtitleBody")?.toString() != body.toString()
                )) {
                    snapshot.remove("secondary")
                }
                clip.put("selectedSubtitleId", track.opt("trackId"))
                    .put("selectedSubtitleLang", track.opt("language"))
                    .put("timestampsReliable", track.getBoolean("timestampsReliable"))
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
            synchronized(asrTasks) { current.value = null }
        }
        try {
            asrTasks.values.forEach { it.cancel() }
            generations.close()
            translations.close()
        } finally {
            jobs.cancelAndJoin()
            asrTasks.clear()
            try {
                asrRuntimes.close()
                runtime.close()
            } finally {
                storage.close()
            }
        }
    }
}
