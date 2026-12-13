package com.biliscript.android

import android.content.Context
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.emitAll
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.onSubscription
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

internal class ReaderHost(
    context: Context,
    private val storage: NativeStorage = NativeStorage(context),
    private val http: NativeHttp = NativeHttp()
) {
    private val runtime = CoreRuntime(context) {
        storage.bind(this)
        http.bind(this)
    }
    private val navigation = Mutex()
    private val runtimeAccess = Mutex()
    private val commands = ConcurrentHashMap<String, ReaderCommand>()
    private val current = MutableStateFlow<ReaderEvent?>(null)
    private val updates = MutableSharedFlow<ReaderEvent>(extraBufferCapacity = 1)

    private val translations = ReaderTranslations(
        context.applicationContext, http, runtimeAccess, current, ::evaluate, ::publish
    )

    private val generations = ReaderGenerations(
        context.applicationContext, storage, http, runtimeAccess, current, ::evaluate, ::publish
    )

    val state = current.asStateFlow()
    val events = updates.asSharedFlow()

    init {
        registerMobileCommands(context.applicationContext, storage, ::evaluate)
        registerHistoryCommands(runtimeAccess, current, ::evaluate)
        register("startTask") { args ->
            val task = args.getJSONObject(0)
            when (task.getString("kind")) {
                "translation" -> translations.start(task)
                "overview", "chat" -> generations.start(task)
                else -> error("当前版本不支持此任务，请检查可用功能。")
            }
        }
        register("cancelTask") { args ->
            val task = args.getJSONObject(0)
            if (generations.cancel(task)) "null" else translations.cancel(task)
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

    fun subscribe(clipKey: String) = flow {
        // 订阅建立后、快照取出前到达的增量已包含在快照中。
        val offsets = mutableMapOf<String, Long>()
        emitAll(events.onSubscription {
            val snapshot = runtimeAccess.withLock {
                current.value?.takeIf { it.clipKey == clipKey }?.let { generations.replay(translations.replay(it), offsets) }
            }
            if (snapshot != null) emit(snapshot)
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
        val clip = result.getJSONObject("clip")
        val snapshot = JSONObject()
            .put("clip", clip)
            .put("pages", result.optJSONArray("pages"))
            .put("secondary", result.optJSONObject("secondary"))
            .put("conversationId", result.opt("conversationId"))
            .put("overview", result.get("overview"))
            .put("noteDraft", result.getString("noteDraft"))
            .put("highlights", JSONArray())
            .put("activeTasks", JSONArray())
        return ReaderEvent(JSONObject()
            .put("type", "snapshot")
            .put("clipKey", clipKey)
            .put("snapshot", snapshot))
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

    suspend fun close() = withContext(NonCancellable) {
        generations.close()
        translations.close()
        runtimeAccess.withLock {
            current.value = null
            try {
                runtime.close()
            } finally {
                http.close()
                storage.close()
            }
        }
    }
}
