package com.biliscript.reader

import com.biliscript.mobile.reader.ChatStore
import com.biliscript.mobile.reader.VideoConversation
import com.biliscript.mobile.reader.searchConversationMessages
import com.biliscript.mobile.reader.VideoConversationArchive
import com.biliscript.mobile.reader.searchVideoConversations
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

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
    archive: VideoConversationArchive, query: String, store: ChatStore? = null
): List<VideoConversation>? = withContext(Dispatchers.Default) {
    try {
        val rows = archive.conversationRows() ?: return@withContext null
        val keyword = query.trim()
        if (keyword.isEmpty()) return@withContext rows
        fun match(row: VideoConversation, excerpt: String) =
            VideoConversation(row.clip, row.track, excerpt, row.updated, row.messageCount, matchedQuery = keyword)
        if (store == null) searchVideoConversations(
            rows, keyword, { archive.read(it.clip, it.track) }, { input, script -> evaluateWorker(input, script) }, ::match
        ) else searchConversationMessages(
            rows, keyword, { store.searchMessages(it.id, null) }, { input, script -> evaluateWorker(input, script) }, ::match
        )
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
