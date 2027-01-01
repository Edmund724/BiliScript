package com.biliscript.mobile.reader

import kotlin.uuid.Uuid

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

// rows 为 [{key, json}]，keys 为 JSON 字符串数组。
interface GeneralChatArchive {
    fun chatAssetKeys(): String?
    fun readChatAsset(key: String): String?
    fun writeChatAssets(rows: String): Boolean
    fun removeChatAssets(keys: String): Boolean
}

// 默认话题与阅读笔记共用原行。新话题只扩展归档键，播放器始终使用真实字幕轨。
internal data class VideoTopic(val clip: String, val track: String, val topic: String? = null) {
    val storageTrack get() = if (topic == null) track else "$PREFIX${topic.length}:$topic:$track"
    val id get() = "video:${clip.length}:$clip:$storageTrack"

    companion object {
        private const val PREFIX = "bs-topic:"

        fun create(clip: String, track: String) = VideoTopic(clip, track, Uuid.random().toString())

        fun fromStorage(clip: String, storageTrack: String): VideoTopic {
            val (topic, track) = splitKey(storageTrack, PREFIX) ?: return VideoTopic(clip, storageTrack)
            return VideoTopic(clip, track, topic)
        }

        fun parse(id: String): VideoTopic? {
            val (clip, track) = splitKey(id, "video:") ?: return null
            return fromStorage(clip, track)
        }

        private fun splitKey(key: String, prefix: String): Pair<String, String>? {
            if (!key.startsWith(prefix)) return null
            val separator = key.indexOf(':', prefix.length)
            if (separator < 0) return null
            val length = key.substring(prefix.length, separator).toIntOrNull() ?: return null
            val start = separator + 1
            if (length !in 1 until key.length - start || key[start + length] != ':') return null
            return key.substring(start, start + length) to key.substring(start + length + 1)
        }
    }
}

class VideoConversation(
    val clip: String,
    val track: String,
    val preview: String,
    val updated: Double,
    val messageCount: Int,
    val matchedQuery: String? = null
) {
    val id: String get() = VideoTopic.fromStorage(clip, track).id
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
