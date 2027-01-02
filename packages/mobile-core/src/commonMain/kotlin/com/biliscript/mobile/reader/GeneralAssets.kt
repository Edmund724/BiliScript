package com.biliscript.mobile.reader

import kotlinx.serialization.json.*
import kotlin.uuid.Uuid

// 普通会话的资产键用于备份和保留策略，消息与摘要只在消息表、目录表各存一份。
internal class GeneralAssets(private val db: ChatSql, private val rows: ChatRows) : GeneralStreamStorage, LegacyGeneralStore {
    private fun body(key: String) =
        db.query("SELECT body FROM general_chat_assets WHERE id=?", key).singleOrNull()?.single()

    private fun put(key: String, text: String) =
        db.exec("INSERT OR REPLACE INTO general_chat_assets(id,body) VALUES(?,?)", key, text)

    private fun main(segment: String) = TopicKey(GENERAL_MAIN_KEY, segment)

    fun migrate(fresh: Boolean) {
        if (fresh) {
            val current = body(GENERAL_MAIN_KEY)?.let { Json.parseToJsonElement(it).jsonObject }
            if (current != null && "messages" in current) store(GENERAL_MAIN_KEY, current, false, null, null)
        }
        val keys = db.query(LEGACY_GENERAL_KEYS).map { it.single() }
        val updated = mutableMapOf<String, Long>()
        if (fresh) {
            for ((key) in db.query("SELECT id FROM general_chat_assets WHERE id GLOB ? AND id<>?",
                "$GENERAL_PREFIX*", GENERAL_MAIN_KEY)) {
                val data = checkNotNull(body(key))
                val row = runCatching { Json.parseToJsonElement(data).jsonObject }.getOrNull() ?: continue
                val messages = row["messages"] as? JsonArray ?: continue
                if (messages.any { it !is JsonObject || it.field("role").isEmpty() }) continue
                updated[key] = row.field("updatedAt").toLongOrNull() ?: 0L
            }
        }
        for ((key) in db.query("SELECT id FROM general_chat_assets WHERE id GLOB 'chat:*' ORDER BY id")) {
            val data = checkNotNull(body(key))
            val parts = runCatching { decodeTurnArchive(key, data) }.getOrNull() ?: continue
            val stream = key == "chat:$GENERAL_MAIN_STREAM_ID"
            val imported = mutableListOf<String>()
            for ((id, row) in parts) {
                val target = if (id == GENERAL_MAIN_STREAM_ID || body(GENERAL_PREFIX + id) != null)
                    GENERAL_PREFIX + Uuid.random() else GENERAL_PREFIX + id
                writeAsset(target, row)
                if (stream) imported.add(target) else updated[target] = row.field("updatedAt").toLong()
            }
            mergeLegacyGeneral(imported, this)
            db.exec("DELETE FROM general_chat_assets WHERE id=?", key)
        }
        mergeLegacyGeneral(keys + updated.keys.sortedBy { updated[it] }, this)
    }

    // 鸿蒙的旧普通会话按回合归档。旧主流的摘要随各段首轮保存。
    private fun decodeTurnArchive(key: String, data: String): List<Pair<String, JsonObject>> {
        val archive = Json.parseToJsonElement(data).jsonObject
        val id = key.removePrefix("chat:")
        require(id.isNotBlank())
        val turns = archive.getValue("turns").jsonArray
        val groups = turns.groupBy {
            if (id == GENERAL_MAIN_STREAM_ID) it.jsonObject.field("segmentId").ifBlank { "legacy" } else id
        }
        val updated = archive.field("updated").toLongOrNull() ?: 0L
        return groups.map { (segment, group) ->
            val first = group.first().jsonObject
            segment to buildJsonObject {
                put("kind", "chat")
                put("contextKey", "general")
                put("createdAt", first.field("createdAt").toLongOrNull() ?: updated)
                put("updatedAt", group.last().jsonObject.field("createdAt").toLongOrNull() ?: updated)
                put("messages", ChatMessages.encode(JsonArray(group)))
                first["summaryAnchor"]?.let { put("summaryAnchor", it) }
            }
        }
    }

    override fun readAsset(key: String): JsonObject? {
        val raw = body(key) ?: return null
        val header = Json.parseToJsonElement(raw).jsonObject
        if (key == GENERAL_MAIN_KEY || !key.startsWith(GENERAL_PREFIX) || "messages" in header) return header
        val segment = db.query("SELECT segmentId FROM general_topics WHERE assetKey=?", key).single().single()
        return buildJsonObject {
            header.forEach { (name, item) -> put(name, item) }
            put("messages", rows.messages(key, segment))
            rows.anchor(TopicKey(key, segment))?.let { put("summaryAnchor", it) }
        }
    }

    override fun writeAsset(key: String, row: JsonObject) = put(key, row.toString())

    override fun appendSegment(row: JsonObject, summaries: JsonObject?) =
        store(GENERAL_MAIN_KEY, row, true, null, summaries)

    override fun removeLegacy(key: String) = remove(listOf(key, "quiz:$key"))

    override fun hasSegment(id: String) = db.query(
        "SELECT 1 FROM general_topics WHERE assetKey=? AND segmentId=?", GENERAL_MAIN_KEY, id
    ).isNotEmpty()

    override fun hasMessage(id: String) = db.query("SELECT 1 FROM general_stream WHERE id=?", id).isNotEmpty()

    fun keys(): String {
        val assets = db.query("SELECT id FROM general_chat_assets ORDER BY id").map { it.single() }
        val summaries = db.query("SELECT segmentId FROM general_topics WHERE assetKey=? AND summaryAnchor<>''",
            GENERAL_MAIN_KEY).map { GENERAL_SUMMARY + it.single() }
        return Json.encodeToString(assets + summaries)
    }

    fun read(key: String): String? {
        if (key.startsWith(GENERAL_SUMMARY)) return rows.anchor(main(key.removePrefix(GENERAL_SUMMARY)))?.toString()
        if (key != GENERAL_MAIN_KEY) return body(key)
        return db.transaction {
            val header = readAsset(key) ?: return@transaction null
            JsonObject(header + ("messages" to rows.messages(key, null))).toString()
        }
    }

    override fun readHeader(key: String): JsonObject? {
        val raw = body(key) ?: return null
        val header = Json.parseToJsonElement(raw).jsonObject
        if (key != GENERAL_MAIN_KEY) return header
        val count = db.query("SELECT COALESCE(SUM(messageCount),0) FROM general_topics WHERE assetKey=?", key)
            .single().single().toInt()
        return JsonObject(header + ("messageCount" to JsonPrimitive(count)))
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
        require(key == GENERAL_MAIN_KEY)
        val messages = row.getValue("messages").jsonArray
        val updated = row.field("updatedAt").toLongOrNull() ?: 0L
        val anchor = row["summaryAnchor"] as? JsonObject
        val header = row - "messages" - "summaryAnchor"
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

    fun updateHeader(segment: String, updated: Long) {
        val key = GENERAL_MAIN_KEY
        val previous = body(key)?.let { Json.parseToJsonElement(it).jsonObject }
        val header = buildJsonObject {
            for ((name, item) in previous.orEmpty()) put(name, item)
            put("id", GENERAL_MAIN_STREAM_ID)
            put("kind", "chat")
            put("contextKey", "general")
            put("isVideoContext", false)
            if (previous == null) put("createdAt", updated)
            put("updatedAt", updated)
            put("lastSegmentId", segment)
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
                key == GENERAL_MAIN_KEY -> {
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
