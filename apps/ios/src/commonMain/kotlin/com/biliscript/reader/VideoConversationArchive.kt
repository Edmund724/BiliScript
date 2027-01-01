package com.biliscript.reader

import com.biliscript.mobile.reader.VideoConversation
import com.biliscript.mobile.reader.VideoConversationArchive
import com.biliscript.mobile.reader.searchVideoConversations
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

internal fun VideoConversationArchive.conversationRows(videoKey: String?): List<VideoConversation>? {
    val rows = listVideoConversations() ?: return null
    return if (videoKey == null) rows else rows.filter { it.clip == videoKey }
}

internal suspend fun CoreReader.videoConversations(
    archive: VideoConversationArchive, query: String, videoKey: String? = null
): List<VideoConversation>? = withContext(Dispatchers.Default) {
    try {
        val rows = archive.conversationRows(videoKey) ?: return@withContext null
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
    shown?.chats?.remove(track)
    shown?.reading?.forgetConversation(track)
    drafts.forgetConversation(clip, track)
    return true
}
