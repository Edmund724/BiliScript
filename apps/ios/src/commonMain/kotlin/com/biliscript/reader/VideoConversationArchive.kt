package com.biliscript.reader

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.*

class VideoConversation(
    val clip: String,
    val track: String,
    val preview: String,
    val updated: Double,
    val messageCount: Int,
    val matchedQuery: String? = null
) {
    val id: String get() = "video:${clip.length}:$clip:$track"
}

// 只在主应用提供。null 表示读取失败，空列表表示没有视频对话。
interface VideoConversationArchive : ReadingArchive {
    fun listVideoConversations(): List<VideoConversation>?
    fun deleteVideoConversation(clip: String, track: String): Boolean
}

// 只向搜索 worker 提供问题、追加提问与最终回答。附件、引用和工具结果不参与检索。
@Serializable
private class SearchNotes(val turns: List<SearchTurn>)

@Serializable
private class SearchTurn(
    val question: String, val answer: String, val toolMessages: List<SearchMessage> = emptyList()
)

@Serializable
private class SearchMessage(val role: String, val content: String? = null)

private fun searchMessages(data: String) = buildJsonArray {
    fun message(role: String, text: String) = addJsonObject {
        put("role", role)
        put("content", text)
    }
    for (turn in subtitleJson.decodeFromString<SearchNotes>(data).turns) {
        message("user", turn.question)
        for (part in turn.toolMessages) {
            if (part.role == "user") message("user", checkNotNull(part.content))
        }
        message("assistant", turn.answer)
    }
}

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
        val results = mutableListOf<VideoConversation>()
        // 分批交给同一个 worker，避免一次保留书架上全部对话的正文。
        for (batch in rows.chunked(16)) {
            val records = batch.mapNotNull { row ->
                ensureActive()
                val data = archive.read(row.clip, row.track) ?: return@mapNotNull null
                ensureActive()
                val messages = searchMessages(data)
                // 读取目录后被删除的轨道没有正文，不能再显示之前的预览。
                if (messages.isEmpty()) null else row to messages
            }
            if (records.isEmpty()) continue
            val result = evaluateWorker(buildJsonObject {
                put("keyword", keyword)
                put("threads", JsonArray(records.map { it.second }))
            }, """
                return JSON.stringify(input.threads.map(messages =>
                    biliscriptCore.findConversationExcerpt(messages, input.keyword)));
            """)
            val excerpts = Json.parseToJsonElement(result).jsonArray
            check(excerpts.size == records.size)
            records.forEachIndexed { index, (row, _) ->
                val excerpt = excerpts[index].jsonPrimitive.contentOrNull
                results += if (excerpt == null) row else VideoConversation(
                    row.clip, row.track, excerpt, row.updated, row.messageCount, matchedQuery = keyword
                )
            }
        }
        results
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
    if (chat?.generating == true) {
        chat.stop()
        chat.awaitReply()
    }
    if (!withContext(Dispatchers.Default) { archive.deleteVideoConversation(clip, track) }) return false
    shown?.chats?.remove(track)
    shown?.reading?.forgetConversation(track)
    drafts.forgetConversation(clip, track)
    return true
}
