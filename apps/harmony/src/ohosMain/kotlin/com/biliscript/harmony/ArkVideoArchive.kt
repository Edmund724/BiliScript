package com.biliscript.harmony

import com.biliscript.mobile.reader.CacheMetadata
import com.biliscript.mobile.reader.ChatStore
import com.biliscript.mobile.reader.DerivedCacheArchive
import com.biliscript.mobile.reader.HISTORY_PAGE
import com.biliscript.mobile.reader.LibraryItem
import com.biliscript.mobile.reader.StoredChats
import com.biliscript.mobile.reader.VideoArchive
import kotlin.time.Clock
import kotlin.uuid.Uuid
import kotlinx.serialization.json.*

internal data class HarmonyVideoChatRow(
    val id: HarmonyThreadId,
    val title: String,
    val author: String,
    val url: String,
    val preview: String,
    val updatedAtMs: Long
)

// 每个阅读或转写会话独占一个实例，旧任务保留原实例。
internal class ArkVideoArchive(private val db: ArkDatabase) : VideoArchive, DerivedCacheArchive, StoredChats {
    override val conversationStore = ChatStore(db)
    private val generations = mutableMapOf<String, String?>()
    override var videos: List<LibraryItem> = emptyList()
        private set
    override var error: String? = null
        private set

    init {
        db.transaction {
            db.execute("""CREATE TABLE IF NOT EXISTS videos (
                clip TEXT PRIMARY KEY, generation TEXT NOT NULL, title TEXT NOT NULL, author TEXT NOT NULL,
                url TEXT NOT NULL, cover TEXT NOT NULL, recent TEXT NOT NULL, favorite TEXT NOT NULL, visited REAL NOT NULL)""")
            db.execute("""CREATE TABLE IF NOT EXISTS positions (
                clip TEXT, track TEXT, seconds TEXT NOT NULL, PRIMARY KEY(clip, track) ON CONFLICT REPLACE)""")
            db.execute("""CREATE TABLE IF NOT EXISTS notes (
                clip TEXT, track TEXT, body TEXT NOT NULL, preview TEXT NOT NULL, updated REAL NOT NULL,
                PRIMARY KEY(clip, track) ON CONFLICT REPLACE)""")
            db.execute("""CREATE TABLE IF NOT EXISTS overviews (
                clip TEXT, track TEXT, revision TEXT NOT NULL, body TEXT NOT NULL,
                PRIMARY KEY(clip, track) ON CONFLICT REPLACE)""")
            db.execute("""CREATE TABLE IF NOT EXISTS translations (
                clip TEXT, track TEXT, target TEXT, body TEXT NOT NULL,
                PRIMARY KEY(clip, track, target) ON CONFLICT REPLACE)""")
            db.execute("""CREATE TABLE IF NOT EXISTS transcriptions (
                clip TEXT PRIMARY KEY ON CONFLICT REPLACE, body TEXT NOT NULL)""")
            db.execute("""CREATE TABLE IF NOT EXISTS chunks (
                id TEXT PRIMARY KEY ON CONFLICT REPLACE, clip TEXT NOT NULL, body TEXT NOT NULL, updated REAL NOT NULL)""")
            db.execute("""CREATE TABLE IF NOT EXISTS general_chat_assets (
                id TEXT PRIMARY KEY ON CONFLICT REPLACE, body TEXT NOT NULL)""")
            db.execute("""CREATE TABLE IF NOT EXISTS derived_cache (
                id TEXT PRIMARY KEY ON CONFLICT REPLACE, clip TEXT NOT NULL, metadata TEXT NOT NULL, body TEXT NOT NULL)""")
            check(conversationStore.initialize())
            db.execute("DELETE FROM chunks WHERE updated < strftime('%s','now','-7 days') + 0")
        }
        refresh()
    }

    private fun now() = Clock.System.now().toEpochMilliseconds() / 1000.0

    private fun write(action: () -> Unit): Boolean = try {
        db.transaction(action)
        error = null
        true
    } catch (_: Exception) {
        error = "书架写入失败，请检查设备存储后重试。"
        false
    }

    private fun writeVideo(clip: String, action: () -> Unit): Boolean {
        val generation = generations[clip] ?: return false
        var current = false
        return write {
            current = generation == db.value("videos", "generation", "clip" to clip)
            if (current) action()
        } && current
    }

    fun writeChat(id: HarmonyThreadId, operation: ChatStore.() -> Boolean): Boolean {
        val clip = id.clip ?: return conversationStore.operation()
        return writeVideo(clip) { check(conversationStore.operation()) }
    }

    private fun register(clip: String, title: String, author: String, url: String, cover: String, recent: Boolean): Boolean {
        val id = "clip" to clip
        val metadata = arrayOf("title" to title, "author" to author, "url" to url, "cover" to cover)
        lateinit var generation: String
        val saved = write {
            val existing = db.value("videos", "generation", id)
            generation = existing ?: Uuid.random().toString()
            if (existing == null) {
                db.insert("videos", id, "generation" to generation, *metadata, "favorite" to "0",
                    "recent" to if (recent) "1" else "0", "visited" to if (recent) now().toString() else "0")
            } else if (recent) {
                db.update("videos", id, *metadata, "recent" to "1", "visited" to now().toString())
            }
        }
        if (saved) generations[clip] = generation
        return saved
    }

    override fun visit(clip: String, title: String, author: String, url: String, coverUrl: String): String? {
        if (!register(clip, title, author, url, coverUrl, true)) return null
        val rows = db.rows("positions", listOf("track", "seconds"), "clip" to clip, newest = true)
        return buildJsonArray {
            rows.forEach { (track, seconds) -> addJsonObject { put("track", track); put("seconds", seconds.toDouble()) } }
        }.toString()
    }

    override fun prepareChatTranscription(clip: String, title: String, author: String, url: String, coverUrl: String) =
        register(clip, title, author, url, coverUrl, false)

    override fun select(clip: String, track: String, seconds: Double) {
        require(seconds.isFinite() && seconds >= 0)
        writeVideo(clip) {
            db.insert("positions", "clip" to clip, "track" to track, "seconds" to seconds.toString())
        }
    }

    override fun read(clip: String, track: String) = conversationStore.readVideo(clip, track)

    fun noteMetadata(clip: String, track: String): JsonObject =
        db.value("notes", "body", "clip" to clip, "track" to track)?.let { Json.parseToJsonElement(it).jsonObject }
            ?: buildJsonObject {}

    fun videoChatRows() = db.transaction {
        buildList {
            do {
                val page = checkNotNull(db.queryChat("""
                    SELECT n.clip, n.track, v.title, v.author, v.url, n.preview, n.updated
                    FROM notes n JOIN videos v ON v.clip=n.clip WHERE n.preview<>''
                    ORDER BY n.updated DESC,n.clip,n.track LIMIT $HISTORY_PAGE OFFSET ?
                """, listOf(size.toString())))
                for (row in page) add(HarmonyVideoChatRow(
                    HarmonyThreadId(row[0], row[1]), row[2], row[3], row[4], row[5], (row[6].toDouble() * 1000).toLong()
                ))
            } while (page.size == HISTORY_PAGE)
        }
    }

    fun removeVideoChat(id: HarmonyThreadId, pending: Boolean = false): Boolean = write {
        val topic = checkNotNull(id.topic)
        val clip = topic.clip
        if (clip in generations) check(generations[clip] == db.value("videos", "generation", "clip" to clip))
        if (pending && db.value("notes", "preview", "clip" to clip, "track" to topic.storageTrack).isNullOrEmpty()) {
            return@write
        }
        check(conversationStore.deleteVideoConversation(clip, topic.storageTrack))
    }

    override fun save(clip: String, track: String, data: String, preview: String, conversationChanged: Boolean) =
        writeVideo(clip) {
            check(conversationStore.saveVideo(clip, track, data, preview, conversationChanged, now()))
        }

    override fun readOverview(clip: String, track: String, revision: String) =
        db.value("overviews", "body", "clip" to clip, "track" to track, "revision" to revision)

    override fun cacheOverview(clip: String, track: String, revision: String, data: String) = writeVideo(clip) {
        db.insert("overviews", "clip" to clip, "track" to track, "revision" to revision, "body" to data)
    }

    override fun readTranslation(clip: String, track: String, target: String) =
        db.value("translations", "body", "clip" to clip, "track" to track, "target" to target)

    override fun saveTranslation(clip: String, track: String, target: String, data: String) = writeVideo(clip) {
        db.insert("translations", "clip" to clip, "track" to track, "target" to target, "body" to data)
    }

    override fun readTranscription(clip: String) = db.value("transcriptions", "body", "clip" to clip)

    override fun cacheTranscription(clip: String, data: String) {
        writeVideo(clip) {
            db.insert("transcriptions", "clip" to clip, "body" to data)
            db.delete("chunks", "clip" to clip)
        }
    }

    override fun readChunks(clip: String) = db.rows("chunks", listOf("body"), "clip" to clip).map { it.single() }

    override fun saveChunk(clip: String, key: String, data: String) {
        writeVideo(clip) {
            db.insert("chunks", "clip" to clip, "id" to key, "body" to data, "updated" to now().toString())
        }
    }

    override fun removeChunk(key: String) {
        val clip = db.value("chunks", "clip", "id" to key) ?: return
        writeVideo(clip) { db.delete("chunks", "id" to key) }
    }

    override fun readDerived(key: String) = db.value("derived_cache", "body", "id" to key)

    override fun derivedMetadata() = db.rows("derived_cache", listOf("metadata"))
        .joinToString(",", "[", "]") { it.single() }

    // 预算淘汰可以涉及其他分 P；当前会话访问过的分 P 还要检查删除后的代次。
    private fun canUpdateDerived(key: String): Boolean {
        val clip = db.value("derived_cache", "clip", "id" to key) ?: return true
        return clip !in generations || db.value("videos", "generation", "clip" to clip) == generations[clip]
    }

    override fun updateDerived(rows: String, removed: String): Boolean {
        var accepted = false
        return write {
            val records = Json.parseToJsonElement(rows).jsonArray.map {
                val row = it.jsonObject
                val entry = Json.decodeFromJsonElement<CacheMetadata>(JsonObject(row - "json"))
                entry to row.getValue("json").jsonPrimitive.content
            }
            val deleted = Json.decodeFromString<List<String>>(removed)
            for (clip in records.map { it.first.clipKey }.distinct()) {
                val generation = generations[clip] ?: return@write
                if (generation != db.value("videos", "generation", "clip" to clip)) return@write
            }
            if (!deleted.all(::canUpdateDerived)) return@write
            for ((entry, body) in records) {
                db.insert("derived_cache", "id" to entry.key, "clip" to entry.clipKey,
                    "metadata" to Json.encodeToString(entry), "body" to body)
            }
            deleted.forEach { db.delete("derived_cache", "id" to it) }
            accepted = true
        } && accepted
    }

    override fun touchDerived(key: String, nowMs: Long) {
        write {
            val id = "id" to key
            val metadata = db.value("derived_cache", "metadata", id) ?: return@write
            val entry = Json.decodeFromString<CacheMetadata>(metadata)
            if (nowMs <= entry.lastUsedAtMs || !canUpdateDerived(key)) return@write
            db.update("derived_cache", id, "metadata" to Json.encodeToString(entry.copy(lastUsedAtMs = nowMs)))
        }
    }

    override fun chatAssetKeys() = checkNotNull(conversationStore.chatAssetKeys())

    override fun readChatAsset(key: String) = conversationStore.readChatAsset(key)

    override fun writeChatAssets(rows: String) = write { check(conversationStore.writeChatAssets(rows)) }

    override fun removeChatAssets(keys: String) = write { check(conversationStore.removeChatAssets(keys)) }

    override fun refresh() {
        videos = db.query("""SELECT v.clip, v.title, v.author, v.url, v.recent, v.favorite, COALESCE(n.preview,''),
            COALESCE(n.track,''), CAST(COALESCE(n.updated,0) AS TEXT),
            CAST(EXISTS (SELECT 1 FROM overviews o WHERE o.clip=v.clip) AS TEXT), v.cover
            FROM videos v LEFT JOIN notes n ON n.rowid=(
                SELECT rowid FROM notes WHERE clip=v.clip AND preview<>'' ORDER BY updated DESC LIMIT 1)
            ORDER BY v.visited DESC""").map { row ->
            LibraryItem(row[0], row[1], row[2], row[3], row[4] == "1", row[5] == "1", row[6],
                row[7].ifEmpty { null }, row[8].toDouble(), row[9] == "1", row[10])
        }
    }

    override fun toggleFavorite(clip: String) {
        val id = "clip" to clip
        val changed = write {
            val favorite = db.value("videos", "favorite", id) ?: return@write
            db.update("videos", id, "favorite" to if (favorite == "1") "0" else "1")
        }
        if (changed) refresh()
    }

    override fun hideRecent(clip: String) {
        if (write { db.update("videos", "clip" to clip, "recent" to "0") }) refresh()
    }

    override fun deleteVideo(clip: String) {
        val deleted = write {
            check(conversationStore.clearClip(clip))
            listOf("positions", "notes", "overviews", "translations", "transcriptions", "chunks", "derived_cache", "videos")
                .forEach { db.delete(it, "clip" to clip) }
        }
        if (deleted) {
            if (clip in generations) generations[clip] = null
            refresh()
        }
    }
}
