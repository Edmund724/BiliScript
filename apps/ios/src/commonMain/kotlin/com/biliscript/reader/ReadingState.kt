package com.biliscript.reader

import androidx.compose.runtime.*
import com.biliscript.mobile.reader.HighlightItem
import com.biliscript.mobile.reader.ReadingArchive
import com.biliscript.mobile.reader.StoredChats
import com.biliscript.mobile.reader.TrackPositionTracker
import com.biliscript.mobile.reader.VideoTopic
import com.biliscript.mobile.reader.indexSubtitleHighlights
import com.biliscript.mobile.reader.toggleSubtitleHighlights
import kotlin.time.Clock
import kotlinx.serialization.json.*

internal class ReadingState(
    private val archive: ReadingArchive,
    private val video: Video,
    requestedTrack: String? = null,
    private val tracker: TrackPositionTracker = TrackPositionTracker(
        archive = archive,
        clipKey = video.clipKey,
        title = video.title,
        author = video.author,
        url = video.url,
        coverUrl = video.coverUrl,
        requestedTrack = requestedTrack
    )
) {
    private val clip = video.clipKey

    fun recordVisit() = tracker.recordVisit()

    val opensConversation get() = tracker.opensConversation
    val preferred get() = tracker.preferredTrack
    private val sessions = mutableMapOf<String, TrackNotes>()

    fun selected(track: Transcript): Int =
        tracker.selectedIndex(track.code, track.cues.map(Cue::from))

    fun activate(track: Transcript) =
        tracker.activate(track.code, track.cues.map(Cue::from))

    fun select(track: Transcript, index: Int) =
        tracker.select(track.code, track.cues.map(Cue::from), index)

    fun forgetConversation(track: String) {
        sessions.remove(track)
    }

    fun notes(track: Transcript, topic: VideoTopic = VideoTopic(clip, track.code)) =
        sessions.getOrPut(topic.storageTrack) { TrackNotes(archive, clip, track, topic) }
}

internal class TrackNotes(
    private val archive: ReadingArchive, private val clip: String, private val track: Transcript,
    val topic: VideoTopic = VideoTopic(clip, track.code)
) {
    private var highlights by mutableStateOf<List<HighlightItem>>(emptyList())
    val marked by derivedStateOf { indexSubtitleHighlights(highlights, track.cues) }
    val marks get() = highlights.mapNotNull { it.from }
    var failed by mutableStateOf(false)
        private set
    var history = TurnHistory()
        private set
    // 同一个轨道可能重新发布字幕，旧概览不能用作新字幕的对话上下文。
    private val revision = track.cues.hashCode().toString()
    val overview = archive.readOverview(clip, track.code, revision)?.let {
        runCatching { Overview(it.asObject()) }.getOrNull()
    }
    private var readable = true
    private var conversationEpoch: String? = null

    init {
        archive.read(clip, topic.storageTrack)?.let { data ->
            try {
                val record = data.asObject()
                conversationEpoch = record["conversationEpoch"]?.jsonPrimitive?.contentOrNull
                history = TurnHistory(
                    record.getValue("turns").jsonArray.map { it.jsonObject.turn() },
                    VideoChatContext(
                        summaryAnchor = record["summaryAnchor"] as? JsonObject,
                        transcriptMode = (record["transcriptMode"] as? JsonPrimitive)?.contentOrNull
                            ?.takeIf { it == "full" || it == "hybrid" },
                        danmakuDigest = record["danmakuDigest"] as? JsonObject
                    )
                )
                val times = record.getValue("marks").jsonArray
                if (times.isNotEmpty()) {
                    val rows = track.cues.indices.associateBy { track.cues[it].from }
                    highlights = times.mapIndexed { index, value ->
                        val from = value.jsonPrimitive.double
                        val row = rows[from]
                        HighlightItem(
                            id = "saved-$index", from = from, subtitleIndex = row,
                            text = row?.let { track.cues[it].content }.orEmpty()
                        )
                    }
                }
            } catch (_: Exception) {
                // 不用空白记录覆盖读取失败的用户资产。
                readable = false
                failed = true
            }
        }
    }

    fun toggle(indices: List<Int>) {
        if (!readable || indices.isEmpty()) return
        highlights = toggleSubtitleHighlights(
            highlights, indices, track.cues, marked, Clock.System.now().toEpochMilliseconds()
        ).first
        persist(conversationChanged = false)
    }

    fun save(turns: TurnHistory) {
        if (!readable) return
        val store = (archive as? StoredChats)?.conversationStore
        if (store == null || turns.isEmpty()) {
            history = turns
            persist(conversationChanged = true)
            return
        }
        // 编辑时先写待重试的问题，回答完成后原位替换。写失败时仍按最后成功落盘的前缀补齐。
        var first = 0
        var position = 0
        while (first < turns.lastIndex && first < history.size && history.rows[first] == turns.rows[first]) {
            position += 2 + turns.rows[first].toolMessages.size
            first++
        }
        val changed = buildJsonArray {
            for (index in first..turns.lastIndex) add(turns.rows[index].record())
        }
        val context = buildJsonObject {
            conversationEpoch?.let { put("conversationEpoch", it) }
            turns.context.transcriptMode?.let { put("transcriptMode", it) }
            turns.context.danmakuDigest?.let { put("danmakuDigest", it) }
            putJsonArray("marks") { marks.forEach { add(it) } }
        }
        failed = !store.saveTurnSuffix(topic.id, null, position, changed,
            Clock.System.now().toEpochMilliseconds(), turns.context.summaryAnchor, context)
        if (!failed) history = turns
    }

    fun saveOverview(value: Overview) {
        if (!archive.cacheOverview(clip, track.code, revision, value.analysis.toString())) failed = true
    }

    private fun persist(conversationChanged: Boolean) {
        val data = buildJsonObject {
            conversationEpoch?.let { put("conversationEpoch", it) }
            history.context.summaryAnchor?.let { put("summaryAnchor", it) }
            history.context.transcriptMode?.let { put("transcriptMode", it) }
            history.context.danmakuDigest?.let { put("danmakuDigest", it) }
            putJsonArray("marks") { marks.forEach { add(it) } }
            if (conversationChanged || archive !is StoredChats) {
                putJsonArray("turns") { history.rows.forEach { add(it.record()) } }
            }
        }
        val preview = history.lastOrNull()?.question.orEmpty().take(80)
        failed = !archive.save(clip, topic.storageTrack, data.toString(), preview, conversationChanged)
    }
}
