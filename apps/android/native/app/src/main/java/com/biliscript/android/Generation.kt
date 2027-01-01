package com.biliscript.android

import android.os.SystemClock
import com.biliscript.mobile.chat.chatToolResultProgress
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Job
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.encodeToJsonElement
import org.json.JSONObject

internal fun assistantMessageId(requestId: String): String = "assistant_$requestId"

internal class GenerationTask(
    fields: LinkedHashMap<String, JsonElement>,
    val payload: GenerationTaskPayload
) {
    constructor(raw: JsonObject) : this(LinkedHashMap(raw), decodeWorker(raw))

    private val fields = LinkedHashMap(fields)
    val kind get() = payload.kind
    val key get() = payload.clipKey
    val id get() = payload.requestId
    val conversationId: String? get() = if (kind == "chat") payload.conversationId else null
    val messages get() = payload.messages
    var transcriptMode: String? = payload.transcriptMode
        private set
    var danmakuDigest: JsonObject? = payload.danmakuDigest
        private set
    var budgetState: JsonObject? = payload.budgetState
        private set

    val activeSegmentId get() = (fields["activeSegmentId"] as? JsonPrimitive)?.content

    fun setGeneralSegment(segmentId: String) {
        fields["activeSegmentId"] = JsonPrimitive(segmentId)
    }

    fun setTranscriptMode(mode: String?) {
        transcriptMode = mode
        if (mode == null) fields.remove("transcriptMode") else fields["transcriptMode"] = JsonPrimitive(mode)
    }

    fun setDanmakuDigest(raw: String?) {
        val digest = if (raw.isNullOrBlank()) null else parseWorkerObject(raw)
        danmakuDigest = digest
        if (digest == null) fields.remove("danmakuDigest") else fields["danmakuDigest"] = digest
    }

    fun setBudgetState(state: JsonObject) {
        budgetState = state
        fields["budgetState"] = state
    }

    fun compactionInput(): CompactionInput = CompactionInput(
        clipKey = key,
        conversationId = checkNotNull(payload.conversationId),
        activeSegmentId = activeSegmentId,
        providerId = payload.providerId,
        model = payload.model
    )

    fun toJsonObject(): JsonObject = JsonObject(fields)
}

internal class Generation(val task: GenerationTask, val network: NativeHttp) {
    val key = task.key
    val id = task.id
    val kind = task.kind
    val conversationId: String? = if (kind == "chat") task.payload.conversationId else null
    val finished = CompletableDeferred<Boolean>()
    lateinit var job: Job
    var offset = 0L
        private set
    private val text = StringBuilder()
    private val chapters = mutableListOf<JsonObject>()
    private var hasConclusion = false
    private val thinking = StringBuilder()
    private val toolSteps = mutableListOf<GenerationToolStep>()
    private val toolTurnMessages = mutableListOf<JsonObject>()
    private var processStartedAtMs: Long? = null
    private var processElapsedMs: Long? = null
    private var chatNotice: String? = null
    var progress = ""
        private set

    val transcriptMode: String? get() = task.transcriptMode
    val danmakuDigest: JsonObject? get() = task.danmakuDigest
    val layerInput: JsonObject get() = task.toJsonObject()

    fun setBudgetState(state: JsonObject) = task.setBudgetState(state)
    fun setTranscriptMode(mode: String?) = task.setTranscriptMode(mode)
    fun setDanmakuDigest(raw: String?) = task.setDanmakuDigest(raw)
    fun compactionInput(): CompactionInput = task.compactionInput()

    fun stop() {
        if (finished.complete(true)) network.close()
    }

    fun event(type: String) = GenerationEvent.create(type, key, id)
    fun failed(message: String) = event("failed").also { it.putString("error", message) }

    @Synchronized
    fun preview(offsets: MutableMap<String, Long>): JSONObject {
        offsets[id] = offset
        val preview = GenerationPreview(
            kind = kind,
            requestId = id,
            conversationId = conversationId,
            segmentId = task.activeSegmentId,
            offset = offset,
            progress = progress,
            partialText = text.toString(),
            partialThinking = thinking.toString(),
            partialChapters = JsonArray(chapters.toList()),
            hasConclusion = hasConclusion,
            partialToolSteps = JsonArray(toolSteps.map { workerJson.encodeToJsonElement(it) }),
            chatNotice = chatNotice,
            processStartedAtMs = processStartedAtMs,
            processElapsedMs = processElapsedMs
        )
        return workerJson.encodeToJsonElement(preview).toOrgJsonObject()
    }

    private fun upsertToolStep(id: String?, name: String, query: String?, status: String, sources: JsonArray?) {
        val resolvedId = id?.takeIf { it.isNotBlank() } ?: "tool_${toolSteps.size}_$name"
        val existingIndex = toolSteps.indexOfFirst { step ->
            if (!id.isNullOrBlank()) {
                step.id == id
            } else {
                step.name == name &&
                    (step.query ?: "") == (query ?: "") &&
                    step.status == "searching"
            }
        }
        val existing = toolSteps.getOrNull(existingIndex)
        val effectiveQuery = query ?: existing?.query
        val effectiveSources = when {
            sources != null && sources.isNotEmpty() -> sources
            existing != null -> existing.sources
            else -> null
        }
        val step = GenerationToolStep(
            id = if (existingIndex >= 0) existing?.id ?: resolvedId else resolvedId,
            name = name,
            query = effectiveQuery?.takeIf { it.isNotBlank() },
            status = status,
            sources = effectiveSources
        )
        if (existingIndex >= 0) {
            toolSteps[existingIndex] = step
        } else {
            toolSteps.add(step)
        }
    }

    @Synchronized
    fun accept(event: GenerationEvent): Boolean {
        val update = event.payload
        check(update.clipKey == key && update.requestId == id)
        when (update.type) {
            "progress" -> progress = update.message.orEmpty()
            "overview-delta" -> {
                if (update.reset == true) {
                    text.clear()
                    chapters.clear()
                    hasConclusion = false
                }
                if (update.hasConclusion == true) hasConclusion = true
                update.chapter?.let(chapters::add)
                text.append(update.text.orEmpty())
            }
            "overview-ready" -> return false
            "chat" -> {
                check(update.conversationId == conversationId)
                val inner = update.event ?: error("生成事件无效，请重新生成。")
                val type = inner.type
                if (processStartedAtMs == null && (type == "tool-call" || type == "tool-result" ||
                        (type == "reasoning" && !inner.data.isNullOrBlank()))) {
                    val startedAt = SystemClock.elapsedRealtime()
                    processStartedAtMs = startedAt
                    event.putLong("processStartedAtMs", startedAt)
                }
                if (type != "tool-turn") chatNotice = null
                when (type) {
                    "reasoning" -> {
                        progress = "正在思考"
                        thinking.append(inner.data.orEmpty())
                    }
                    "token" -> {
                        progress = "正在生成内容"
                        val data = inner.data.orEmpty()
                        val start = processStartedAtMs
                        if (start != null && processElapsedMs == null && data.isNotBlank()) {
                            val elapsed = SystemClock.elapsedRealtime() - start
                            processElapsedMs = elapsed
                            event.putLong("processElapsedMs", elapsed)
                        }
                        text.append(data)
                    }
                    "tool-call" -> {
                        val toolName = inner.name ?: "web_search"
                        val query = inner.args?.query.orEmpty()
                        progress = if (query.isNotBlank()) "正在检索：$query" else "正在查询资料"
                        upsertToolStep(
                            id = inner.id.orEmpty().takeIf { it.isNotBlank() },
                            name = toolName,
                            query = query.takeIf { it.isNotBlank() },
                            status = inner.status ?: "searching",
                            sources = null
                        )
                    }
                    "tool-result" -> {
                        val toolName = inner.name ?: "web_search"
                        val query = inner.query.orEmpty()
                        val status = inner.status ?: "done"
                        val sources = inner.sources
                        val count = sources?.size ?: inner.resultCount ?: 0
                        progress = chatToolResultProgress(status, count)
                        upsertToolStep(
                            id = inner.id.orEmpty().takeIf { it.isNotBlank() },
                            name = toolName,
                            query = query.takeIf { it.isNotBlank() },
                            status = status,
                            sources = sources
                        )
                    }
                    "tool-turn" -> {
                        val msgs = inner.messages
                        if (msgs != null) {
                            for (element in msgs) {
                                (element as? JsonObject)?.let { toolTurnMessages.add(it) }
                            }
                        }
                    }
                    "notice" -> {
                        val msg = inner.data.orEmpty().trim()
                        if (msg.isNotEmpty()) {
                            chatNotice = msg
                            progress = msg
                        }
                    }
                    "stream-reset" -> {
                        if (toolSteps.isEmpty()) processStartedAtMs = null
                        processElapsedMs = null
                        thinking.clear()
                        text.clear()
                    }
                    "done" -> return false
                }
            }
            else -> error("生成事件无效，请重新生成。")
        }
        offset++
        return true
    }

    @Synchronized
    fun result(terminal: GenerationEvent): JsonElement? {
        val payload = terminal.payload
        if (payload.type == "failed") return null
        if (kind == "overview") return payload.analysis
        val cancelled = payload.type == "cancelled"
        val elapsed = processElapsedMs ?: processStartedAtMs?.let { SystemClock.elapsedRealtime() - it }
        val steps = if (toolSteps.isNotEmpty()) {
            JsonArray(toolSteps.map { step ->
                val saved = if (cancelled && step.status == "searching") step.copy(status = "cancelled") else step
                workerJson.encodeToJsonElement(saved)
            })
        } else null
        val assistant = workerJson.encodeToJsonElement(
            GenerationAssistantMessage(
                id = assistantMessageId(id),
                content = text.toString(),
                thinking = thinking.toString().ifEmpty { null },
                processElapsedMs = elapsed,
                stopped = true.takeIf { cancelled },
                questions = if (!cancelled) payload.event?.questions else null,
                toolSteps = steps
            )
        )
        return if (toolTurnMessages.isNotEmpty()) {
            JsonArray(toolTurnMessages + assistant)
        } else {
            assistant
        }
    }
}
