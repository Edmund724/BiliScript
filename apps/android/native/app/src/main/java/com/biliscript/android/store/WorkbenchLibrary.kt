package com.biliscript.android.store

import com.biliscript.android.model.ConversationSummaryModel
import com.biliscript.android.model.HistoryItem
import com.biliscript.android.model.SubtitleCue
import com.biliscript.android.model.readHighlights
import com.biliscript.android.model.readerJson
import com.biliscript.mobile.core.TEXT_ATTACHMENT_MAX_BYTES
import com.biliscript.mobile.reader.LocalRecord
import com.biliscript.mobile.reader.MobileStorage
import com.biliscript.mobile.reader.byRecency
import com.biliscript.mobile.reader.formatTimestampSeconds
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.decodeFromJsonElement
import org.json.JSONArray
import org.json.JSONObject

internal enum class LibraryKind { VIDEO, HIGHLIGHT, CHAT }

private fun videoId(clip: String) = "video:$clip"
private fun highlightId(clip: String, id: String) = "highlight:$clip:$id"
private val episodeKey = Regex("^(?:pgc|cheese)~(\\d+)$")
private fun String.displayTitle() = episodeKey.matchEntire(this)?.let { "ep" + it.groupValues[1] } ?: this

internal data class LibraryItem(
    val id: String,
    val kind: LibraryKind,
    val title: String,
    val detail: String,
    val updatedAt: Long,
    val clipKey: String,
    val input: String,
    val coverUrl: String = "",
    val author: String = "",
    val conversationId: String? = null
)

@Serializable
internal data class LibraryTopic(val id: String, val name: String, val itemIds: Set<String>)

internal data class LibrarySnapshot(
    val items: List<LibraryItem>,
    val favorites: Set<String>,
    val topics: List<LibraryTopic>
)

@Serializable
private data class SavedVideo(
    val clipKey: String,
    val input: String,
    val title: String,
    val author: String,
    val coverUrl: String,
    val updatedAt: Long
) {
    fun item() = LibraryItem(
        videoId(clipKey), LibraryKind.VIDEO, title, author, updatedAt, clipKey, input, coverUrl, author
    )
}

@Serializable
private data class LibraryIndex(
    val favorites: Set<String> = emptySet(),
    val topics: List<LibraryTopic> = emptyList(),
    val videos: Map<String, SavedVideo> = emptyMap()
) {
    fun withSources(items: List<LibraryItem>): LibraryIndex {
        val retained = favorites + topics.flatMap { it.itemIds }
        val sources = videos.filterKeys { it in retained }.toMutableMap()
        for (item in items) {
            if (item.id !in retained || item.kind != LibraryKind.VIDEO) continue
            sources[item.id] = SavedVideo(
                item.clipKey, item.input, item.title, item.author, item.coverUrl, item.updatedAt
            )
        }
        return copy(videos = sources)
    }
}

internal class WorkbenchLibrary(private val storage: MobileStorage) {
    private companion object {
        const val ASSETS = "user-asset"
        const val INDEX = "androidLibrary:v1"
        const val SUBTITLES = "biliscript_subtitle_cache_"
    }

    private val history get() = storage.history

    private fun index() = storage.read(ASSETS, INDEX)?.let { Json.decodeFromString<LibraryIndex>(it) } ?: LibraryIndex()

    private suspend fun update(items: List<LibraryItem>, edit: (LibraryIndex) -> LibraryIndex) = withContext(Dispatchers.IO) {
        storage.serialized {
            val next = edit(index()).withSources(items)
            storage.persist(ASSETS, listOf(LocalRecord(INDEX, Json.encodeToString(next))))
            Unit
        }
    }

    suspend fun toggleFavorite(item: LibraryItem) = update(listOf(item)) { current ->
        val ids = current.favorites
        current.copy(favorites = if (item.id in ids) ids - item.id else ids + item.id)
    }

    suspend fun createTopic(name: String, items: List<LibraryItem>) = update(items) { current ->
        val title = name.trim()
        require(title.isNotEmpty()) { "请输入专题名称。" }
        require(current.topics.none { it.name == title }) { "已有同名专题，请换一个名称。" }
        val topic = LibraryTopic(UUID.randomUUID().toString(), title, items.map { it.id }.toSet())
        current.copy(topics = current.topics + topic)
    }

    private suspend fun editTopic(id: String, items: List<LibraryItem>, edit: (Set<String>) -> Set<String>) =
        update(items) { current ->
            require(current.topics.any { it.id == id }) { "专题已删除，请重新选择。" }
            current.copy(topics = current.topics.map {
                if (it.id == id) it.copy(itemIds = edit(it.itemIds)) else it
            })
        }

    suspend fun addTopicItems(id: String, items: List<LibraryItem>) =
        editTopic(id, items) { it + items.map { item -> item.id } }

    suspend fun removeTopicItems(id: String, ids: Set<String>) = editTopic(id, emptyList()) { it - ids }

    suspend fun deleteTopic(id: String) = update(emptyList()) { current ->
        current.copy(topics = current.topics.filterNot { it.id == id })
    }

    private fun highlights(clip: String) = readHighlights(JSONArray(history.loadHighlights(clip)))

    private fun summary(clip: String) = history.overview(clip)?.let { JSONObject(it).optString("summary") }.orEmpty()

    private fun latestTracks() = storage.serialized {
        storage.metadata().filter { it.family == SUBTITLES }.groupBy { it.clipKey }.mapValues { (_, tracks) ->
            tracks.maxWith(byRecency).key
        }
    }

    private fun subtitleLines(key: String?) = key?.let { storage.serialized { storage.read("cache", it) } }
        ?.let { readerJson.decodeFromString<List<SubtitleCue>>(it) }.orEmpty()

    suspend fun load(keyword: String = ""): LibrarySnapshot = withContext(Dispatchers.IO) {
        val query = keyword.trim()
        val index = storage.serialized { index() }
        val videos = index.videos.values.associateBy { it.clipKey }.toMutableMap()
        for ((meta, record) in history.visits()) {
            val row = readerJson.decodeFromJsonElement<HistoryItem>(record)
            videos[meta.clipKey] = SavedVideo(
                meta.clipKey, row.input, row.title.displayTitle(), row.author, row.coverUrl, meta.lastUsedAtMs
            )
        }
        val matches = mutableListOf<LibraryItem>()
        val keys = videos.keys.mapTo(mutableSetOf(), ::videoId)
        val tracks = if (query.isBlank()) emptyMap() else latestTracks()
        for (video in videos.values) {
            ensureActive()
            val overview = summary(video.clipKey)
            val detail = when {
                query.isEmpty() || listOf(video.title, video.author, video.input).any { it.contains(query, true) } ->
                    overview.ifBlank { video.author }
                overview.contains(query, true) -> overview
                else -> subtitleLines(tracks[video.clipKey]).firstOrNull { it.content.contains(query, true) }?.content
                    ?: continue
            }
            matches += video.item().copy(detail = detail.take(120))
        }
        for (clip in history.highlightClips()) {
            ensureActive()
            val video = videos[clip]
            for (mark in highlights(clip)) {
                val id = highlightId(clip, mark.id)
                keys += id
                val label = if (mark.source == "overview") "概览高亮" else "字幕高亮"
                val time = mark.from?.let { " · " + formatTimestampSeconds(it) }.orEmpty()
                val title = (video?.title ?: label) + time
                if (query.isNotEmpty() && !title.contains(query, true) && !mark.text.contains(query, true)) continue
                matches += LibraryItem(
                    id, LibraryKind.HIGHLIGHT, title, mark.text, mark.createdAt, clip, video?.input.orEmpty()
                )
            }
        }
        val conversations = ConversationSummaryModel.listFromJson(history.listConversations(null, query))
        for (chat in conversations) {
            val id = "chat:" + chat.contextKey + ":" + chat.id
            keys += id
            matches += LibraryItem(
                id, LibraryKind.CHAT, chat.title.displayTitle(), chat.excerpt.ifBlank { chat.contextTitle.displayTitle() },
                chat.updatedAtMs, chat.contextKey, chat.contextUrl, conversationId = chat.id
            )
        }
        // 搜索只返回命中的对话，专题中未命中的对话仍需保留。
        fun visible(ids: Set<String>) = ids.filterTo(mutableSetOf()) { it in keys || (query.isNotEmpty() && it.startsWith("chat:")) }
        LibrarySnapshot(
            matches.sortedByDescending { it.updatedAt },
            visible(index.favorites),
            index.topics.map { it.copy(itemIds = visible(it.itemIds)) }
        )
    }

    private fun content(item: LibraryItem, tracks: Map<String, String>): String = when (item.kind) {
        LibraryKind.HIGHLIGHT -> highlights(item.clipKey).firstOrNull {
            item.id == highlightId(item.clipKey, it.id)
        }?.text.orEmpty()
        LibraryKind.CHAT -> history.conversationText(item.clipKey, checkNotNull(item.conversationId))
        LibraryKind.VIDEO -> buildString {
            val summary = summary(item.clipKey)
            if (summary.isNotBlank()) appendLine(summary)
            for (cue in subtitleLines(tracks[item.clipKey])) {
                append('[').append(formatTimestampSeconds(cue.from)).append("] ").appendLine(cue.content)
            }
        }.trim()
    }

    suspend fun read(item: LibraryItem): String = withContext(Dispatchers.IO) {
        content(item, if (item.kind == LibraryKind.VIDEO) latestTracks() else emptyMap()).ifBlank {
            if (item.kind == LibraryKind.VIDEO) "暂无本地字幕或概览，请打开视频后重试。"
            else "资料已删除或没有可用正文，请重新选择。"
        }
    }

    suspend fun quote(items: List<LibraryItem>): String = withContext(Dispatchers.IO) {
        val selected = items.distinctBy { it.id }
        require(selected.isNotEmpty()) { "请选择要引用的资料。" }
        val tracks = if (selected.any { it.kind == LibraryKind.VIDEO }) latestTracks() else emptyMap()
        val limit = TEXT_ATTACHMENT_MAX_BYTES / selected.size - 2
        selected.joinToString("\n\n") { item ->
            ensureActive()
            val text = content(item, tracks)
            require(text.isNotBlank()) { "「" + item.title + "」没有可引用的本地正文，请重新选择。" }
            val heading = "《" + item.title + "》\n"
            val remaining = limit - heading.encodeToByteArray().size
            require(remaining > 0) { "所选资料过多，请减少选择。" }
            heading + excerpt(text, remaining)
        }
    }

    private fun excerpt(text: String, limit: Int): String {
        val bytes = text.encodeToByteArray()
        if (bytes.size <= limit) return text
        val suffix = "\n（内容已截取）"
        var end = limit - suffix.encodeToByteArray().size
        while (end > 0 && bytes[end].toInt() and 0xc0 == 0x80) end--
        require(end > 0) { "所选资料过多，请减少选择。" }
        return bytes.decodeToString(endIndex = end) + suffix
    }
}
