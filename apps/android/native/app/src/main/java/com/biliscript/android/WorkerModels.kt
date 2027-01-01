package com.biliscript.android

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

@Serializable
internal data class TaskIdentity(
    val clipKey: String,
    val requestId: String
)

@Serializable
internal data class SubtitleTaskStart(
    val clipKey: String,
    val requestId: String,
    val resumeAt: Long? = null,
    val providerId: String? = null,
    val language: String? = null
)

@Serializable
internal data class SubtitleTaskRequest(
    val kind: String,
    val clipKey: String,
    val requestId: String,
    val providerId: String? = null,
    val language: String? = null,
    val reuseTranscript: Boolean? = null,
    val previewKey: String? = null,
    val recoveryKey: String? = null
)

@Serializable
internal data class SubtitleTaskResultView(
    val error: String? = null,
    val subtitleBody: JsonArray? = null,
    val selectedSubtitleId: String? = null,
    val selectedSubtitleLang: String? = null,
    val timestampsReliable: Boolean? = null,
    val subtitleOptions: JsonArray? = null,
    val subtitleSource: String? = null,
    val subtitleFetchState: String? = null,
    val noSubtitleReason: String? = null
)

internal class SubtitleTaskResult(val raw: JsonObject) {
    val view: SubtitleTaskResultView = decodeWorker(raw)
}

@Serializable
internal data class SubtitleProgress(
    val message: String = "",
    val fraction: Double? = null,
    val persisted: Boolean? = null,
    val preview: JsonObject? = null,
    val requestId: String? = null
)

@Serializable
internal data class SubtitlesPayload(
    val body: JsonArray,
    val trackId: String,
    val language: String
)

@Serializable
internal data class SubtitleEvent(
    val type: String,
    val clipKey: String,
    val requestId: String,
    val error: String? = null,
    val subtitles: SubtitlesPayload? = null,
    val message: String? = null,
    val fraction: Double? = null,
    val preview: JsonObject? = null
)

@Serializable
internal data class SubtitleTaskSnapshot(
    val requestId: String,
    val kind: String,
    val progress: String? = null,
    val fraction: Double? = null
)

@Serializable
internal data class TranslationTaskRequest(
    val clipKey: String,
    val requestId: String,
    val targetLanguage: String,
    val trackId: JsonElement? = null
)

@Serializable
internal data class TranslationSourceView(
    val track: String,
    val source: String? = null,
    val timestampsReliable: Boolean = false,
    val items: JsonArray
)

@Serializable
internal data class TranslationCue(
    val from: Double = 0.0,
    val to: Double = 0.0,
    val content: String = ""
)

@Serializable
internal data class TranslationResult(
    val body: JsonArray,
    val trackId: String,
    val language: String
)

@Serializable
internal data class TranslationEvent(
    val type: String,
    val clipKey: String,
    val requestId: String,
    val error: String? = null,
    val subtitles: TranslationResult? = null,
    val startIndex: Int? = null,
    val items: List<TranslationCue>? = null
)

@Serializable
internal data class TranslationTaskSnapshot(
    val kind: String = "translation",
    val requestId: String,
    val progress: String
)

@Serializable
internal data class CompactionInput(
    val clipKey: String,
    val conversationId: String,
    val activeSegmentId: String? = null,
    val providerId: String? = null,
    val model: String? = null
)

@Serializable
internal data class CompactionTask(
    val kind: String = "chat",
    val clipKey: String,
    val conversationId: String,
    val activeSegmentId: String? = null,
    val providerId: String? = null,
    val model: String? = null,
    val budgetState: JsonObject = JsonObject(emptyMap())
)

@Serializable
internal data class GenerationMessage(
    val role: String? = null,
    val userInput: String? = null
)

@Serializable
internal data class GenerationTaskPayload(
    val kind: String,
    val clipKey: String,
    val requestId: String,
    val conversationId: String? = null,
    val messages: List<GenerationMessage> = emptyList(),
    val chatClip: JsonElement? = null,
    val providerId: String? = null,
    val model: String? = null,
    val transcriptMode: String? = null,
    val danmakuDigest: JsonObject? = null,
    val budgetState: JsonObject? = null
)

@Serializable
internal data class ChatTranscriptionRequest(
    val clipKey: String,
    val clip: JsonObject
)

@Serializable
internal data class GenerationToolStep(
    val id: String,
    val name: String,
    val query: String? = null,
    val status: String,
    val sources: JsonArray? = null
)

@Serializable
internal data class GenerationPreview(
    val kind: String,
    val requestId: String,
    val conversationId: String? = null,
    val segmentId: String? = null,
    val offset: Long,
    val progress: String,
    val partialText: String,
    val partialThinking: String,
    val partialChapters: JsonArray,
    val hasConclusion: Boolean,
    val partialToolSteps: JsonArray,
    val chatNotice: String? = null,
    val processStartedAtMs: Long? = null,
    val processElapsedMs: Long? = null
)

@Serializable
internal data class ChatToolArgs(
    val query: String? = null
)

@Serializable
internal data class ChatStreamEventPayload(
    val type: String = "",
    val data: String? = null,
    val id: String? = null,
    val name: String? = null,
    val args: ChatToolArgs? = null,
    val query: String? = null,
    val status: String? = null,
    val resultCount: Int? = null,
    val sources: JsonArray? = null,
    val messages: JsonArray? = null,
    val questions: JsonArray? = null,
    val checkHistory: Boolean? = null
)

@Serializable
internal data class GenerationEventPayload(
    val clipKey: String = "",
    val requestId: String = "",
    val type: String = "",
    val message: String? = null,
    val reset: Boolean? = null,
    val hasConclusion: Boolean? = null,
    val chapter: JsonObject? = null,
    val text: String? = null,
    val conversationId: String? = null,
    val event: ChatStreamEventPayload? = null,
    val analysis: JsonObject? = null
)

@Serializable
internal data class GenerationAssistantMessage(
    val id: String,
    val role: String = "assistant",
    val content: String,
    val thinking: String? = null,
    val processElapsedMs: Long? = null,
    val stopped: Boolean? = null,
    val questions: JsonArray? = null,
    val toolSteps: JsonArray? = null
)

@Serializable
internal data class LoadedSubtitles(
    val body: JsonArray = JsonArray(emptyList()),
    val trackId: String? = null,
    val language: String? = null,
    val timestampsReliable: Boolean = false,
    val secondary: JsonObject? = null
)

internal class GenerationEvent(element: JsonObject) {
    private val fields = LinkedHashMap<String, JsonElement>(element)
    val payload: GenerationEventPayload get() = decodeWorker(JsonObject(fields))

    constructor(fields: Map<String, JsonElement>) : this(JsonObject(fields))

    fun putLong(key: String, value: Long) {
        fields[key] = JsonPrimitive(value)
    }

    fun putString(key: String, value: String?) {
        if (value == null) fields.remove(key) else fields[key] = JsonPrimitive(value)
    }

    fun putBoolean(key: String, value: Boolean?) {
        if (value == null) fields.remove(key) else fields[key] = JsonPrimitive(value)
    }

    fun putJson(key: String, value: JsonElement?) {
        if (value == null) fields.remove(key) else fields[key] = value
    }

    fun toJsonObject(): JsonObject = JsonObject(fields)

    companion object {
        fun parse(raw: String): GenerationEvent = GenerationEvent(parseWorkerObject(raw))

        fun create(type: String, clipKey: String, requestId: String): GenerationEvent = GenerationEvent(
            buildJsonObject {
                put("type", type)
                put("clipKey", clipKey)
                put("requestId", requestId)
            }
        )
    }
}
