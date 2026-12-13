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
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.onSubscription
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

internal class ReaderEvent(payload: JSONObject) {
    val type: String = payload.getString("type")
    val clipKey: String = payload.getString("clipKey")
    val json: String = payload.toString()
}

internal typealias ReaderCommand = suspend (JSONArray) -> String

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
    private val http: NativeHttp = NativeHttp()
) {
    private val application = context.applicationContext
    private val jobs = SupervisorJob()
    private val scope = CoroutineScope(jobs + Dispatchers.Default)
    private val tasks = ConcurrentHashMap<String, AsrTask>()
    private var asrEligible = false
    private var closed = false
    private val runtime = CoreRuntime(application, storage) {
        http.bind(this)
    }
    private val navigation = Mutex()
    private val runtimeAccess = Mutex()
    private val commands = ConcurrentHashMap<String, ReaderCommand>()
    private val current = MutableStateFlow<ReaderEvent?>(null)
    private val updates = MutableSharedFlow<ReaderEvent>(extraBufferCapacity = 1)

    val state = current.asStateFlow()
    val events = updates.asSharedFlow()

    init {
        register("startTask") { args ->
            startTask(args.taskArgument())
            "null"
        }
        register("cancelTask") { args ->
            val id = args.taskArgument()
            cancelTask(id.getString("clipKey"), id.getString("requestId"))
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

    fun subscribe(clipKey: String) = events.onSubscription {
        current.value?.let { emit(it) }
        tasks[clipKey]?.replayPreview()?.let { emit(it) }
    }.filter { it.clipKey == clipKey }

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
        asrEligible = result.getBoolean("asrEligible")
        return snapshot(result.getString("clipKey"), result.getJSONObject("clip"))
    }

    private fun snapshot(clipKey: String, clip: JSONObject): ReaderEvent {
        val active = JSONArray()
        tasks[clipKey]?.let { active.put(it.snapshot()) }
        val snapshot = JSONObject()
            .put("clip", clip)
            .put("overview", JSONObject.NULL)
            .put("noteDraft", "")
            .put("highlights", JSONArray())
            .put("activeTasks", active)
        return ReaderEvent(JSONObject()
            .put("type", "snapshot")
            .put("clipKey", clipKey)
            .put("snapshot", snapshot))
    }

    private fun refresh(clipKey: String, fields: JSONObject? = null) {
        val currentVideo = current.value?.takeIf { it.clipKey == clipKey } ?: return
        val clip = JSONObject(currentVideo.json).getJSONObject("snapshot").getJSONObject("clip")
        if (fields != null && clip.getString("subtitleFetchState") != "ready") {
            fields.keys().forEach { clip.put(it, fields.get(it)) }
            asrEligible = false
        }
        current.value = snapshot(clipKey, clip)
    }

    private suspend fun startTask(task: JSONObject): Unit = runtimeAccess.withLock {
        require(task.opt("kind") == "asr") { "当前仅支持语音转写，请检查任务类型。" }
        val clipKey = task.getString("clipKey")
        val currentVideo = current.value
        require(currentVideo != null && currentVideo.clipKey == clipKey) { "当前视频已切换，请重新打开视频。" }
        require(asrEligible) { "仅可转写已确认无字幕且可完整访问的视频，请检查字幕列表和访问权限。" }
        require(!tasks.containsKey(clipKey)) { "该视频正在转写，请等待完成或取消后重试。" }
        val request = JSONObject()
            .put("clipKey", clipKey)
            .put("requestId", task.getString("requestId"))
        for (name in listOf("providerId", "language")) {
            val option = task.opt(name) ?: continue
            require(option is String) { "转写参数无效，请检查平台编号和语言。" }
            request.put(name, option)
        }
        val clip = JSONObject(currentVideo.json).getJSONObject("snapshot").getJSONObject("clip")
        val running = AsrTask(application, storage, http.fork(), scope, request, clip)
        tasks[clipKey] = running
        current.value = snapshot(clipKey, clip)
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            val fields = running.run { event ->
                runtimeAccess.withLock { refresh(clipKey) }
                publish(event)
            }
            runtimeAccess.withLock {
                tasks.remove(clipKey, running)
                refresh(clipKey, fields)
            }
            publish(running.terminal(fields))
        }
    }

    private suspend fun cancelTask(clipKey: String, requestId: String) {
        val task = tasks[clipKey]?.takeIf { it.requestId == requestId } ?: return
        withContext(NonCancellable + Dispatchers.IO) { task.cancel() }
    }

    suspend fun loadSubtitles(clipKey: String, trackId: String? = null): String = runtimeAccess.withLock {
        require(clipKey == current.value?.clipKey) { "当前视频已切换，请重新打开视频。" }
        val args = JSONArray().put(clipKey)
        if (trackId != null) args.put(trackId)
        evaluate(
            "biliscriptCore.reader.loadSubtitles(...$args).then(JSON.stringify)",
            "无法读取指定字幕，请检查轨道和网络连接后重试。"
        )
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
            tasks.values.forEach { it.cancel() }
        } finally {
            jobs.cancelAndJoin()
            tasks.clear()
            try {
                runtime.close()
            } finally {
                storage.close()
            }
        }
    }
}
