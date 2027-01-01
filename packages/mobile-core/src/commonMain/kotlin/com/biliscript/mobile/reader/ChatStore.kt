package com.biliscript.mobile.reader

import kotlinx.serialization.json.*
import kotlin.uuid.Uuid

interface StoredChats {
    val conversationStore: ChatStore
}

// 共享消息和目录的存储规则，连接、参数绑定和事务由各宿主管理。
class ChatStore(private val sql: ChatSql) : GeneralChatArchive {
    private val rows = ChatRows(sql)
    private val general = GeneralAssets(sql, rows)
    internal val stream: GeneralStreamStorage get() = general
    internal val recall: RecallIndex = SqlRecallIndex(sql)

    fun initialize(): Boolean = write {
        // 建表与迁移共用一个事务。只有所有记录都已处理，新的目录表才会对其他连接可见。
        val fresh = sql.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='general_topics'").isEmpty()
        ChatSchema.statements.forEach { sql.exec(it) }
        if (fresh) {
            general.migrate()
            migrateNotes()
        }
    }

    private fun write(block: () -> Unit): Boolean = runCatching { sql.transaction(block) }.isSuccess

    private fun migrateNotes() {
        var after = 0L
        while (true) {
            val batch = sql.query("""SELECT rowid,clip,track,body,preview,updated FROM notes
                WHERE rowid>? ORDER BY rowid LIMIT 16""", after.toString())
            for (record in batch) {
                after = record[0].toLong()
                // 损坏的旧笔记留在原处，不能把解析失败当作空记录写回。
                val data = runCatching { Json.parseToJsonElement(record[3]).jsonObject }.getOrNull() ?: continue
                val turns = data["turns"] as? JsonArray ?: continue
                val messages = runCatching { ChatMessages.encode(turns) }.getOrNull() ?: continue
                val topic = VideoTopic.fromStorage(record[1], record[2])
                saveNotes(topic, data, messages, record[4], record[5].toDouble(), existing = true)
            }
            if (batch.size < 16) break
        }
    }

    private fun notes(topic: VideoTopic) = sql.query("SELECT body FROM notes WHERE clip=? AND track=?",
        topic.clip, topic.storageTrack).singleOrNull()?.single()

    private fun saveNotes(
        topic: VideoTopic, data: JsonObject, messages: JsonArray, preview: String, updated: Double, existing: Boolean, start: Int = 0
    ) {
        val contextKeys = setOf("transcriptMode", "danmakuDigest")
        val context = JsonObject(data.filterKeys { it in contextKeys })
        val note = buildJsonObject {
            put("marks", JsonArray(emptyList()))
            for ((key, value) in data) if (key != "turns" && key != "summaryAnchor" && key !in contextKeys) put(key, value)
        }
        if (existing) {
            sql.exec("UPDATE notes SET body=?,preview=?,updated=? WHERE clip=? AND track=?",
                note.toString(), preview, updated.toString(), topic.clip, topic.storageTrack)
        } else {
            sql.exec("INSERT INTO notes(clip,track,body,preview,updated) VALUES(?,?,?,?,?)",
                topic.clip, topic.storageTrack, note.toString(), preview, updated.toString())
        }
        rows.write(TopicKey(topic), messages, (updated * 1000).toLong(),
            data["summaryAnchor"] as? JsonObject, start, preview, context)
    }

    fun readVideo(clip: String, track: String): String? = runCatching {
        sql.transaction {
            val topic = VideoTopic.fromStorage(clip, track)
            val raw = notes(topic) ?: return@transaction null
            val note = runCatching { Json.parseToJsonElement(raw).jsonObject }.getOrNull() ?: return@transaction raw
            if ("turns" in note) return@transaction raw
            val key = TopicKey(topic)
            val extra = sql.query("SELECT metadata,summaryAnchor FROM general_topics WHERE assetKey=? AND segmentId=?",
                key.asset, key.segment).singleOrNull()
            buildJsonObject {
                for ((name, value) in note) put(name, value)
                put("turns", ChatMessages.decode(rows.messages(key.asset, key.segment)))
                if (extra != null) {
                    val metadata = Json.parseToJsonElement(extra[0]).jsonObject
                    for ((name, value) in (metadata["context"] as? JsonObject).orEmpty()) put(name, value)
                    if (extra[1].isNotEmpty()) put("summaryAnchor", Json.parseToJsonElement(extra[1]))
                }
            }.toString()
        }
    }.getOrElse { "" }

    fun saveVideo(
        clip: String, track: String, data: String, preview: String, conversationChanged: Boolean, updated: Double
    ): Boolean = write {
        val topic = VideoTopic.fromStorage(clip, track)
        val input = Json.parseToJsonElement(data).jsonObject
        val current = notes(topic)?.let { Json.parseToJsonElement(it).jsonObject }
        if (!conversationChanged) {
            val marks = input.getValue("marks").jsonArray
            val note = JsonObject(current.orEmpty() + ("marks" to marks))
            if (current == null) sql.exec("INSERT INTO notes(clip,track,body,preview,updated) VALUES(?,?,?,'',?)",
                clip, track, note.toString(), updated.toString())
            else sql.exec("UPDATE notes SET body=? WHERE clip=? AND track=?", note.toString(), clip, track)
        } else {
            check(current?.get("conversationEpoch") == input["conversationEpoch"])
            val merged = JsonObject(current.orEmpty() + input)
            saveNotes(topic, merged, ChatMessages.encode(input.getValue("turns").jsonArray), preview, updated, current != null)
        }
    }

    fun deleteVideoConversation(clip: String, track: String): Boolean = write {
        val topic = VideoTopic.fromStorage(clip, track)
        val note = Json.parseToJsonElement(checkNotNull(notes(topic))).jsonObject
        check(sql.query("SELECT 1 FROM general_topics WHERE assetKey=?", topic.assetKey).isNotEmpty())
        val empty = JsonObject(note + ("conversationEpoch" to JsonPrimitive(Uuid.random().toString())))
        sql.exec("UPDATE notes SET body=?,preview='' WHERE clip=? AND track=?", empty.toString(), clip, track)
        rows.remove(topic.assetKey)
    }

    // 与书架删除处在同一宿主事务，失败时由调用方回滚视频、字幕及对话。
    fun clearClip(clip: String): Boolean = runCatching { rows.clearClip(clip) }.isSuccess

    fun listVideoConversations(): List<VideoConversation>? = runCatching {
        sql.transaction {
            collectPages { offset ->
                sql.query("""SELECT clip,track,topic,preview,updated,messageCount FROM general_topics WHERE track<>''
                    ORDER BY updated DESC,assetKey,segmentId LIMIT $HISTORY_PAGE OFFSET ?""", offset.toString()).map { row ->
                    val topic = VideoTopic(row[0], row[1], row[2].ifEmpty { null })
                    VideoConversation(topic.clip, topic.storageTrack, row[3], row[4].toDouble() / 1000, row[5].toInt())
                }
            }
        }
    }.getOrNull()

    private fun <T> collectPages(page: (Int) -> List<T>): List<T> = buildList {
        do {
            val batch = page(size)
            addAll(batch)
        } while (batch.size == HISTORY_PAGE)
    }

    internal fun generalTopics(offset: Int, limit: Int) = rows.topics(offset, limit)
    internal fun generalTopics() = sql.transaction { collectPages { rows.topics(it, HISTORY_PAGE) } }
    internal fun readPage(key: String, segmentId: String, beforePosition: Int?, limit: Int) =
        rows.page(key, segmentId, beforePosition, limit)
    internal fun readSegment(segmentId: String?) = general.readSegment(segmentId)
    internal fun deleteSegment(segmentId: String) = write { general.deleteSegment(segmentId) }
    internal fun hasPendingIndex() = sql.query("SELECT 1 FROM general_pending LIMIT 1").isNotEmpty()

    internal fun loadTurns(id: String, segment: String?): JsonArray = sql.transaction {
        val key = TopicKey.of(id, segment)
        ChatMessages.decode(rows.messages(key.asset, key.segment), rows.anchor(key))
    }

    internal fun saveTurnSuffix(
        id: String, segment: String?, firstPosition: Int, changed: JsonArray, updated: Long,
        anchor: JsonObject?, videoData: JsonObject? = null
    ) = write {
        val key = TopicKey.of(id, segment)
        val messages = ChatMessages.encode(changed)
        require(messages.isNotEmpty())
        val last = changed.last().jsonObject
        val topic = key.video
        if (topic == null) {
            rows.write(key, messages, updated, anchor, firstPosition)
            general.updateHeader(id, segment, updated)
        } else {
            val current = notes(topic)?.let { Json.parseToJsonElement(it).jsonObject }
            if (videoData != null) check(current?.get("conversationEpoch") == videoData["conversationEpoch"])
            val data = buildJsonObject {
                for ((name, value) in current.orEmpty()) put(name, value)
                for ((name, value) in videoData.orEmpty()) if (name != "marks" || current == null) put(name, value)
                if (anchor != null) put("summaryAnchor", anchor)
            }
            val preview = last.field("answer").ifBlank { last.field("question") }.take(120)
            saveNotes(topic, data, messages, preview, updated / 1000.0, current != null, firstPosition)
        }
    }

    internal fun saveAnchor(id: String, segment: String?, anchor: JsonObject?) =
        write { rows.setAnchor(TopicKey.of(id, segment), anchor) }

    internal fun searchMessages(id: String, segment: String?) = sql.transaction {
        val key = TopicKey.of(id, segment)
        buildJsonArray {
            var before: Int? = null
            val pages = mutableListOf<JsonArray>()
            do {
                val page = rows.page(key.asset, key.segment, before, HISTORY_PAGE)
                pages.add(buildJsonArray {
                    for (message in page) {
                        val item = message.jsonObject
                        val role = item.field("role")
                        if (role != "user" && role != "assistant" || "tool_calls" in item) continue
                        add(JsonObject(item.filterKeys { it == "role" || it == "content" || it == "userInput" }))
                    }
                })
                before = (before ?: sql.query(
                    "SELECT messageCount FROM general_topics WHERE assetKey=? AND segmentId=?", key.asset, key.segment
                ).singleOrNull()?.single()?.toInt() ?: 0) - page.size
            } while (page.size == HISTORY_PAGE && before > 0)
            for (page in pages.asReversed()) for (message in page) add(message)
        }
    }

    override fun chatAssetKeys(): String? = runCatching { general.keys() }.getOrNull()
    override fun readChatAsset(key: String): String? = runCatching { general.read(key) }.getOrElse { "" }
    override fun writeChatAssets(rows: String): Boolean = write { general.putAll(Json.parseToJsonElement(rows).jsonArray) }
    override fun removeChatAssets(keys: String): Boolean = write { general.remove(Json.decodeFromString<List<String>>(keys)) }
}
