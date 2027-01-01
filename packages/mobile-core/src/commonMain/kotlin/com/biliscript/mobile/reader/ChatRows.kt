package com.biliscript.mobile.reader

import kotlinx.serialization.json.*

internal const val GENERAL_PREFIX = "${CONVERSATION_PREFIX}general:"
internal const val HISTORY_PAGE = 128

internal data class ChatTopic(
    val id: String, val segment: String?, val preview: String, val updated: Long, val messageCount: Int, val label: String?
)

internal data class TopicKey(val asset: String, val segment: String, val video: VideoTopic? = null) {
    constructor(topic: VideoTopic) : this(topic.assetKey, topic.id, topic)

    companion object {
        fun of(id: String, segment: String?): TopicKey {
            VideoTopic.parse(id)?.let { return TopicKey(it) }
            return TopicKey(GENERAL_PREFIX + id, if (id == GENERAL_MAIN_STREAM_ID) requireNotNull(segment) else "legacy:$id")
        }
    }
}

internal class ChatRows(private val db: ChatSql) {
    private fun changed() = db.exec("UPDATE general_state SET token=token+1")

    fun remove(key: String, segment: String? = null) {
        val filter = if (segment == null) "assetKey=?" else "assetKey=? AND segmentId=?"
        val args = listOfNotNull(key, segment).toTypedArray()
        db.exec("DELETE FROM general_messages WHERE $filter", *args)
        db.exec("DELETE FROM general_topics WHERE $filter", *args)
        changed()
    }

    fun clearClip(clip: String) {
        db.exec("""DELETE FROM general_messages WHERE assetKey IN
            (SELECT assetKey FROM general_topics WHERE clip=? AND track<>'')""", clip)
        db.exec("DELETE FROM general_topics WHERE clip=? AND track<>''", clip)
        changed()
    }

    fun page(key: String, segment: String, before: Int?, limit: Int): JsonArray {
        require(limit > 0)
        val rows = db.query("""SELECT CAST(value AS TEXT) FROM general_messages
            WHERE assetKey=? AND segmentId=? AND position<? ORDER BY position DESC LIMIT ?""",
            key, segment, (before ?: Int.MAX_VALUE).toString(), limit.toString())
        return JsonArray(rows.asReversed().map { Json.parseToJsonElement(it.single()) })
    }

    fun messages(key: String, segment: String?): JsonArray = buildJsonArray {
        var after = -1L
        while (true) {
            val batch = if (segment == null) db.query("""SELECT seq,CAST(value AS TEXT) FROM general_messages
                WHERE assetKey=? AND seq>? ORDER BY seq LIMIT $HISTORY_PAGE""", key, after.toString())
            else db.query("""SELECT position,CAST(value AS TEXT) FROM general_messages
                WHERE assetKey=? AND segmentId=? AND position>? ORDER BY position LIMIT $HISTORY_PAGE""",
                key, segment, after.toString())
            for (row in batch) add(Json.parseToJsonElement(row[1]))
            if (batch.size < HISTORY_PAGE) break
            after = batch.last()[0].toLong()
        }
    }

    fun topics(offset: Int, limit: Int) = db.query("""SELECT assetKey,segmentId,preview,updated,messageCount,metadata
        FROM general_topics WHERE clip='general' AND track='' ORDER BY updated DESC,assetKey,segmentId LIMIT ? OFFSET ?""",
        limit.toString(), offset.toString()).map { row ->
        val id = row[0].removePrefix(GENERAL_PREFIX)
        ChatTopic(id, row[1].takeIf { id == GENERAL_MAIN_STREAM_ID }, row[2], row[3].toLong(), row[4].toInt(),
            Json.parseToJsonElement(row[5]).jsonObject.field("label").ifBlank { null })
    }

    fun anchor(key: TopicKey): JsonObject? = db.query(
        "SELECT summaryAnchor FROM general_topics WHERE assetKey=? AND segmentId=?", key.asset, key.segment
    ).singleOrNull()?.single()?.takeIf { it.isNotEmpty() }?.let { Json.parseToJsonElement(it).jsonObject }

    fun setAnchor(key: TopicKey, value: JsonObject?) {
        db.exec("UPDATE general_topics SET summaryAnchor=? WHERE assetKey=? AND segmentId=?",
            value?.toString().orEmpty(), key.asset, key.segment)
    }

    // 重发仅截断目标段，其他段的序号和摘要保持不变。
    fun appendPosition(key: TopicKey, replaceFromId: String?): Int {
        if (replaceFromId == null) return db.query("""SELECT COALESCE(MAX(position)+1,0) FROM general_messages
            WHERE assetKey=? AND segmentId=?""", key.asset, key.segment).single().single().toInt()
        val position = db.query("SELECT position FROM general_messages WHERE assetKey=? AND segmentId=? AND id=?",
            key.asset, key.segment, replaceFromId).single().single().toInt()
        db.exec("DELETE FROM general_messages WHERE assetKey=? AND segmentId=? AND position>=?",
            key.asset, key.segment, position.toString())
        return position
    }

    fun write(
        key: TopicKey, messages: JsonArray, updated: Long, anchor: JsonObject?, start: Int = 0,
        preview: String? = null, context: JsonObject? = null
    ) {
        if (messages.isEmpty()) return remove(key.asset, key.segment)
        val video = key.video
        val size = start + messages.size
        require(start >= 0)
        if (start > 0) {
            val previous = db.query("SELECT role FROM general_messages WHERE assetKey=? AND segmentId=? AND position=?",
                key.asset, key.segment, (start - 1).toString()).singleOrNull()?.single()
            check(previous == "assistant") {
                "前序回合已变更，请重新打开话题。"
            }
        }
        db.exec("DELETE FROM general_messages WHERE assetKey=? AND segmentId=? AND position>=?",
            key.asset, key.segment, size.toString())
        val prior = if (start == 0) null else db.query(
            "SELECT metadata FROM general_topics WHERE assetKey=? AND segmentId=?", key.asset, key.segment
        ).singleOrNull()?.single()?.let { Json.parseToJsonElement(it).jsonObject }
        var title = prior?.field("pageTitle").orEmpty()
        var origin = prior?.field("pageOrigin").orEmpty()
        var label = prior?.field("label").orEmpty()
        var excerpt = ""
        for ((offset, item) in messages.withIndex()) {
            val raw = item.jsonObject
            val position = start + offset
            val role = raw.getValue("role").jsonPrimitive.content
            val id = if (video != null) "${key.segment}-$position"
                else raw.field("id").ifBlank { "${key.segment}-$position" }
            val page = raw["pageAnchor"] as? JsonObject
            if (page != null) {
                title = page.field("title")
                origin = page.field("origin")
            }
            if (role == "user" || role == "assistant") {
                val text = raw.field("userInput").ifBlank { raw.field("content") }
                if (text.isNotBlank()) excerpt = text.take(120)
                if (label.isEmpty() && role == "user") label = raw.field("segmentLabel").ifBlank { text }.take(80)
            }
            // 未变化的原文不做 REPLACE，保留 seq，也不重复触发检索队列。
            val json = raw.toString()
            db.exec("""INSERT OR REPLACE INTO general_messages
                (assetKey,segmentId,position,id,role,pageTitle,pageOrigin,hasImages,value)
                SELECT ?,?,?,?,?,?,?,?,payload FROM (SELECT CAST(? AS BLOB) AS payload)
                WHERE NOT EXISTS (
                    SELECT 1 FROM general_messages WHERE assetKey=? AND segmentId=? AND position=?
                    AND id=? AND value=payload AND pageTitle=? AND pageOrigin=?
                )""", key.asset, key.segment, position.toString(), id, role, title, origin,
                if ((raw["images"] as? JsonArray).isNullOrEmpty()) "0" else "1", json,
                key.asset, key.segment, position.toString(), id, title, origin)
        }
        val metadata = buildJsonObject {
            put("label", label)
            if (title.isNotEmpty()) put("pageTitle", title)
            if (origin.isNotEmpty()) put("pageOrigin", origin)
            if (context != null) put("context", context)
        }
        db.exec("""INSERT OR REPLACE INTO general_topics
            (assetKey,segmentId,clip,track,topic,updated,preview,messageCount,metadata,summaryAnchor)
            VALUES(?,?,?,?,?,?,?,?,?,?)""", key.asset, key.segment, video?.clip ?: "general", video?.track.orEmpty(),
            if (video == null) key.segment else video.topic.orEmpty(), updated.toString(), preview ?: excerpt,
            size.toString(), metadata.toString(), anchor?.toString().orEmpty())
        changed()
    }
}
