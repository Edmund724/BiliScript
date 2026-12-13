package com.biliscript.android

import android.content.Context
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelAndJoin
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

internal class ReaderEvent(payload: JSONObject, val offset: Long = 0) {
    val requestId: String = payload.optString("requestId")
    val type: String = payload.getString("type")
    val clipKey: String = payload.getString("clipKey")
    val json: String = payload.toString()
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

internal suspend fun KeepAliveLease?.finish(run: suspend () -> ReaderEvent): ReaderEvent {
    var terminal: ReaderEvent? = null
    try {
        return run().also { terminal = it }
    } finally {
        this?.release(terminal)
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
    private val storage: NativeStorage = NativeStorage(context),
    private val http: NativeHttp = NativeHttp(),
    private val keepAlive: KeepAlivePort? = null
) {
    private val application = context.applicationContext
    private val jobs = SupervisorJob()
    private val scope = CoroutineScope(jobs + Dispatchers.Default)
    private val asrTasks = ConcurrentHashMap<String, AsrTask>()
    private var closed = false
    private val runtime = CoreRuntime(application, storage) {
        http.bind(this)
    }
    private val navigation = Mutex()
    private val runtimeAccess = Mutex()
    private val commands = ConcurrentHashMap<String, ReaderCommand>()
    private val current = MutableStateFlow<ReaderEvent?>(null)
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
        registerMobileCommands(application, storage, ::evaluate)
        registerHistoryCommands(runtimeAccess, current, ::evaluate)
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

    suspend fun dispatch(method: String, args: JSONArray): String {
        val command = commands[method] ?: error("当前版本不支持此阅读器命令，请检查可用功能。")
        return command(args)
    }

    fun activeTask(clipKey: String): Pair<String, String?>? =
        generations.activeTask(clipKey) ?: asrTasks[clipKey]?.let { "asr" to null }

    fun subscribe(clipKey: String) = flow {
        // 订阅建立后、快照取出前到达的增量已包含在快照中。
        val offsets = mutableMapOf<String, Long>()
        emitAll(events.onSubscription {
            val snapshot = runtimeAccess.withLock {
                current.value?.takeIf { it.clipKey == clipKey }?.let { generations.replay(translations.replay(it), offsets) }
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

    suspend fun open(input: String): ReaderEvent = navigation.withLock {
        val event = runtimeAccess.withLock {
            check(!closed) { "阅读器已关闭，请重新打开应用。" }
            readSnapshot(input).also { current.value = it }
        }
        // 快照按视频切换顺序发送，等待订阅者时允许其回调字幕命令。
        updates.emit(event)
        event
    }

    private suspend fun readSnapshot(input: String): ReaderEvent {
        val result = JSONObject(evaluate(
            "biliscriptCore.reader.open(${JSONObject.quote(input)}).then(JSON.stringify)",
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
            .put("noteDraft", result.getString("noteDraft"))
            .put("highlights", JSONArray())
        return snapshotEvent(clipKey, snapshot)
    }

    private fun snapshotEvent(clipKey: String, snapshot: JSONObject): ReaderEvent {
        val active = JSONArray()
        asrTasks[clipKey]?.let { active.put(it.snapshot()) }
        snapshot.put("activeTasks", active)
        return ReaderEvent(JSONObject()
            .put("type", "snapshot")
            .put("clipKey", clipKey)
            .put("snapshot", snapshot))
    }

    private fun refresh(clipKey: String, fields: JSONObject? = null) {
        val currentVideo = current.value?.takeIf { it.clipKey == clipKey } ?: return
        val snapshot = JSONObject(currentVideo.json).getJSONObject("snapshot")
        val clip = snapshot.getJSONObject("clip")
        if (fields != null && clip.getString("subtitleFetchState") != "ready") {
            fields.keys().forEach { clip.put(it, fields.get(it)) }
            snapshot.put("asrEligible", false)
        }
        current.value = snapshotEvent(clipKey, snapshot)
    }

    private suspend fun startAsr(task: JSONObject): String {
        val clipKey = task.getString("clipKey")
        fun eligibleSnapshot(): JSONObject {
            val currentVideo = current.value
            require(currentVideo != null && currentVideo.clipKey == clipKey) { "当前视频已切换，请重新打开视频。" }
            val snapshot = JSONObject(currentVideo.json).getJSONObject("snapshot")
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
        val running = AsrTask(application, storage, http.fork(), scope, request, clip)
        return keepAlive.submit(task, clip, running::cancel) { lease ->
            runtimeAccess.withLock {
                val snapshot = eligibleSnapshot()
                asrTasks[clipKey] = running
                current.value = snapshotEvent(clipKey, snapshot)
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
                runtimeAccess.withLock { refresh(clipKey) }
                publish(event)
            }
        } finally {
            withContext(NonCancellable) {
                runtimeAccess.withLock {
                    if (asrTasks.remove(clipKey, running)) refresh(clipKey, fields)
                }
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
            val event = JSONObject(checkNotNull(current.value).json)
            val snapshot = event.getJSONObject("snapshot")
            val clip = snapshot.getJSONObject("clip")
            if (clip.optString("selectedSubtitleId") != track.optString("trackId")) {
                snapshot.remove("secondary")
                clip.put("selectedSubtitleId", track.opt("trackId"))
                    .put("selectedSubtitleLang", track.opt("language"))
                    .put("subtitleBody", track.getJSONArray("body"))
                current.value = ReaderEvent(event)
            }
        }
    }

    private suspend fun evaluate(expression: String, message: String): String = try {
        runtime.evaluate(expression)
    } catch (cancelled: CancellationException) {
        current.value = null
        throw cancelled
    } catch (_: Exception) {
        error(message)
    }

    suspend fun close() = withContext(NonCancellable + Dispatchers.IO) {
        http.close()
        runtimeAccess.withLock {
            closed = true
            current.value = null
        }
        try {
            asrTasks.values.forEach { it.cancel() }
            generations.close()
            translations.close()
        } finally {
            jobs.cancelAndJoin()
            asrTasks.clear()
            try {
                runtime.close()
            } finally {
                storage.close()
            }
        }
    }
}
