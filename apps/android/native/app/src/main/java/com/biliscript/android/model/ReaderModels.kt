package com.biliscript.android.model

import androidx.compose.runtime.Immutable
import com.biliscript.android.ReaderEvent
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNames
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonArray
import org.json.JSONArray
import org.json.JSONObject

internal const val GENERAL_CHAT_CONTEXT_KEY = "general"

@Immutable
@Serializable
internal data class SubtitleCue(
    val from: Double,
    val to: Double,
    val content: String
) {
    fun toJson(): JSONObject = JSONObject()
        .put("from", from)
        .put("to", to)
        .put("content", content)

    companion object {
        fun fromJson(json: JSONObject): SubtitleCue = SubtitleCue(
            from = json.optDoubleOrNull("from") ?: 0.0,
            to = json.optDoubleOrNull("to") ?: 0.0,
            content = json.optStringOrDefault("content", "")
        )

        fun listFromJsonArray(array: JSONArray?): List<SubtitleCue> {
            if (array == null) return emptyList()
            return buildList(array.length()) {
                for (index in 0 until array.length()) {
                    array.optJSONObject(index)?.let { add(fromJson(it)) }
                }
            }
        }
    }
}

@Immutable
internal data class SubtitleTrack(
    val id: String,
    val language: String,
    val label: String,
    val isAuto: Boolean = false
) {
    companion object {
        fun fromJson(json: JSONObject): SubtitleTrack {
            val id = json.optStringOrDefault("id", "")
            val language = json.optNullableString("lan")
                ?: json.optNullableString("language")
                ?: ""
            val label = json.optNullableString("lanDoc")
                ?: json.optNullableString("label")
                ?: language.ifBlank { id }
            val origin = json.optNullableString("origin")
            val kind = json.optNullableString("kind")
            val source = json.optNullableString("source")
            val isAuto = json.optBooleanOrDefault("isAuto", false) ||
                language.startsWith("ai-", ignoreCase = true) ||
                origin == "asr" ||
                kind == "asr" ||
                source == "ai"
            return SubtitleTrack(
                id = id,
                language = language,
                label = label,
                isAuto = isAuto
            )
        }

        fun listFromJsonArray(array: JSONArray?): List<SubtitleTrack> {
            if (array == null) return emptyList()
            return buildList(array.length()) {
                for (index in 0 until array.length()) {
                    array.optJSONObject(index)?.let { add(fromJson(it)) }
                }
            }
        }
    }
}

@Immutable
internal data class VideoPageItem(
    val title: String,
    val input: String,
    val pageIndex: Int = 0,
    val cid: Long = 0L
) {
    companion object {
        fun fromJson(json: JSONObject, fallbackPageIndex: Int = 0): VideoPageItem {
            val pageIndex = json.optNullableInt("pageIndex")
                ?: json.optNullableInt("page")
                ?: fallbackPageIndex
            return VideoPageItem(
                title = json.optStringOrDefault("title", ""),
                input = json.optStringOrDefault("input", ""),
                pageIndex = pageIndex,
                cid = json.optLongFlexible("cid", 0L)
            )
        }

        fun listFromJsonArray(array: JSONArray?): List<VideoPageItem> {
            if (array == null) return emptyList()
            return buildList(array.length()) {
                for (index in 0 until array.length()) {
                    array.optJSONObject(index)?.let { add(fromJson(it, fallbackPageIndex = index + 1)) }
                }
            }
        }
    }
}

@Immutable
internal data class VideoClip(
    val clipKey: String,
    val site: String = "bilibili",
    val bvid: String = "",
    val aid: Long = 0L,
    val cid: Long = 0L,
    val pageIndex: Int = 1,
    val totalPages: Int = 1,
    val title: String = "",
    val author: String = "",
    val coverUrl: String = "",
    val url: String = "",
    val uploadDate: String = "",
    val durationSec: Double = 0.0,
    val selectedSubtitleId: String? = null,
    val selectedSubtitleLang: String? = null,
    val subtitleFetchState: String = "idle",
    val noSubtitleReason: String? = null,
    val subtitleTracks: List<SubtitleTrack> = emptyList(),
    val subtitleBody: List<SubtitleCue> = emptyList(),
    val chapters: List<OverviewChapter> = emptyList(),
    val rawClipJson: JSONObject = JSONObject()
) {
    companion object {
        fun fromJson(clipKey: String, json: JSONObject): VideoClip {
            val tracksArray = json.optJSONArray("subtitleOptions") ?: json.optJSONArray("subtitleTracks")
            val totalPages = json.optNullableInt("pageCount")
                ?: json.optNullableInt("totalPages")
                ?: 1
            val duration = json.optDoubleOrNull("videoDuration")
                ?: json.optDoubleOrNull("durationSec")
                ?: json.optDoubleOrNull("duration")
                ?: 0.0
            return VideoClip(
                clipKey = clipKey.ifBlank { json.optStringOrDefault("clipKey", "") },
                site = json.optStringOrDefault("site", "bilibili"),
                bvid = json.optStringOrDefault("bvid", ""),
                aid = json.optLongFlexible("aid", 0L),
                cid = json.optLongFlexible("cid", 0L),
                pageIndex = json.optIntOrDefault("pageIndex", 1),
                totalPages = totalPages,
                title = json.optStringOrDefault("title", ""),
                author = json.optStringOrDefault("author", ""),
                coverUrl = json.optStringOrDefault("coverUrl", ""),
                url = json.optStringOrDefault("url", ""),
                uploadDate = json.optStringOrDefault("uploadDate", ""),
                durationSec = duration,
                selectedSubtitleId = json.optNullableString("selectedSubtitleId"),
                selectedSubtitleLang = json.optNullableString("selectedSubtitleLang"),
                subtitleFetchState = json.optStringOrDefault("subtitleFetchState", "idle"),
                noSubtitleReason = json.optNullableString("noSubtitleReason"),
                subtitleTracks = SubtitleTrack.listFromJsonArray(tracksArray),
                subtitleBody = SubtitleCue.listFromJsonArray(json.optJSONArray("subtitleBody")),
                chapters = OverviewChapter.listFromJsonArray(json.optJSONArray("chapters")),
                rawClipJson = json
            )
        }
    }
}

internal enum class SubtitleTaskKind(val wire: String) {
    ASR("asr"), OCR("ocr")
}

@Immutable
internal data class ActiveTaskItem(
    val requestId: String,
    val kind: String,
    val progress: String = "",
    val partialText: String = "",
    val partialChapters: List<OverviewChapter> = emptyList(),
    val hasConclusion: Boolean = false,
    val partialThinking: String = "",
    val conversationId: String? = null,
    val partialToolSteps: List<ChatToolStep> = emptyList(),
    val chatNotice: String? = null,
    val processStartedAtMs: Long? = null,
    val processElapsedMs: Long? = null
) {
    val subtitleKind: SubtitleTaskKind?
        get() = SubtitleTaskKind.entries.firstOrNull { it.wire == kind }

    companion object {
        fun fromJson(json: JSONObject): ActiveTaskItem = ActiveTaskItem(
            requestId = json.optStringOrDefault("requestId", ""),
            kind = json.optStringOrDefault("kind", ""),
            progress = json.optStringOrDefault("progress", ""),
            partialText = json.optStringOrDefault("partialText", ""),
            partialChapters = OverviewChapter.listFromJsonArray(json.optJSONArray("partialChapters")),
            hasConclusion = json.optBoolean("hasConclusion"),
            partialThinking = json.optStringOrDefault("partialThinking", ""),
            conversationId = json.optNullableString("conversationId"),
            chatNotice = json.optNullableString("chatNotice"),
            processStartedAtMs = json.optLong("processStartedAtMs", -1L).takeIf { it >= 0 },
            processElapsedMs = json.optLong("processElapsedMs", -1L).takeIf { it >= 0 },
            partialToolSteps = ChatToolStep.listFromJsonArray(json.optJSONArray("partialToolSteps"))
        )

        fun listFromJsonArray(array: JSONArray?): List<ActiveTaskItem> {
            if (array == null) return emptyList()
            return buildList(array.length()) {
                for (index in 0 until array.length()) {
                    array.optJSONObject(index)?.let { add(fromJson(it)) }
                }
            }
        }
    }
}

@Immutable
internal data class HighlightItem(
    val id: String,
    val text: String,
    val from: Double? = null,
    val source: String = "subtitle",
    val subtitleIndex: Int? = null,
    val createdAt: Long = 0L
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("id", id)
        put("text", text)
        put("from", from ?: JSONObject.NULL)
        put("source", source)
        if (subtitleIndex != null) put("subtitleIndex", subtitleIndex)
        put("createdAt", createdAt)
    }

    companion object {
        fun fromJson(json: JSONObject): HighlightItem = HighlightItem(
            id = json.optStringOrDefault("id", ""),
            text = json.optStringOrDefault("text", ""),
            from = json.optDoubleOrNull("from"),
            source = if (json.optNullableString("source") == "overview") "overview" else "subtitle",
            subtitleIndex = json.optNullableInt("subtitleIndex")?.takeIf { it >= 0 },
            createdAt = json.optLongFlexible("createdAt", 0L)
        )

        fun listFromJsonArray(array: JSONArray?): List<HighlightItem> {
            if (array == null) return emptyList()
            return buildList(array.length()) {
                for (index in 0 until array.length()) {
                    array.optJSONObject(index)?.let { add(fromJson(it)) }
                }
            }
        }
    }
}

@Immutable
internal data class OverviewChapter(
    val title: String,
    val timeSec: Double,
    val summary: String = "",
    val toSec: Double? = null
) {
    companion object {
        fun listFromJsonArray(array: JSONArray?) = buildList {
            if (array == null) return@buildList
            for (index in 0 until array.length()) {
                array.optJSONObject(index)?.let { add(fromJson(it)) }
            }
        }

        fun fromJson(json: JSONObject): OverviewChapter = OverviewChapter(
            title = json.optStringOrDefault("title", ""),
            timeSec = json.optDoubleOrNull("from")
                ?: json.optDoubleOrNull("timeSec")
                ?: json.optDoubleOrNull("timestampSeconds")
                ?: 0.0,
            summary = json.optStringOrDefault("summary", ""),
            toSec = json.optDoubleOrNull("to")
        )
    }
}

@Immutable
internal data class OverviewQuote(
    val content: String,
    val timeSec: Double? = null,
    val verbatim: Boolean = false
) {
    companion object {
        fun fromJson(json: JSONObject): OverviewQuote = OverviewQuote(
            verbatim = json.optBoolean("verbatim"),
            content = json.optStringOrDefault("content", json.optStringOrDefault("quote", "")),
            timeSec = json.optDoubleOrNull("from")
                ?: json.optDoubleOrNull("timeSec")
                ?: json.optDoubleOrNull("timestampSeconds")
        )
    }
}

@Immutable
internal data class OverviewAnalysisModel(
    val summary: String,
    val chapters: List<OverviewChapter> = emptyList(),
    val quotes: List<OverviewQuote> = emptyList(),
    val communitySupplement: List<String> = emptyList(),
    val rawJson: JSONObject = JSONObject(),
    val questions: List<String> = emptyList(),
    val hasConclusion: Boolean = false
) {
    companion object {
        fun fromJson(json: JSONObject): OverviewAnalysisModel {
            val chapters = OverviewChapter.listFromJsonArray(json.optJSONArray("chapters"))
            val quotesArray = json.optJSONArray("quotes") ?: json.optJSONArray("keyQuotes")
            val quotes = buildList {
                if (quotesArray != null) {
                    for (index in 0 until quotesArray.length()) {
                        when (val raw = quotesArray.opt(index)) {
                            is JSONObject -> {
                                val parsed = OverviewQuote.fromJson(raw)
                                if (parsed.content.isNotBlank()) add(parsed)
                            }
                            is String -> {
                                val text = raw.trim()
                                if (text.isNotEmpty()) add(OverviewQuote(content = text))
                            }
                        }
                    }
                }
            }
            val supplementArray = json.optJSONArray("communitySupplement")
            val supplement = buildList {
                if (supplementArray != null) {
                    for (index in 0 until supplementArray.length()) {
                        val text = supplementArray.optString(index).trim()
                        if (text.isNotEmpty()) add(text)
                    }
                }
            }
            return OverviewAnalysisModel(
                hasConclusion = json.optBoolean("hasConclusion"),
                summary = json.optStringOrDefault("summary", ""),
                chapters = chapters,
                quotes = quotes,
                communitySupplement = supplement,
                questions = json.suggestedQuestions(),
                rawJson = JSONObject(json.toString())
            )
        }
    }
}

@Immutable
internal data class ReaderSnapshotModel(
    val clipKey: String,
    val clip: VideoClip,
    val asrEligible: Boolean = false,
    val pages: List<VideoPageItem> = emptyList(),
    val secondaryBody: List<SubtitleCue> = emptyList(),
    val secondaryLang: String? = null,
    val conversationId: String? = null,
    val overview: OverviewAnalysisModel? = null,
    val highlights: List<HighlightItem> = emptyList(),
    val activeTasks: List<ActiveTaskItem> = emptyList()
) {
    companion object {
        fun fromEventJson(payload: JSONObject, previous: ReaderEvent?): ReaderSnapshotModel? {
            if (payload.optString("type") != "snapshot") return null
            val clipKey = payload.optNullableString("clipKey") ?: return null
            val snapshot = payload.optJSONObject("snapshot") ?: return null
            val original = previous?.payload?.optJSONObject("snapshot")
            fun unchanged(field: String) = previous?.snapshotModel?.takeIf {
                original?.opt(field) === snapshot.opt(field)
            }

            val clipJson = snapshot.optJSONObject("clip") ?: JSONObject()
            val secondary = snapshot.optJSONObject("secondary")
            val overviewJson = snapshot.optJSONObject("overview")
            return ReaderSnapshotModel(
                clipKey = clipKey,
                clip = unchanged("clip")?.clip ?: VideoClip.fromJson(clipKey, clipJson),
                asrEligible = snapshot.optBooleanOrDefault("asrEligible", false),
                pages = unchanged("pages")?.pages ?: VideoPageItem.listFromJsonArray(snapshot.optJSONArray("pages")),
                secondaryBody = unchanged("secondary")?.secondaryBody
                    ?: SubtitleCue.listFromJsonArray(secondary?.optJSONArray("body")),
                secondaryLang = secondary?.optNullableString("language"),
                conversationId = snapshot.optNullableString("conversationId"),
                overview = unchanged("overview")?.overview ?: overviewJson?.let(OverviewAnalysisModel::fromJson),
                highlights = unchanged("highlights")?.highlights
                    ?: HighlightItem.listFromJsonArray(snapshot.optJSONArray("highlights")),
                activeTasks = unchanged("activeTasks")?.activeTasks
                    ?: ActiveTaskItem.listFromJsonArray(snapshot.optJSONArray("activeTasks"))
            )
        }

        fun fromReaderEvent(event: ReaderEvent): ReaderSnapshotModel? = event.snapshotModel
    }
}

internal val readerJson = Json {
    ignoreUnknownKeys = true
    coerceInputValues = true
}

private fun JsonObject.legacyNumber(key: String): Long? {
    val value = this[key] as? JsonPrimitive ?: return null
    if (value.isString) return value.content.trim().toLongOrNull()
    return value.content.toLongOrNull() ?: value.doubleOrNull?.toLong()
}

private fun JsonObject.normalizeLegacyRow(): JsonObject {
    val fields = toMutableMap()
    for ((key, value) in this) {
        if (value == JsonNull) continue
        when (key) {
            "updatedAt", "updatedAtMs" -> fields[key] = JsonPrimitive(legacyNumber(key))
            "messageCount" -> fields[key] = JsonPrimitive(legacyNumber(key)?.toInt())
            "isVideoContext", "hasOverview", "hasChat" ->
                if (value !is JsonPrimitive || value.isString || value.booleanOrNull == null) fields.remove(key)
            else -> if (value !is JsonPrimitive) fields.remove(key) else if (!value.isString) fields[key] = JsonPrimitive(value.content)
        }
    }
    if ("updatedAtMs" in fields && legacyNumber("updatedAt") == null) fields.remove("updatedAt")
    return JsonObject(fields)
}

private inline fun <reified T> decodeRows(raw: String): List<T> =
    readerJson.parseToJsonElement(raw).jsonArray.mapNotNull { row ->
        if (row !is JsonObject) return@mapNotNull null
        try {
            readerJson.decodeFromJsonElement<T>(row)
        } catch (_: SerializationException) {
            readerJson.decodeFromJsonElement<T>(row.normalizeLegacyRow())
        }
    }

@Immutable
@Serializable
internal data class HistoryItem(
    val input: String = "",
    val title: String = "",
    val author: String = "",
    val clipKey: String = "",
    val coverUrl: String = "",
    val excerpt: String = "",
    val hasOverview: Boolean = false,
    val hasChat: Boolean = false
) {
    companion object {
        fun listFromJson(raw: String): List<HistoryItem> = decodeRows(raw)
    }
}

@Immutable
@OptIn(ExperimentalSerializationApi::class)
@Serializable
internal data class ConversationSummaryModel(
    val id: String = "",
    val title: String = "新对话",
    @SerialName("updatedAt") @JsonNames("updatedAtMs") val updatedAtMs: Long = 0L,
    val messageCount: Int = 0,
    val contextKey: String = "",
    val contextTitle: String = "",
    val contextUrl: String = "",
    val isVideoContext: Boolean = contextKey != GENERAL_CHAT_CONTEXT_KEY
) {
    companion object {
        fun listFromJson(raw: String): List<ConversationSummaryModel> = decodeRows(raw)
    }
}

@Immutable
internal data class AsrPreviewCue(
    val from: Double,
    val to: Double,
    val content: String
) {
    fun toSubtitleCue(): SubtitleCue = SubtitleCue(from = from, to = to, content = content)

    companion object {
        fun fromJson(json: JSONObject): AsrPreviewCue = AsrPreviewCue(
            from = json.optDoubleOrNull("from") ?: 0.0,
            to = json.optDoubleOrNull("to") ?: 0.0,
            content = json.optStringOrDefault("content", "")
        )

        fun listFromJsonArray(array: JSONArray?): List<AsrPreviewCue> {
            if (array == null) return emptyList()
            return buildList(array.length()) {
                for (index in 0 until array.length()) {
                    array.optJSONObject(index)?.let { add(fromJson(it)) }
                }
            }
        }
    }
}

@Immutable
internal data class AsrPreviewIsland(
    val startChunkIndex: Int,
    val endChunkIndex: Int,
    val startSec: Double,
    val endSec: Double,
    val items: List<AsrPreviewCue>,
    val itemStartOffset: Int = 0,
    val itemEndOffset: Int = 0
) {
    companion object {
        fun fromJson(json: JSONObject): AsrPreviewIsland {
            val cues = AsrPreviewCue.listFromJsonArray(json.optJSONArray("items"))
            return AsrPreviewIsland(
                startChunkIndex = json.optIntOrDefault("startChunkIndex", 0),
                endChunkIndex = json.optIntOrDefault("endChunkIndex", 0),
                startSec = json.optDoubleOrNull("startSec") ?: 0.0,
                endSec = json.optDoubleOrNull("endSec") ?: 0.0,
                items = cues,
                itemStartOffset = json.optIntOrDefault("itemStartOffset", 0),
                itemEndOffset = json.optIntOrDefault("itemEndOffset", cues.size)
            )
        }

        fun listFromJsonArray(array: JSONArray?): List<AsrPreviewIsland> {
            if (array == null) return emptyList()
            return buildList(array.length()) {
                for (index in 0 until array.length()) {
                    array.optJSONObject(index)?.let { add(fromJson(it)) }
                }
            }
        }
    }
}

@Immutable
internal data class AsrPreviewSnapshot(
    val islands: List<AsrPreviewIsland> = emptyList(),
    val coveredDurationSec: Double = 0.0,
    val completedChunkIndices: List<Int> = emptyList(),
    val totalChunks: Int? = null
) {
    val flattenedCues: List<SubtitleCue>
        get() = islands
            .sortedWith(compareBy<AsrPreviewIsland> { it.startSec }.thenBy { it.startChunkIndex })
            .flatMap { island -> island.items.map(AsrPreviewCue::toSubtitleCue) }
            .filter { it.content.isNotBlank() }

    companion object {
        fun fromJson(json: JSONObject?): AsrPreviewSnapshot? {
            if (json == null) return null
            val islands = AsrPreviewIsland.listFromJsonArray(json.optJSONArray("islands"))
            val completedArray = json.optJSONArray("completedChunkIndices")
            val completed = buildList(completedArray?.length() ?: 0) {
                if (completedArray != null) {
                    for (index in 0 until completedArray.length()) {
                        val value = completedArray.optInt(index, -1)
                        if (value >= 0) add(value)
                    }
                }
            }
            val covered = json.optDoubleOrNull("coveredDurationSec") ?: 0.0
            val total = json.optNullableInt("totalChunks")
            if (islands.isEmpty() && completed.isEmpty() && covered <= 0.0 && total == null) {
                return null
            }
            return AsrPreviewSnapshot(
                islands = islands,
                coveredDurationSec = covered,
                completedChunkIndices = completed,
                totalChunks = total
            )
        }
    }
}

@Immutable
internal sealed interface ReaderUiEvent {
    val clipKey: String
    val requestId: String

    @Immutable
    data class Snapshot(
        override val clipKey: String,
        val snapshot: ReaderSnapshotModel,
        override val requestId: String = ""
    ) : ReaderUiEvent

    @Immutable
    data class Progress(
        override val clipKey: String,
        override val requestId: String,
        val message: String,
        val fraction: Double? = null,
        val previewJson: JSONObject? = null,
        val asrPreview: AsrPreviewSnapshot? = AsrPreviewSnapshot.fromJson(previewJson)
    ) : ReaderUiEvent

    @Immutable
    data class SubtitlesReady(
        override val clipKey: String,
        override val requestId: String,
        val trackId: String? = null,
        val language: String? = null,
        val body: List<SubtitleCue> = emptyList()
    ) : ReaderUiEvent

    @Immutable
    data class TranslationDelta(
        override val clipKey: String,
        override val requestId: String,
        val startIndex: Int,
        val items: List<SubtitleCue>
    ) : ReaderUiEvent

    @Immutable
    data class TranslationReady(
        override val clipKey: String,
        override val requestId: String,
        val language: String? = null,
        val body: List<SubtitleCue> = emptyList()
    ) : ReaderUiEvent

    @Immutable
    data class OverviewDelta(
        override val clipKey: String,
        override val requestId: String,
        val text: String,
        val reset: Boolean,
        val chapter: OverviewChapter? = null,
        val hasConclusion: Boolean = false
    ) : ReaderUiEvent

    @Immutable
    data class OverviewReady(
        override val clipKey: String,
        override val requestId: String,
        val analysis: OverviewAnalysisModel
    ) : ReaderUiEvent

    @Immutable
    data class ChatStream(
        override val clipKey: String,
        override val requestId: String,
        val conversationId: String,
        val eventType: String,
        val data: String = "",
        val toolName: String? = null,
        val toolQuery: String? = null,
        val code: String? = null,
        val toolId: String? = null,
        val toolStatus: String? = null,
        val processStartedAtMs: Long? = null,
        val processElapsedMs: Long? = null,
        val toolSources: List<ChatSearchSourceItem> = emptyList()
    ) : ReaderUiEvent

    @Immutable
    data class Cancelled(
        override val clipKey: String,
        override val requestId: String
    ) : ReaderUiEvent

    @Immutable
    data class Failed(
        override val clipKey: String,
        override val requestId: String,
        val error: String,
        val isLocalNetworkError: Boolean = false,
        val isCostGuardError: Boolean = false
    ) : ReaderUiEvent

    companion object {
        fun fromReaderEvent(event: ReaderEvent): ReaderUiEvent? {
            val payload = event.payload
            val clipKey = event.clipKey
            val requestId = event.requestId
            return when (event.type) {
                "snapshot" -> {
                    val snapshot = event.snapshotModel ?: return null
                    Snapshot(clipKey = clipKey, snapshot = snapshot, requestId = requestId)
                }
                "progress" -> Progress(
                    clipKey = clipKey,
                    requestId = requestId,
                    message = payload.optStringOrDefault("message", ""),
                    fraction = payload.optDoubleOrNull("fraction"),
                    previewJson = payload.optJSONObject("preview")?.let { JSONObject(it.toString()) }
                )
                "asr-ready", "ocr-ready" -> {
                    val subtitles = payload.optJSONObject("subtitles")
                    SubtitlesReady(
                        clipKey = clipKey,
                        requestId = requestId,
                        trackId = subtitles?.optNullableString("trackId"),
                        language = subtitles?.optNullableString("language"),
                        body = SubtitleCue.listFromJsonArray(subtitles?.optJSONArray("body"))
                    )
                }
                "translation-delta" -> TranslationDelta(
                    clipKey = clipKey,
                    requestId = requestId,
                    startIndex = payload.optIntOrDefault("startIndex", 0),
                    items = SubtitleCue.listFromJsonArray(payload.optJSONArray("items"))
                )
                "translation-ready" -> {
                    val subtitles = payload.optJSONObject("subtitles")
                    TranslationReady(
                        clipKey = clipKey,
                        requestId = requestId,
                        language = subtitles?.optNullableString("language"),
                        body = SubtitleCue.listFromJsonArray(subtitles?.optJSONArray("body"))
                    )
                }
                "overview-delta" -> OverviewDelta(
                    clipKey = clipKey,
                    requestId = requestId,
                    text = payload.optStringOrDefault("text", ""),
                    reset = payload.optBoolean("reset"),
                    chapter = payload.optJSONObject("chapter")?.let(OverviewChapter::fromJson),
                    hasConclusion = payload.optBoolean("hasConclusion")
                )
                "overview-ready" -> {
                    val analysisJson = payload.optJSONObject("analysis") ?: JSONObject()
                    OverviewReady(
                        clipKey = clipKey,
                        requestId = requestId,
                        analysis = OverviewAnalysisModel.fromJson(analysisJson)
                    )
                }
                "chat" -> {
                    val stream = payload.optJSONObject("event") ?: JSONObject()
                    val args = stream.optJSONObject("args")
                    ChatStream(
                        clipKey = clipKey,
                        requestId = requestId,
                        conversationId = payload.optStringOrDefault("conversationId", ""),
                        processStartedAtMs = payload.optLong("processStartedAtMs", -1L).takeIf { it >= 0 },
                        processElapsedMs = payload.optLong("processElapsedMs", -1L).takeIf { it >= 0 },
                        eventType = stream.optStringOrDefault("type", ""),
                        data = stream.optStringOrDefault("data", ""),
                        toolName = stream.optNullableString("name"),
                        toolQuery = args?.optNullableString("query") ?: stream.optNullableString("query"),
                        code = stream.optNullableString("code"),
                        toolId = stream.optNullableString("id"),
                        toolStatus = stream.optNullableString("status"),
                        toolSources = ChatSearchSourceItem.listFromJsonArray(stream.optJSONArray("sources"))
                    )
                }
                "cancelled" -> Cancelled(clipKey = clipKey, requestId = requestId)
                "failed" -> {
                    val error = payload.optStringOrDefault("error", "操作失败，请重试。")
                    Failed(
                        clipKey = clipKey,
                        requestId = requestId,
                        error = error,
                        isLocalNetworkError = error.contains("局域网"),
                        isCostGuardError = error.startsWith("费用确认：")
                    )
                }
                else -> null
            }
        }
    }
}
