package com.biliscript.reader

import androidx.compose.runtime.*
import com.biliscript.mobile.reader.HighlightItem
import com.biliscript.mobile.reader.indexSubtitleHighlights
import com.biliscript.mobile.reader.toggleSubtitleHighlights
import kotlin.time.Clock
import kotlinx.serialization.json.*

// 由宿主区分可清理的最近阅读记录和长期保存的用户数据。
interface ReadingArchive {
    fun visit(clip: String, title: String, author: String, url: String, coverUrl: String): String?
    fun select(clip: String, track: String, seconds: Double)
    fun read(clip: String, track: String): String?
    fun readOverview(clip: String, track: String, revision: String): String?
    fun cacheOverview(clip: String, track: String, revision: String, data: String): Boolean
    fun save(clip: String, track: String, data: String, preview: String, conversationChanged: Boolean): Boolean
}

internal class ReadingState(
    private val archive: ReadingArchive, private val video: Video, requestedTrack: String? = null
) {
    private val clip = video.clipKey

    fun recordVisit() = archive.visit(clip, video.title, video.author, video.url, video.coverUrl)

    // 重访保留当前选区，只在新建会话时恢复各轨历史进度。
    private val positions = recordVisit()
        ?.let { data ->
            runCatching {
                Json.parseToJsonElement(data).jsonArray.associate {
                    it.jsonObject.string("track") to it.jsonObject.getValue("seconds").jsonPrimitive.double
                }
            }.getOrNull()
        }
        .orEmpty().toMutableMap()
    val opensConversation = requestedTrack != null
    val preferred = requestedTrack ?: positions.keys.firstOrNull()
    private val sessions = mutableMapOf<String, TrackNotes>()

    fun selected(track: Transcript): Int {
        val time = positions[track.code] ?: return 0
        return track.indexAt(time)
    }

    fun activate(track: Transcript) {
        // 切轨只更新最近使用顺序，缺段时保留原始进度。
        val time = positions[track.code] ?: track.cues.firstOrNull()?.from ?: return
        archive.select(clip, track.code, time)
    }

    fun select(track: Transcript, index: Int) {
        val time = track.cues.getOrNull(index)?.from ?: return
        positions[track.code] = time
        archive.select(clip, track.code, time)
    }

    fun forgetConversation(track: String) {
        sessions.remove(track)
    }

    fun notes(track: Transcript) = sessions.getOrPut(track.code) {
        TrackNotes(archive, clip, track)
    }
}

internal class TrackNotes(
    private val archive: ReadingArchive, private val clip: String, private val track: Transcript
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
        archive.read(clip, track.code)?.let { data ->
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
        history = turns
        persist(conversationChanged = true)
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
            putJsonArray("turns") { history.rows.forEach { add(it.record()) } }
        }
        val preview = history.lastOrNull()?.question.orEmpty().take(80)
        failed = !archive.save(clip, track.code, data.toString(), preview, conversationChanged)
    }
}
