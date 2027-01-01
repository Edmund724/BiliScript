package com.biliscript.mobile.reader

import kotlinx.serialization.json.*

// 普通会话的资产键用于备份和保留策略，消息与摘要只在消息表、目录表各存一份。
internal class GeneralAssets(private val db: ChatSql, private val rows: ChatRows) : GeneralStreamStorage {
    private fun body(key: String) =
        db.query("SELECT body FROM general_chat_assets WHERE id=?", key).singleOrNull()?.single()

    private fun put(key: String, text: String) =
        db.exec("INSERT OR REPLACE INTO general_chat_assets(id,body) VALUES(?,?)", key, text)

    private fun main(segment: String) = TopicKey(GENERAL_MAIN_KEY, segment)

    fun migrate() {
        var after = ""
        do {
            val batch = db.query("""SELECT id FROM general_chat_assets WHERE id>? AND id GLOB ?
                ORDER BY id LIMIT $HISTORY_PAGE""", after, "$GENERAL_PREFIX*")
            for ((key) in batch) {
                after = key
                val data = checkNotNull(body(key))
                val row = runCatching { Json.parseToJsonElement(data).jsonObject }.getOrNull() ?: continue
                val messages = row["messages"] as? JsonArray ?: continue
                if (row.field("kind") == "live-text-tool" || messages.any { it !is JsonObject || it.field("role").isEmpty() }) continue
                store(key, row, false, null, null)
            }
        } while (batch.size == HISTORY_PAGE)
    }

    fun keys(): String {
        val assets = db.query("SELECT id FROM general_chat_assets ORDER BY id").map { it.single() }
        val summaries = db.query("SELECT segmentId FROM general_topics WHERE assetKey=? AND summaryAnchor<>''",
            GENERAL_MAIN_KEY).map { GENERAL_SUMMARY + it.single() }
        return Json.encodeToString(assets + summaries)
    }

    fun read(key: String): String? {
        if (key.startsWith(GENERAL_SUMMARY)) return rows.anchor(main(key.removePrefix(GENERAL_SUMMARY)))?.toString()
        if (!key.startsWith(GENERAL_PREFIX)) return body(key)
        return db.transaction {
            val raw = body(key) ?: return@transaction null
            val info = db.query("""SELECT segmentId,summaryAnchor FROM general_topics WHERE assetKey=?
                ORDER BY updated DESC,segmentId LIMIT 1""", key).singleOrNull() ?: return@transaction raw
            val header = Json.parseToJsonElement(raw).jsonObject
            val stream = key == GENERAL_MAIN_KEY
            buildJsonObject {
                for ((name, item) in header) put(name, item)
                put("messages", rows.messages(key, if (stream) null else info[0]))
                if (!stream && info[1].isNotEmpty()) put("summaryAnchor", Json.parseToJsonElement(info[1]))
            }.toString()
        }
    }

    override fun readHeader(key: String): JsonObject? {
        val raw = body(key) ?: return null
        val header = Json.parseToJsonElement(raw).jsonObject
        if (!key.startsWith(GENERAL_PREFIX)) return header
        val query = if (key == GENERAL_MAIN_KEY)
            "SELECT SUM(messageCount),'' FROM general_topics WHERE assetKey=? GROUP BY assetKey"
        else "SELECT messageCount,summaryAnchor FROM general_topics WHERE assetKey=?"
        val info = db.query(query, key).singleOrNull() ?: return header
        return buildJsonObject {
            for ((name, item) in header) put(name, item)
            put("messageCount", info[0].toInt())
            if (key != GENERAL_MAIN_KEY && info[1].isNotEmpty()) put("summaryAnchor", Json.parseToJsonElement(info[1]))
        }
    }

    override fun readSegment(segmentId: String?): JsonObject? = db.transaction {
        val header = body(GENERAL_MAIN_KEY)?.let { Json.parseToJsonElement(it).jsonObject } ?: return@transaction null
        val segment = segmentId ?: header.field("lastSegmentId")
        val messages = if (segment.isEmpty()) JsonArray(emptyList()) else rows.messages(GENERAL_MAIN_KEY, segment)
        if (segment.isNotEmpty() && messages.isEmpty()) return@transaction null
        JsonObject(header + ("messages" to messages))
    }

    override fun save(key: String, row: JsonObject, append: Boolean, replaceFromId: String?, summaries: JsonObject?) {
        db.transaction { store(key, row, append, replaceFromId, summaries) }
    }

    private fun store(key: String, row: JsonObject, append: Boolean, replaceFromId: String?, summaries: JsonObject?) {
        require(key.startsWith(GENERAL_PREFIX))
        val messages = row.getValue("messages").jsonArray
        val updated = row.field("updatedAt").toLongOrNull() ?: 0L
        val anchor = row["summaryAnchor"] as? JsonObject
        val header = row - "messages" - "summaryAnchor"
        if (key != GENERAL_MAIN_KEY) {
            val topic = TopicKey.of(key.removePrefix(GENERAL_PREFIX), null)
            rows.write(topic, messages, updated, anchor)
            put(key, JsonObject(header).toString())
            return
        }
        var owner = "legacy"
        val groups = messages.groupBy {
            val raw = it.jsonObject
            if (raw.field("segmentId").isNotEmpty()) owner = raw.field("segmentId")
            owner
        }
        if (append) require(groups.size == 1)
        else {
            val removed = db.query("SELECT segmentId FROM general_topics WHERE assetKey=?", key)
            for ((id) in removed) if (id !in groups) rows.remove(key, id)
        }
        val invalid = summaries?.get("invalidated")?.jsonArray.orEmpty().map { it.jsonPrimitive.content }.toSet()
        val migrated = summaries?.get("migrated") as? JsonObject
        for ((segment, group) in groups) {
            val topic = main(segment)
            val start = if (append) rows.appendPosition(topic, replaceFromId) else 0
            val summary = when {
                segment in invalid -> null
                migrated?.field("segmentId") == segment -> migrated["anchor"] as? JsonObject
                anchor != null && groups.size == 1 -> anchor
                else -> rows.anchor(topic)
            }
            val time = group.last().jsonObject.field("createdAt").toLongOrNull() ?: updated
            rows.write(topic, JsonArray(group), time, summary, start)
        }
        put(key, JsonObject(header + ("lastSegmentId" to JsonPrimitive(owner))).toString())
    }

    fun updateHeader(id: String, segment: String?, updated: Long) {
        val key = GENERAL_PREFIX + id
        val previous = body(key)?.let { Json.parseToJsonElement(it).jsonObject }
        val header = buildJsonObject {
            for ((name, item) in previous.orEmpty()) put(name, item)
            put("id", id)
            put("kind", "chat")
            put("contextKey", "general")
            put("isVideoContext", false)
            if (previous == null) put("createdAt", updated)
            put("updatedAt", updated)
            if (segment != null) put("lastSegmentId", segment)
        }
        put(key, header.toString())
    }

    fun deleteSegment(segmentId: String) {
        rows.remove(GENERAL_MAIN_KEY, segmentId)
        val previous = body(GENERAL_MAIN_KEY) ?: return
        val latest = db.query("""SELECT segmentId,updated FROM general_topics WHERE assetKey=?
            ORDER BY updated DESC,segmentId LIMIT 1""", GENERAL_MAIN_KEY).singleOrNull()
        if (latest == null) db.exec("DELETE FROM general_chat_assets WHERE id=?", GENERAL_MAIN_KEY)
        else {
            val header = Json.parseToJsonElement(previous).jsonObject
            put(GENERAL_MAIN_KEY, JsonObject(header + mapOf(
                "lastSegmentId" to JsonPrimitive(latest[0]), "updatedAt" to JsonPrimitive(latest[1].toLong())
            )).toString())
        }
    }

    fun putAll(items: JsonArray) {
        for (item in items) {
            val row = item.jsonObject
            val key = row.getValue("key").jsonPrimitive.content
            val text = row.getValue("json").jsonPrimitive.content
            when {
                key.startsWith(GENERAL_SUMMARY) ->
                    rows.setAnchor(main(key.removePrefix(GENERAL_SUMMARY)), Json.parseToJsonElement(text).jsonObject)
                key.startsWith(GENERAL_PREFIX) -> {
                    val value = Json.parseToJsonElement(text).jsonObject
                    if ("messages" in value && value.field("kind") != "live-text-tool") store(key, value, false, null, null)
                    else put(key, text)
                }
                else -> put(key, text)
            }
        }
    }

    fun remove(keys: List<String>) {
        for (key in keys) {
            if (key.startsWith(GENERAL_SUMMARY)) rows.setAnchor(main(key.removePrefix(GENERAL_SUMMARY)), null)
            else {
                if (key.startsWith(GENERAL_PREFIX)) rows.remove(key)
                db.exec("DELETE FROM general_chat_assets WHERE id=?", key)
            }
        }
    }
}
