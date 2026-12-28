package com.biliscript.reader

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
