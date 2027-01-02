package com.biliscript.reader

import com.biliscript.mobile.core.findChapterCueIndex
import com.biliscript.mobile.core.findCueIndexAt
import com.biliscript.mobile.reader.VideoPageItem
import com.biliscript.mobile.chat.ChatFrame
import com.biliscript.mobile.chat.ChatTextAttachment
import com.biliscript.mobile.settings.TextAttachmentLimits
import com.biliscript.mobile.settings.MobileSettings
import com.biliscript.mobile.chat.MobileChatTurn
import com.biliscript.mobile.chat.OverviewFrame
import com.biliscript.mobile.reader.OfficialSummary
import com.biliscript.mobile.reader.OverviewChapter
import com.biliscript.mobile.reader.OverviewContent
import com.biliscript.mobile.reader.PartSearchRequest
import com.biliscript.mobile.reader.PartSearchResult
import com.biliscript.mobile.reader.ReaderCue
import com.biliscript.mobile.reader.ReadingSubtitleUnavailable
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.flow.StateFlow
import kotlinx.serialization.json.*

internal data class Cue(override val from: Double, val end: Double, override val content: String) : ReaderCue
internal data class Transcript(
    val code: String, val cues: List<Cue>, val label: String = code, val translatedTo: String? = null,
    val timestampsReliable: Boolean = false
)
internal fun Transcript.translated(language: String, lines: List<String>) = copy(
    cues = cues.mapIndexed { index, cue -> cue.copy(content = lines[index]) },
    translatedTo = language
)

internal data class Video(
    val clipKey: String,
    val title: String,
    val author: String,
    val url: String,
    val tracks: List<Transcript>,
    val duration: Double,
    val coverUrl: String = "",
    val pageIndex: Int = 1,
    val pages: List<VideoPageItem> = emptyList(),
    val uploadDate: String = "",
    val initialQuestions: List<String> = emptyList(),
    val sourceChapters: List<OverviewChapter> = emptyList(),
    val offline: Boolean = false,
    val multiPart: Boolean = false,
    val inSeason: Boolean = false,
    val bvid: String = "",
    val cid: String = "",
    val aid: String = ""
)
internal typealias Turn = MobileChatTurn

// 一轮内的工具和追加提问须保留原始顺序，下一次发送时才能还原工具上下文。
internal data class StoredTurn(
    val turn: Turn, val toolMessages: List<JsonObject> = emptyList(),
    val userId: String? = null, val assistantId: String? = null
)

internal typealias TakeSteers = suspend () -> List<JsonObject>

internal data class VideoChatContext(
    val summaryAnchor: JsonObject? = null,
    val transcriptMode: String? = null,
    val danmakuDigest: JsonObject? = null
)

internal class TurnHistory(val rows: List<StoredTurn>, var context: VideoChatContext = VideoChatContext()) : AbstractList<Turn>() {
    constructor(vararg turns: Turn) : this(turns.map { StoredTurn(it) })
    override val size get() = rows.size
    override fun get(index: Int) = rows[index].turn
}

internal class Overview(val analysis: JsonObject) : OverviewContent {
    override val hasConclusion = analysis["hasConclusion"]?.jsonPrimitive?.boolean == true
    override val communitySupplement = analysis["communitySupplement"]?.jsonArray.orEmpty().map { it.jsonPrimitive.content }
    override val summary = analysis.string("summary")
    private val entries = analysis.getValue("chapters").jsonArray
    override val chapters = entries.mapIndexed { index, item ->
        val chapter = item.jsonObject
        val start = chapter.getValue("from").jsonPrimitive.double
        // 章节允许重叠，仅在缺少结束时间时借用下一章起点。
        val end = chapter["to"]?.jsonPrimitive?.doubleOrNull
            ?: entries.getOrNull(index + 1)?.jsonObject?.getValue("from")?.jsonPrimitive?.double
            ?: Double.POSITIVE_INFINITY
        // 只有不足一秒的片尾章需要补足最后一秒。
        val limit = if (index == entries.lastIndex && end == start) start.toInt() + 1.0 else end
        OverviewChapter(chapter.string("title"), start, chapter.string("summary"), limit)
    }
    override val questions = analysis["questions"]?.jsonArray.orEmpty().map { it.jsonPrimitive.content }
    val incomplete = analysis["summaryFailed"]?.jsonPrimitive?.boolean == true ||
        !analysis["failedRanges"]?.jsonArray.isNullOrEmpty() ||
        entries.any { it.jsonObject["missingSummary"]?.jsonPrimitive?.boolean == true }
}

internal fun Transcript.indexAt(seconds: Double) = findCueIndexAt(cues, seconds)

internal fun Transcript.chapterIndex(chapter: OverviewChapter) = chapterIndex(chapter.timeSec, chapter.toSec ?: Double.POSITIVE_INFINITY)

internal fun Transcript.chapterIndex(seconds: Double, end: Double = Double.POSITIVE_INFINITY): Int =
    findChapterCueIndex(cues, { cues[it].end }, seconds, end)

internal class AttachmentRejected(message: String) : Exception(message)

internal class SubtitleUnavailable(
    message: String,
    asrEligible: Boolean = false,
    reason: String? = null,
    fetchState: String? = null
) : ReadingSubtitleUnavailable(message, asrEligible, reason, fetchState)

internal fun List<Cue>.matching(query: String): List<IndexedValue<Cue>> {
    val term = query.trim()
    return withIndex().filter { it.value.content.contains(term, ignoreCase = true) }
}

internal fun String.asObject() = Json.parseToJsonElement(this).jsonObject
internal fun JsonObject.string(key: String) = getValue(key).jsonPrimitive.content
internal fun JsonElement.cues() = jsonArray.map { element ->
    val s = element.jsonObject
    Cue(s.getValue("from").jsonPrimitive.double, s.getValue("to").jsonPrimitive.double, s.string("content"))
}

internal class CostPrompt(val message: String) {
    val decision = CompletableDeferred<Boolean>()
}

internal data class TranslationTargets(val default: String, val options: Map<String, String>)

internal val defaultChatSettings = MobileSettings()

internal interface Reader {
    val taskHost: TaskHost? get() = null
    val clipKey: String
    val chatSettings: MobileSettings get() = defaultChatSettings
    fun danmaku(track: Transcript): JsonObject? = null
    suspend fun videoStreamUrls(): List<String> = emptyList()
    val translations: TranslationStore? get() = null
    val translationProfile: TranslationProfile?
    suspend fun translationTargets(track: Transcript): TranslationTargets
    suspend fun translate(track: Transcript, target: String, progress: (Int) -> Unit): List<String>?
    val costPrompt: StateFlow<CostPrompt?>
    val sample: Boolean
    val activeChatModel: ChatModel?
    val modelName: String?
    val configured: Boolean get() = modelName != null
    suspend fun canCompact(id: String?, history: TurnHistory): Boolean
    suspend fun compact(id: String?, history: TurnHistory, topicId: String? = null): JsonObject?
    suspend fun open(): Video
    suspend fun textAttachmentLimits(): TextAttachmentLimits
    suspend fun readTextAttachment(name: String, mime: String, bytes: ByteArray, existingCount: Int): ChatTextAttachment
    suspend fun ankiFile(cards: JsonObject, title: String): ReaderFile
    suspend fun parseWidgetPayload(kind: String, source: String): String
    suspend fun loadOfficialSummary(): OfficialSummary?
    suspend fun searchParts(request: PartSearchRequest): List<PartSearchResult>
    suspend fun loadTrack(track: Transcript): Transcript
    suspend fun summarize(
        track: Transcript, forceRefresh: Boolean = true, deep: Boolean = false, emit: (OverviewFrame) -> Unit
    ): Overview?
    suspend fun ask(
        turn: Turn, track: Transcript, index: Int, history: TurnHistory = TurnHistory(),
        overview: Overview? = null, onTools: (List<JsonObject>) -> Unit = {}, takeSteers: TakeSteers? = null,
        topicId: String? = null, emit: (ChatFrame) -> Unit
    ): Boolean
    fun stop(topicId: String) = stop()
    fun stop()
}
