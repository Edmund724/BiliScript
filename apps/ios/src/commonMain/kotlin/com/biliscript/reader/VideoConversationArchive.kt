package com.biliscript.reader

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

class VideoConversation(
    val clip: String,
    val track: String,
    val preview: String,
    val updated: Double,
    val messageCount: Int
) {
    val id: String get() = "video:${clip.length}:$clip:$track"
}

// 只在主应用提供。null 表示读取失败，空列表表示没有视频对话。
interface VideoConversationArchive {
    fun listVideoConversations(): List<VideoConversation>?
    fun deleteVideoConversation(clip: String, track: String): Boolean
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
