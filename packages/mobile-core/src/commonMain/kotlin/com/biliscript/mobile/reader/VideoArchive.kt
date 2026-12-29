package com.biliscript.mobile.reader

// 由宿主区分可清理的最近阅读记录和长期保存的用户数据。
interface ReadingArchive {
    fun visit(clip: String, title: String, author: String, url: String, coverUrl: String): String?
    fun select(clip: String, track: String, seconds: Double)
    fun read(clip: String, track: String): String?
    fun readOverview(clip: String, track: String, revision: String): String?
    fun cacheOverview(clip: String, track: String, revision: String, data: String): Boolean
    fun save(clip: String, track: String, data: String, preview: String, conversationChanged: Boolean): Boolean
}

// 译文属于阅读记录，随视频删除，不随临时音频或网络缓存清理。
interface TranslationArchive {
    fun readTranslation(clip: String, track: String, target: String): String?
    fun saveTranslation(clip: String, track: String, target: String, data: String): Boolean
}

// 只有正在处理的分 P 能写入可恢复的转写分片。
interface TranscriptionChunks {
    fun readChunks(clip: String): List<String>
    fun saveChunk(clip: String, key: String, data: String)
    fun removeChunk(key: String)
}

// 与 worker 的 __bsStorage 一致。rows 为 [{key, json}]，keys 为 JSON 字符串数组。
interface GeneralChatArchive {
    fun chatAssetKeys(): String?
    fun readChatAsset(key: String): String?
    fun writeChatAssets(rows: String): Boolean
    fun removeChatAssets(keys: String): Boolean
}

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

class LibraryItem(
    val clip: String,
    val title: String,
    val author: String,
    val url: String,
    val recent: Boolean,
    val favorite: Boolean,
    val preview: String,
    val conversationTrack: String?,
    val updated: Double,
    val hasOverview: Boolean,
    val coverUrl: String
)

interface VideoArchive : ReadingArchive, TranslationArchive, TranscriptionChunks, GeneralChatArchive {
    fun prepareChatTranscription(clip: String, title: String, author: String, url: String, coverUrl: String): Boolean
    fun readTranscription(clip: String): String?
    fun cacheTranscription(clip: String, data: String)
    val videos: List<LibraryItem>
    val error: String?
    fun refresh()
    fun toggleFavorite(clip: String)
    fun hideRecent(clip: String)
    fun deleteVideo(clip: String)
}
