package com.biliscript.android.model

import com.biliscript.mobile.reader.OverviewContent
import com.biliscript.mobile.chat.ChatFrame
import com.biliscript.mobile.chat.OverviewFrame
import androidx.compose.runtime.Immutable
import com.biliscript.android.ReaderEvent
import com.biliscript.mobile.core.AsrPreviewData
import com.biliscript.mobile.core.decodeAsrPreview
import com.biliscript.mobile.core.decodeChatFrame
import com.biliscript.mobile.core.decodeOverviewChapter
import com.biliscript.mobile.core.decodeOverviewFrame
import com.biliscript.mobile.core.mobileCoreJson
import com.biliscript.mobile.reader.HighlightItem
import com.biliscript.mobile.reader.ReaderCue
import com.biliscript.mobile.reader.VideoPageItem
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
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
internal const val GENERAL_MAIN_STREAM_ID = "general-main-stream"

@Immutable
@Serializable
internal data class SubtitleCue(
    override val from: Double,
    val to: Double,
    override val content: String
) : ReaderCue {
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

private fun readVideoPages(array: JSONArray?): List<VideoPageItem> {
    if (array == null) return emptyList()
    return buildList(array.length()) {
        for (index in 0 until array.length()) {
            val json = array.optJSONObject(index) ?: continue
            val pageIndex = json.optNullableInt("pageIndex") ?: json.optNullableInt("page") ?: index + 1
            add(
                VideoPageItem(
                    title = json.optStringOrDefault("title", ""),
                    input = json.optStringOrDefault("input", ""),
                    pageIndex = pageIndex,
                    cid = json.optLongFlexible("cid", 0L)
                )
            )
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
                chapters = readOverviewChapters(json.optJSONArray("chapters")),
                rawClipJson = json
            )
        }
    }
}

internal typealias SubtitleTaskKind = com.biliscript.mobile.reader.SubtitleTaskKind
internal typealias ActiveTaskItem = com.biliscript.mobile.reader.ActiveTaskItem
internal typealias OverviewChapter = com.biliscript.mobile.reader.OverviewChapter

internal fun readActiveTask(json: JSONObject): ActiveTaskItem = ActiveTaskItem(
    requestId = json.optStringOrDefault("requestId", ""),
    kind = json.optStringOrDefault("kind", ""),
    progress = json.optStringOrDefault("progress", ""),
    partialText = json.optStringOrDefault("partialText", ""),
    partialChapters = readOverviewChapters(json.optJSONArray("partialChapters")),
    hasConclusion = json.optBoolean("hasConclusion"),
    partialThinking = json.optStringOrDefault("partialThinking", ""),
    conversationId = json.optNullableString("conversationId"),
    segmentId = json.optNullableString("segmentId"),
    offset = json.optLong("offset", 0),
    chatNotice = json.optNullableString("chatNotice"),
    processStartedAtMs = json.optLong("processStartedAtMs", -1L).takeIf { it >= 0 },
    processElapsedMs = json.optLong("processElapsedMs", -1L).takeIf { it >= 0 },
    partialToolSteps = readToolSteps(json.optJSONArray("partialToolSteps")),
    fraction = json.optDoubleOrNull("fraction")?.takeIf { it.isFinite() }
)

private fun readActiveTasks(array: JSONArray?): List<ActiveTaskItem> {
    if (array == null) return emptyList()
    return buildList(array.length()) {
        for (index in 0 until array.length()) {
            array.optJSONObject(index)?.let { add(readActiveTask(it)) }
        }
    }
}

internal fun HighlightItem.toJson(): JSONObject = JSONObject().apply {
    put("id", id)
    put("text", text)
    put("from", from ?: JSONObject.NULL)
    put("source", source)
    if (subtitleIndex != null) put("subtitleIndex", subtitleIndex)
    put("createdAt", createdAt)
}

private fun readHighlight(json: JSONObject): HighlightItem = HighlightItem(
    id = json.optStringOrDefault("id", ""),
    text = json.optStringOrDefault("text", ""),
    from = json.optDoubleOrNull("from"),
    source = if (json.optNullableString("source") == "overview") "overview" else "subtitle",
    subtitleIndex = json.optNullableInt("subtitleIndex")?.takeIf { it >= 0 },
    createdAt = json.optLongFlexible("createdAt", 0L)
)

internal fun readHighlights(array: JSONArray?): List<HighlightItem> {
    if (array == null) return emptyList()
    return buildList(array.length()) {
        for (index in 0 until array.length()) {
            array.optJSONObject(index)?.let { add(readHighlight(it)) }
        }
    }
}

private fun readOverviewChapters(array: JSONArray?) = buildList {
    val items = array?.toKotlinJsonArray() ?: return@buildList
    for (element in items) {
        (element as? JsonObject)?.let { add(decodeOverviewChapter(it)) }
    }
}

@Immutable
internal data class OverviewAnalysisModel(
    override val summary: String,
    override val chapters: List<OverviewChapter> = emptyList(),
    override val communitySupplement: List<String> = emptyList(),
    val rawJson: JSONObject = JSONObject(),
    override val questions: List<String> = emptyList(),
    override val hasConclusion: Boolean = false
) : OverviewContent {
    companion object {
        fun fromJson(json: JSONObject): OverviewAnalysisModel {
            val chapters = readOverviewChapters(json.optJSONArray("chapters"))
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
                communitySupplement = supplement,
                questions = json.suggestedQuestions(),
                rawJson = JSONObject(json.toString())
            )
        }
    }
}

@Immutable
internal data class AsrRecovery(val completed: Int, val updatedAt: Long)

@Immutable
internal data class ReaderSnapshotModel(
    val clipKey: String,
    val clip: VideoClip,
    val asrEligible: Boolean = false,
    val offline: Boolean = false,
    val pages: List<VideoPageItem> = emptyList(),
    val secondaryBody: List<SubtitleCue> = emptyList(),
    val secondaryLang: String? = null,
    val conversationId: String? = null,
    val overview: OverviewAnalysisModel? = null,
    val highlights: List<HighlightItem> = emptyList(),
    val activeTasks: List<ActiveTaskItem> = emptyList(),
    val asrRecovery: AsrRecovery? = null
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
                asrRecovery = snapshot.optJSONObject("asrRecovery")?.let {
                    AsrRecovery(it.getInt("completed"), it.getLong("updatedAt"))
                },
                offline = snapshot.optBooleanOrDefault("offline", false),
                pages = unchanged("pages")?.pages ?: readVideoPages(snapshot.optJSONArray("pages")),
                secondaryBody = unchanged("secondary")?.secondaryBody
                    ?: SubtitleCue.listFromJsonArray(secondary?.optJSONArray("body")),
                secondaryLang = secondary?.optNullableString("language"),
                conversationId = snapshot.optNullableString("conversationId"),
                overview = unchanged("overview")?.overview ?: overviewJson?.let(OverviewAnalysisModel::fromJson),
                highlights = unchanged("highlights")?.highlights
                    ?: readHighlights(snapshot.optJSONArray("highlights")),
                activeTasks = unchanged("activeTasks")?.activeTasks
                    ?: readActiveTasks(snapshot.optJSONArray("activeTasks"))
            )
        }

        fun fromReaderEvent(event: ReaderEvent): ReaderSnapshotModel? = event.snapshotModel
    }
}

internal val readerJson = mobileCoreJson

private fun JsonObject.legacyNumber(key: String): Long? {
    val value = this[key] as? JsonPrimitive ?: return null
    if (value.isString) return value.content.trim().toLongOrNull()
    return value.content.toLongOrNull() ?: value.doubleOrNull?.toLong()
}

private fun JsonObject.resolveUpdatedAt(): JsonObject {
    if ("updatedAtMs" !in this) return this
    val fields = toMutableMap()
    fields.remove("updatedAtMs")
    fields["updatedAt"] = JsonPrimitive(legacyNumber("updatedAt") ?: legacyNumber("updatedAtMs"))
    return JsonObject(fields)
}

private fun JsonObject.normalizeLegacyRow(): JsonObject {
    val fields = toMutableMap()
    for ((key, value) in this) {
        if (value == JsonNull) continue
        when (key) {
            "updatedAt" -> fields[key] = JsonPrimitive(legacyNumber(key))
            "messageCount" -> fields[key] = JsonPrimitive(legacyNumber(key)?.toInt())
            "isVideoContext", "hasOverview", "hasChat" ->
                if (value !is JsonPrimitive || value.isString || value.booleanOrNull == null) fields.remove(key)
            else -> if (value !is JsonPrimitive) fields.remove(key) else if (!value.isString) fields[key] = JsonPrimitive(value.content)
        }
    }
    return JsonObject(fields)
}

private inline fun <reified T> decodeRows(raw: String): List<T> =
    readerJson.parseToJsonElement(raw).jsonArray.mapNotNull { element ->
        val row = (element as? JsonObject)?.resolveUpdatedAt() ?: return@mapNotNull null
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
    val hasChat: Boolean = false,
    val unfinishedAsr: Boolean = false
) {
    companion object {
        fun listFromJson(raw: String): List<HistoryItem> = decodeRows(raw)
    }
}

@Immutable
@Serializable
internal data class ConversationSummaryModel(
    val id: String = "",
    val title: String = "新对话",
    @SerialName("updatedAt") val updatedAtMs: Long = 0L,
    val messageCount: Int = 0,
    val contextKey: String = "",
    val contextTitle: String = "",
    val contextUrl: String = "",
    val isVideoContext: Boolean = contextKey != GENERAL_CHAT_CONTEXT_KEY,
    val excerpt: String = ""
) {
    companion object {
        fun listFromJson(raw: String): List<ConversationSummaryModel> = decodeRows(raw)
    }
}

internal typealias AsrPreviewSnapshot = AsrPreviewData

internal fun parseAsrPreviewSnapshot(json: JSONObject?): AsrPreviewSnapshot? =
    json?.toKotlinJsonObject()?.let(::decodeAsrPreview)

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
        val asrPreview: AsrPreviewSnapshot? = parseAsrPreviewSnapshot(previewJson)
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
        val frame: OverviewFrame
    ) : ReaderUiEvent {
        override val requestId get() = frame.requestId
    }

    @Immutable
    data class OverviewReady(
        override val clipKey: String,
        override val requestId: String,
        val analysis: OverviewAnalysisModel
    ) : ReaderUiEvent

    @Immutable
    data class ChatStream(
        override val clipKey: String,
        val frame: ChatFrame,
        val offset: Long = 0
    ) : ReaderUiEvent {
        override val requestId get() = frame.requestId
    }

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
                "asr-ready" -> {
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
                    frame = decodeOverviewFrame(
                        payload = payload.toKotlinJsonObject() ?: return null,
                        fallbackRequestId = requestId
                    )
                )
                "overview-ready" -> {
                    val analysisJson = payload.optJSONObject("analysis") ?: JSONObject()
                    OverviewReady(
                        clipKey = clipKey,
                        requestId = requestId,
                        analysis = OverviewAnalysisModel.fromJson(analysisJson)
                    )
                }
                "chat" -> ChatStream(
                    clipKey = clipKey,
                    offset = event.offset,
                    frame = decodeChatFrame(
                        payload = payload.toKotlinJsonObject() ?: return null,
                        fallbackRequestId = requestId
                    )
                )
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
