package com.biliscript.reader

import com.biliscript.mobile.reader.GeneralRecallIndex
import com.biliscript.mobile.reader.VideoArchive
import com.biliscript.mobile.reader.VideoConversation
import com.biliscript.mobile.reader.VideoTopic
import com.biliscript.mobile.reader.videoRecallMessages
import com.biliscript.mobile.reader.VideoConversationArchive
import com.biliscript.mobile.reader.searchVideoConversations
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

// 页面读写与回填结果都在主线程提交，后台读取期间发生的更新或删除优先。
internal class VideoHistory {
    val index = GeneralRecallIndex()
    private val changed = mutableSetOf<VideoTopic>()
    private val removedClips = mutableSetOf<String>()
    private var loading = true

    suspend fun load(archive: VideoArchive) {
        try {
            withContext(Dispatchers.Default) { runCatching { index.loadStream(archive) } }
            val videos = archive as? VideoConversationArchive ?: return
            val rows = withContext(Dispatchers.Default) { videos.conversationRows() } ?: return
            for (row in rows.asReversed()) {
                val topic = VideoTopic.fromStorage(row.clip, row.track)
                val messages = withContext(Dispatchers.Default) {
                    videos.read(row.clip, row.track)?.let { runCatching { videoRecallMessages(it) }.getOrNull() }
                } ?: continue
                if (topic !in changed && row.clip !in removedClips) index.replaceVideo(topic, messages)
            }
        } finally {
            loading = false
            changed.clear()
            removedClips.clear()
        }
    }

    fun replace(topic: VideoTopic, data: String) {
        if (loading) changed.add(topic)
        index.replaceVideo(topic, videoRecallMessages(data))
    }

    fun remove(topic: VideoTopic) {
        if (loading) changed.add(topic)
        index.removeVideo(topic)
    }

    fun removeClip(clip: String) {
        if (loading) removedClips.add(clip)
        index.removeClip(clip)
    }
}

internal fun VideoConversationArchive.conversationRows(): List<VideoConversation>? =
    listVideoConversations()

internal fun ReaderSessionState.liveConversations(): List<VideoConversation> = chats.values.mapNotNull { chat ->
    val last = chat.turns.lastOrNull() ?: return@mapNotNull null
    val updated = last.createdAtMs ?: return@mapNotNull null
    VideoConversation(
        chat.topic.clip, chat.topic.storageTrack, last.question.take(80), updated / 1000.0,
        chat.turns.sumOf { 2 + it.followUpQuestions.size }
    )
}

internal suspend fun CoreReader.videoConversations(
    archive: VideoConversationArchive, query: String
): List<VideoConversation>? = withContext(Dispatchers.Default) {
    try {
        val rows = archive.conversationRows() ?: return@withContext null
        val keyword = query.trim()
        if (keyword.isEmpty()) return@withContext rows
        searchVideoConversations(
            rows, keyword,
            read = { archive.read(it.clip, it.track) },
            evaluate = { input, script -> evaluateWorker(input, script) }
        ) { row, excerpt ->
            VideoConversation(row.clip, row.track, excerpt, row.updated, row.messageCount, matchedQuery = keyword)
        }
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        null
    }
}

internal suspend fun VideoConversation.deleteFrom(
    archive: VideoConversationArchive, page: ReaderSessionState?, drafts: ReaderDrafts
): Boolean {
    val shown = page?.takeIf { it.video.clipKey == clip }
    val chat = shown?.chats?.get(track)
    suspend fun remove() = withContext(Dispatchers.Default) { archive.deleteVideoConversation(clip, track) }
    if (!(chat?.session?.delete(::remove) ?: remove())) return false
    shown?.forgetConversation(track)
    drafts.forgetConversation(clip, track)
    return true
}
