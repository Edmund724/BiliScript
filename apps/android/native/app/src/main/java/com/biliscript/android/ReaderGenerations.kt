package com.biliscript.android

import android.content.Context
import com.biliscript.android.model.GENERAL_CHAT_CONTEXT_KEY
import com.biliscript.android.model.GENERAL_MAIN_STREAM_ID
import com.biliscript.mobile.reader.SubtitleIndexCache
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
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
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
    private val taskList: ReaderTaskList,
    private val transcribe: suspend (Generation, ChatTranscriptionRequest, (String) -> Unit) -> String,
    private val takeSteers: (String) -> JSONArray?,
    private val scheduleGeneralIndex: () -> Unit
) {
    private val lifetime = SupervisorJob()
    private val scope = CoroutineScope(lifetime + Dispatchers.Default)
    private val active = ConcurrentHashMap<TaskIdentity, Generation>()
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
            val request = decodeWorker<ChatTranscriptionRequest>(args.single() as String)
            transcribe(task, request) { message ->
                val event = task.event("chat")
                    .apply { putString("conversationId", task.conversationId) }
                    .apply {
                        putJson("event", buildJsonObject {
                            put("type", "notice")
                            put("data", message)
                        })
                    }
                session.events.trySend(event.toJsonObject().toString())
            }
        }
        function("__aiTranscriptMode") { args ->
            current().task.setTranscriptMode(args.single() as String)
            Unit
        }
        function("__aiDanmakuDigest") { args ->
            current().task.setDanmakuDigest(args.single() as? String)
            Unit
        }
        asyncFunction("__aiWaitForSummary") {
            compactions.waitForSummary(current().task)
        }
        asyncFunction("__aiSummaryAnchor") { args ->
            compactions.patch(current().task.compactionInput(), parseWorkerObject(args.single() as String))
            Unit
        }
        function("__aiComplete") { args ->
            val task = current().task
            if (task.conversationId != null) compactions.rememberBudget(task.compactionInput(), args.single() as String)
            task.finished.complete(false)
        }
    }

    suspend fun compactConversation(input: JsonObject): String {
        val request = decodeWorker<CompactionInput>(input)
        val id = request.conversationId
        val key = request.clipKey
        val target = if (id == GENERAL_MAIN_STREAM_ID && key == GENERAL_CHAT_CONTEXT_KEY && request.activeSegmentId.isNullOrBlank()) {
            val segmentId = runtimeAccess.withLock {
                evaluate(
                    WorkerScript.call("biliscriptCore.reader.history.latestGeneralSegment", "id => id ?? ''"),
                    "无法读取当前对话段，请重试。", "[]"
                )
            }
            if (segmentId.isBlank()) return "false"
            request.copy(activeSegmentId = segmentId)
        } else request
        if (compactions.awaitBackground(target)) return "true"
        return runtimeAccess.withLock {
            check(lifetime.isActive && !chatBusy(key, id, target.activeSegmentId)) {
                "当前对话正在生成，请等待完成后再压缩。"
            }
            compactions.schedule(target, manual = true)
        }.await().toString()
    }

    private fun chats(key: String, conversationId: String?, segmentId: String?) =
        active.values.asSequence().filter {
            it.kind == "chat" && it.key == key &&
                (conversationId == null || it.conversationId == conversationId) &&
                (segmentId == null || it.task.activeSegmentId == segmentId)
        }

    fun chatBusy(key: String, conversationId: String, segmentId: String?) =
        chats(key, conversationId, segmentId).any()

    fun activeTask(key: String, conversationId: String?): Pair<String, String?>? =
        (chats(key, conversationId, null).singleOrNull()
            ?: active.values.find { it.key == key && it.kind == "overview" })?.let { it.kind to it.conversationId }

    fun activeChatPreview(key: String, conversationId: String?, segmentId: String?): JSONObject? =
        chats(key, conversationId, segmentId).singleOrNull()?.preview(mutableMapOf())

    private fun generalChatClipJson(): JsonObject = buildJsonObject {
        put("isVideoContext", false)
        put("title", "通用对话")
        put("url", "")
        put("subtitleBody", buildJsonArray {})
        put("hotComments", buildJsonArray {})
    }

    suspend fun start(input: JsonObject): String {
        val payload = decodeWorker<GenerationTaskPayload>(input)
        val key = payload.clipKey
        val kind = payload.kind
        val id = payload.requestId
        val identity = TaskIdentity(key, id)
        val isGeneralChat = key == GENERAL_CHAT_CONTEXT_KEY && kind == "chat"
        fun available(): ReaderEvent? {
            val snapshot = if (isGeneralChat) {
                null
            } else {
                val currentSnapshot = current.value
                require(currentSnapshot != null && currentSnapshot.clipKey == key) { "当前视频已切换，请重新打开视频。" }
                currentSnapshot
            }
            val busy = if (kind == "chat") {
                !isGeneralChat && chatBusy(key, checkNotNull(payload.conversationId), null)
            } else active.values.any { it.key == key && it.kind == kind }
            check(lifetime.isActive && !active.containsKey(identity) && !busy) { "当前任务仍在生成，请等待完成或先停止生成。" }
            return snapshot
        }
        if (kind == "chat") {
            require(!payload.conversationId.isNullOrBlank() &&
                payload.messages.lastOrNull()?.role == "user") {
                "缺少对话或提问内容，请重新发送。"
            }
        }
        val inputFields = LinkedHashMap<String, JsonElement>(input)
        if (!isGeneralChat) inputFields.remove("activeSegmentId")
        val clip = if (isGeneralChat) {
            available()
            generalChatClipJson()
        } else {
            val currentClip = checkNotNull(available()).payload.getJSONObject("snapshot").getJSONObject("clip").toWorkerJsonObject()
            if (kind == "chat") {
                inputFields.remove("chatClip")
                payload.chatClip as? JsonObject ?: currentClip
            } else currentClip
        }
        if (kind == "chat" && !isGeneralChat) {
            val text = payload.messages.lastOrNull()?.userInput.orEmpty()
            val hasBody = ((clip["subtitleBody"] as? JsonArray)?.size ?: 0) > 0
            require(hasBody || sharedReadingTarget(text) != null) {
                "未获取到视频字幕，请先获取字幕或完成转写再提问。"
            }
        }
        val task = GenerationTask(inputFields, payload)
        val generation = Generation(task, http.fork())
        return keepAlive.submit(task.toJsonObject().toOrgJsonObject(), clip.toOrgJsonObject(), generation::stop) { lease ->
            runtimeAccess.withLock {
                available()
                if (kind == "overview") {
                    storage.acquire(generation, key)
                } else {
                    val prepared = try {
                        evaluate(
                            WorkerScript.call("biliscriptCore.reader.history.beginGeneration"),
                            "无法读取对话，请检查设备存储后重试。",
                            buildJsonArray {
                                add(task.toJsonObject())
                                add(clip)
                            }.toJsonText()
                        )
                    } catch (cancelled: CancellationException) {
                        // beginGeneration 可能已取得缓存锁，但任务尚未交给后台执行。
                        withContext(NonCancellable) {
                            finish(generation, null)
                        }
                        throw cancelled
                    }
                    val state = parseWorkerObject(prepared)
                    state.stringOrNull("activeSegmentId")?.let(task::setGeneralSegment)
                    task.setTranscriptMode(state.stringOrNull("transcriptMode"))
                }
                generation.job = scope.launch(start = CoroutineStart.LAZY) {
                    publish(run(generation, clip, lease))
                }
                active[identity] = generation
                taskList.start(ReaderTaskEntry(
                    key, id, kind, clip.stringOrNull("title").orEmpty(), clip.stringOrNull("url").orEmpty(),
                    generation.conversationId, segmentId = task.activeSegmentId
                ))
                generation.job.start()
            }
        }
    }

    private suspend fun finish(task: Generation, result: JsonElement?) = evaluate(
        WorkerScript.call("biliscriptCore.reader.history.finish"),
        "无法保存生成结果，请检查存储空间。",
        buildJsonArray {
            add(JsonPrimitive(task.key))
            add(JsonPrimitive(task.kind))
            add(result ?: JsonNull)
            add(task.transcriptMode?.let(::JsonPrimitive) ?: JsonNull)
            add(task.danmakuDigest ?: JsonNull)
            add(JsonPrimitive(task.id))
        }.toJsonText()
    )

    suspend fun cancel(task: TaskIdentity): Boolean {
        val generation = active[task] ?: runtimeAccess.withLock { active[task] } ?: return false
        generation.stop()
        generation.job.join()
        return true
    }

    fun replay(event: ReaderEvent, offsets: MutableMap<String, Long>): ReaderEvent {
        val tasks = active.values.filter { it.key == event.clipKey }
        if (tasks.isEmpty()) return event
        return event.editSnapshot { snapshot ->
            val activeTasks = snapshot.editActiveTasks()
            tasks.filter { it.kind == "chat" }.singleOrNull()?.let { snapshot.put("conversationId", it.conversationId) }
            tasks.forEach { activeTasks.put(it.preview(offsets)) }
        }
    }

    fun replayActiveEvent(clipKey: String, offsets: MutableMap<String, Long>): ReaderEvent? {
        if (clipKey != GENERAL_CHAT_CONTEXT_KEY) return null
        val tasks = chats(clipKey, null, null).toList()
        if (tasks.isEmpty()) return null
        val snapshot = JSONObject()
            .put("clip", generalChatClipJson().toOrgJsonObject())
            .put("asrEligible", false)
            .put("conversationId", GENERAL_MAIN_STREAM_ID)
            .put("highlights", JSONArray())
            .put("activeTasks", JSONArray(tasks.map { it.preview(offsets) }))
        return ReaderEvent(
            JSONObject()
                .put("type", "snapshot")
                .put("clipKey", clipKey)
                .put("snapshot", snapshot)
        )
    }

    private suspend fun run(task: Generation, clip: JsonObject, lease: KeepAliveLease?) = lease.finish { release ->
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
            release(ReaderEvent(terminal.toJsonObject().toOrgJsonObject()))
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
                    val saved = finish(task, result)
                    if (saved == "null") return@withLock
                    if (result != null) scheduleGeneralIndex()
                    if (lifetime.isActive && saved == "true" && terminal.payload.event?.checkHistory == true) {
                        compactions.schedule(task.compactionInput(), manual = false)
                    }
                }
                if (result != null) {
                    if (task.kind == "chat") current.updateSnapshot(task.key, "conversationId", task.conversationId)
                    else current.updateSnapshot(task.key) { snapshot ->
                        snapshot.put("overview", result.toOrgJsonValue())
                        task.danmakuDigest?.let { digest ->
                            snapshot.editClip().put("danmakuDigest", digest.toOrgJsonObject()).put("danmakuStatus", "present")
                        }
                    }
                }
            } catch (_: Exception) {
                terminal = task.failed("无法保存生成结果，请检查设备存储空间后重试。")
            } finally {
                active.remove(TaskIdentity(task.key, task.id), task)
            }
        }
        ReaderEvent(terminal.toJsonObject().toOrgJsonObject()).also {
            taskList.finish(it)
            diagnostic.complete(it)
        }
    }

    private suspend fun generate(
        task: Generation, clip: JsonObject, lease: KeepAliveLease?, diagnostic: FeedbackLog.Task
    ): GenerationEvent = coroutineScope {
        val events = Channel<String>(Channel.UNLIMITED)
        var terminal: GenerationEvent? = null
        val stream = launch {
            for (raw in events) {
                val event = GenerationEvent.parse(raw)
                val previous = task.progress
                if (task.accept(event)) {
                    if (task.progress != previous) {
                        taskList.progress(task.key, task.id, task.progress)
                        lease?.update(task.progress)
                    }
                    publish(ReaderEvent(event.toJsonObject().toOrgJsonObject(), task.offset))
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
            """, buildJsonArray {
                add(task.layerInput)
                add(clip)
            }.toJsonText())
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
