package com.biliscript.android

import android.content.Context
import com.biliscript.android.model.GENERAL_CHAT_CONTEXT_KEY
import com.biliscript.mobile.reader.SubtitleIndexCache
import com.dokar.quickjs.binding.asyncFunction
import com.dokar.quickjs.binding.function
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

internal class ReaderGenerations(
    context: Context,
    private val storage: NativeStorage,
    private val http: NativeHttp,
    private val keepAlive: KeepAlivePort?,
    private val runtimeAccess: Mutex,
    private val current: MutableStateFlow<ReaderEvent?>,
    private val evaluate: suspend (String, String, String) -> String,
    private val publish: suspend (ReaderEvent) -> Unit,
    private val transcribe: suspend (Generation, JSONObject, (String) -> Unit) -> String,
    private val takeSteers: (String) -> JSONArray?
) {
    private val lifetime = SupervisorJob()
    private val scope = CoroutineScope(lifetime + Dispatchers.Default)
    private val active = ConcurrentHashMap<Pair<String, String>, Generation>()
    private val feedback = storage.feedback
    private val compactions = ReaderCompactions(context, storage, http, scope, runtimeAccess, evaluate)

    private class Session(val task: Generation, val events: Channel<String>, val diagnostic: FeedbackLog.Task)

    private val subtitleIndex = SubtitleIndexCache()
    private val runtimes = TaskRuntimes<Session>(context, storage) { current ->
        function("__readSubtitleIndex") { subtitleIndex.read(it.single() as String) }
        function("__writeSubtitleIndex") { subtitleIndex.write(it[0] as String, it[1] as String) }
        NativeHttp.bind(this) { current().task.network }
        bindDiagnostics { current().diagnostic }
        function("__aiEvent") { args ->
            current().events.trySend(args.single() as String)
            Unit
        }
        asyncFunction("__aiTakeSteers") {
            val task = current().task
            withContext(Dispatchers.Main.immediate) {
                if (task.finished.isCompleted) "[]" else takeSteers(task.id)?.toString() ?: "[]"
            }
        }
        asyncFunction("__aiWaitStop") { current().task.finished.await() }
        asyncFunction("__aiTranscribe") { args ->
            val session = current()
            val task = session.task
            check(task.kind == "chat")
            transcribe(task, JSONObject(args.single() as String)) { message ->
                val event = task.event("chat").put("conversationId", task.conversationId)
                    .put("event", JSONObject().put("type", "notice").put("data", message))
                session.events.trySend(event.toString())
            }
        }
        function("__aiTranscriptMode") { args ->
            current().task.input.put("transcriptMode", args.single() as String)
            Unit
        }
        function("__aiDanmakuDigest") { args ->
            val raw = args.single() as? String
            val input = current().task.input
            if (raw.isNullOrBlank()) input.remove("danmakuDigest")
            else input.put("danmakuDigest", JSONObject(raw))
            Unit
        }
        asyncFunction("__aiSummaryAnchor") { args ->
            val task = current().task
            compactions.patch(task.key, checkNotNull(task.conversationId), JSONObject(args.single() as String))
            Unit
        }
        function("__aiComplete") { args ->
            val task = current().task
            task.conversationId?.let { compactions.rememberBudget(it, args.single() as String) }
            task.finished.complete(false)
        }
    }

    suspend fun compactConversation(input: JSONObject): String {
        val id = input.getString("conversationId")
        val key = input.getString("clipKey")
        if (compactions.awaitBackground(id)) return "true"
        return runtimeAccess.withLock {
            check(lifetime.isActive && active[key to "chat"]?.conversationId != id) {
                "当前对话正在生成，请等待完成后再压缩。"
            }
            compactions.schedule(input, manual = true)
        }.await().toString()
    }

    fun activeTask(key: String): Pair<String, String?>? =
        (active[key to "chat"] ?: active[key to "overview"])?.let { it.kind to it.conversationId }

    fun activeChatPreview(clipKey: String): JSONObject? =
        active[clipKey to "chat"]?.preview(mutableMapOf())

    private fun generalChatClipJson(): JSONObject = JSONObject()
        .put("isVideoContext", false)
        .put("title", "通用对话")
        .put("url", "")
        .put("subtitleBody", JSONArray())
        .put("hotComments", JSONArray())

    suspend fun start(input: JSONObject): String {
        val key = input.getString("clipKey")
        val kind = input.getString("kind")
        val id = input.getString("requestId")
        val isGeneralChat = key == GENERAL_CHAT_CONTEXT_KEY && kind == "chat"
        fun available(): ReaderEvent? {
            val snapshot = if (isGeneralChat) {
                null
            } else {
                val currentSnapshot = current.value
                require(currentSnapshot != null && currentSnapshot.clipKey == key) { "当前视频已切换，请重新打开视频。" }
                currentSnapshot
            }
            check(lifetime.isActive && !active.containsKey(key to kind) &&
                active.values.none { it.key == key && it.id == id }) { "当前任务仍在生成，请等待完成或先停止生成。" }
            return snapshot
        }
        if (kind == "chat") {
            val messages = input.getJSONArray("messages")
            require(input.getString("conversationId").isNotBlank() &&
                messages.optJSONObject(messages.length() - 1)?.optString("role") == "user") {
                "缺少对话或提问内容，请重新发送。"
            }
        }
        val clip = if (isGeneralChat) {
            available()
            generalChatClipJson()
        } else {
            val currentClip = checkNotNull(available()).payload.getJSONObject("snapshot").getJSONObject("clip")
            if (kind == "chat") input.remove("chatClip") as? JSONObject ?: currentClip else currentClip
        }
        if (kind == "chat" && !isGeneralChat) {
            val messages = input.getJSONArray("messages")
            val text = messages.getJSONObject(messages.length() - 1).optString("userInput")
            require((clip.optJSONArray("subtitleBody")?.length() ?: 0) > 0 || sharedReadingTarget(text) != null) {
                "未获取到视频字幕，请先获取字幕或完成转写再提问。"
            }
        }
        val task = Generation(input, http.fork())
        return keepAlive.submit(input, clip, task::stop) { lease ->
            runtimeAccess.withLock {
                available()
                if (kind == "overview") {
                    storage.acquire(task, key)
                } else {
                    val mode = try {
                        evaluate(
                            "biliscriptCore.reader.history.begin(...JSON.parse(__winterInput())).then(mode => mode ?? '')",
                            "无法读取对话，请检查设备存储后重试。", JSONArray().put(input).put(clip).toString()
                        )
                    } catch (cancelled: CancellationException) {
                        // begin 可能已取得缓存锁，但任务尚未交给后台执行。
                        withContext(NonCancellable) {
                            finish(JSONArray().put(key).put(kind).put(JSONObject.NULL))
                        }
                        throw cancelled
                    }
                    input.put("transcriptMode", mode.ifEmpty { null })
                }
                task.job = scope.launch(start = CoroutineStart.LAZY) {
                    publish(run(task, clip, lease))
                }
                active[key to kind] = task
                task.job.start()
            }
        }
    }

    private suspend fun finish(args: JSONArray) = evaluate(
        "biliscriptCore.reader.history.finish(...JSON.parse(__winterInput())).then(JSON.stringify)",
        "无法保存生成结果，请检查存储空间。", args.toString()
    )

    suspend fun cancel(input: JSONObject): Boolean {
        val key = input.getString("clipKey")
        val id = input.getString("requestId")
        fun find() = active.values.find { it.key == key && it.id == id }
        val task = find() ?: runtimeAccess.withLock { find() } ?: return false
        task.stop()
        task.job.join()
        return true
    }

    fun replay(event: ReaderEvent, offsets: MutableMap<String, Long>): ReaderEvent {
        val tasks = active.values.filter { it.key == event.clipKey }
        if (tasks.isEmpty()) return event
        return event.editSnapshot { snapshot ->
            val activeTasks = snapshot.editActiveTasks()
            for (task in tasks) {
                task.conversationId?.let { snapshot.put("conversationId", it) }
                activeTasks.put(task.preview(offsets))
            }
        }
    }

    fun replayActiveEvent(clipKey: String, offsets: MutableMap<String, Long>): ReaderEvent? {
        if (clipKey != GENERAL_CHAT_CONTEXT_KEY) return null
        val task = active[clipKey to "chat"] ?: return null
        val snapshot = JSONObject()
            .put("clip", generalChatClipJson())
            .put("asrEligible", false)
            .put("conversationId", task.conversationId)
            .put("highlights", JSONArray())
            .put("activeTasks", JSONArray().put(task.preview(offsets)))
        return ReaderEvent(
            JSONObject()
                .put("type", "snapshot")
                .put("clipKey", clipKey)
                .put("snapshot", snapshot)
        )
    }

    private suspend fun run(task: Generation, clip: JSONObject, lease: KeepAliveLease?) = lease.finish { release ->
        val diagnostic = feedback.task(task.kind)
        var terminal = try {
            compactions.prepare(task)
            if (task.finished.isCompleted) task.event("cancelled") else generate(task, clip, lease, diagnostic)
        } catch (_: Exception) {
            task.failed(task.network.failureMessage("AI 或搜索服务", "生成失败，请检查 AI 平台、密钥和网络连接后重试。"))
        } finally {
            task.network.close()
        }
        task.finished.complete(false)
        if (task.finished.await()) {
            // 保存已停止的回答仍需共享引擎，资源清理完即可退出前台服务。
            terminal = task.event("cancelled")
            release(ReaderEvent(terminal))
        }
        runtimeAccess.withLock {
            try {
                val result = if (task.kind == "overview") {
                    try {
                        task.result(terminal)?.also { storage.history.saveOverview(task.key, it.toString()) }
                    } finally {
                        storage.release(task, task.key)
                    }
                } else task.result(terminal)
                if (task.kind == "chat") {
                    val saved = finish(JSONArray()
                        .put(task.key)
                        .put(task.kind)
                        .put(result)
                        .put(task.input.opt("transcriptMode"))
                        .put(task.input.opt("danmakuDigest")))
                    if (saved == "null") return@withLock
                    if (lifetime.isActive && saved == "true" && terminal.optJSONObject("event")?.optBoolean("checkHistory") == true) {
                        compactions.schedule(task.input, manual = false)
                    }
                }
                if (result != null) {
                    if (task.kind == "chat") current.updateSnapshot(task.key, "conversationId", task.conversationId)
                    else current.updateSnapshot(task.key) { snapshot ->
                        snapshot.put("overview", result)
                        task.input.optJSONObject("danmakuDigest")?.let { digest ->
                            snapshot.editClip().put("danmakuDigest", digest).put("danmakuStatus", "present")
                        }
                    }
                }
            } catch (_: Exception) {
                terminal = task.failed("无法保存生成结果，请检查设备存储空间后重试。")
            } finally {
                active.remove(task.key to task.kind, task)
            }
        }
        ReaderEvent(terminal).also { diagnostic.complete(it) }
    }

    private suspend fun generate(
        task: Generation, clip: JSONObject, lease: KeepAliveLease?, diagnostic: FeedbackLog.Task
    ): JSONObject = coroutineScope {
        val events = Channel<String>(Channel.UNLIMITED)
        var terminal: JSONObject? = null
        val stream = launch {
            for (raw in events) {
                val event = JSONObject(raw)
                val previous = task.progress
                if (task.accept(event)) {
                    if (task.progress != previous) lease?.update(task.progress)
                    publish(ReaderEvent(event, task.offset))
                } else terminal = event
            }
        }
        val error = try {
            // 同一 QuickJS 实例串行求值，停止信号须在当前求值内唤醒 AbortController。
            runtimes.evaluate(Session(task, events, diagnostic), """
                (async () => {
                    const [task, clip] = JSON.parse(__winterInput());
                    let stopped = false;
                    __aiWaitStop().then(cancel => {
                        if (cancel) {
                            stopped = true;
                            biliscriptCore.abortGeneration();
                        }
                    });
                    try {
                        const config = await biliscriptCore.generationConfig(task).catch(() => null);
                        if (!config) {
                            __diagnostic("failure", "config");
                            return "无法读取 AI 配置，请在设置中检查平台、模型和密钥后重试。";
                        }
                        if (!stopped) await biliscriptCore.generate(
                            task, clip, config, __aiTranscriptMode, __aiDanmakuDigest, __aiSummaryAnchor
                        );
                        return "";
                    } catch (error) {
                        if (error?.message?.startsWith("费用确认：")) return error.message;
                        throw error;
                    } finally {
                        __aiComplete(JSON.stringify(task.budgetState ?? {}));
                    }
                })()
            """, JSONArray().put(task.input).put(clip).toString())
        } finally {
            events.close()
            stream.join()
        }
        if (error.isNotBlank()) task.failed(error) else checkNotNull(terminal)
    }

    suspend fun close() {
        runtimeAccess.withLock {
            lifetime.complete()
            compactions.cancel()
            active.values.forEach { it.stop() }
        }
        lifetime.join()
        subtitleIndex.close()
        compactions.close()
        runtimes.close()
    }
}
