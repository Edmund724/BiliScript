package com.biliscript.android

import android.database.sqlite.SQLiteDatabase
import com.biliscript.mobile.reader.GENERAL_MAIN_KEY
import com.biliscript.mobile.reader.GENERAL_SUMMARY
import kotlinx.serialization.json.*

internal data class ChatTopic(
    val segmentId: String,
    var label: String = "",
    var preview: String = "",
    var created: Long = 0,
    var updated: Long = 0,
    var count: Int = 0
) {
    fun include(message: JsonObject) {
        val time = (message["createdAt"] as? JsonPrimitive)?.longOrNull ?: 0L
        if (created == 0L) created = time
        updated = maxOf(updated, time)
        val role = message.text("role")
        if (role != "user" && role != "assistant") return
        val text = if (role == "user") message.text("userInput").ifBlank {
            message.text("content").substringAfter("</quoted_message>").trim()
        } else message.text("content")
        if (role == "user" && label.isEmpty()) label = text.take(80)
        if (text.isNotBlank()) preview = text.take(120)
    }

    fun save(db: SQLiteDatabase, key: String, header: JsonObject) {
        val main = key == GENERAL_MAIN_KEY
        val clip = header.text("contextKey")
        val id = header.text("id")
        val timestamp = (header["updatedAt"] as? JsonPrimitive)?.longOrNull ?: 0
        val metadata = buildJsonObject {
            put("label", label)
            put("created", created.takeIf { it > 0 } ?: (header["createdAt"] as? JsonPrimitive)?.longOrNull ?: timestamp)
        }
        val anchor = if (main) null else (header["summaryAnchor"] as? JsonObject)?.toString().orEmpty()
        db.execSQL(
            """INSERT OR REPLACE INTO general_topics
                (assetKey,segmentId,clip,track,topic,updated,preview,messageCount,metadata,summaryAnchor)
                VALUES (?,?,?,?,?,?,?,?,?,coalesce(?,(SELECT summaryAnchor FROM general_topics WHERE assetKey=?1 AND segmentId=?2),''))""",
            arrayOf<Any?>(key, segmentId, clip, if (clip == "general") "" else id,
                if (clip == "general") segmentId else id, updated.takeIf { main && it > 0L } ?: timestamp,
                preview, count, metadata.toString(), anchor)
        )
    }
}

internal fun SQLiteDatabase.topics(key: String, segment: String? = null): List<ChatTopic> {
    val filter = if (segment == null) "" else " AND segmentId=?"
    val args = if (segment == null) arrayOf(key) else arrayOf(key, segment)
    val sql = """SELECT segmentId,metadata,preview,updated,messageCount FROM general_topics
        WHERE assetKey=?$filter ORDER BY updated DESC,segmentId"""
    return rawQuery(sql, args).use { cursor ->
        buildList {
            while (cursor.moveToNext()) {
                val meta = Json.parseToJsonElement(cursor.getString(1)).jsonObject
                add(ChatTopic(cursor.getString(0), meta.text("label"), cursor.getString(2),
                    meta["created"]?.jsonPrimitive?.longOrNull ?: 0L, cursor.getLong(3), cursor.getInt(4)))
            }
        }
    }
}

internal fun SQLiteDatabase.topicAnchor(key: String, segment: String): String? =
    rawQuery("SELECT summaryAnchor FROM general_topics WHERE assetKey=? AND segmentId=?", arrayOf(key, segment))
        .use { if (it.moveToFirst()) it.getString(0).ifEmpty { null } else null }

internal fun SQLiteDatabase.setGeneralAnchor(segment: String, value: String, onlyIfEmpty: Boolean = false) {
    val filter = if (onlyIfEmpty) " AND summaryAnchor=''" else ""
    execSQL("UPDATE general_topics SET summaryAnchor=? WHERE assetKey=? AND segmentId=?$filter",
        arrayOf(value, GENERAL_MAIN_KEY, segment))
}

internal fun SQLiteDatabase.generalAnchorKeys(): List<String> =
    rawQuery("SELECT segmentId FROM general_topics WHERE assetKey=? AND summaryAnchor!=''", arrayOf(GENERAL_MAIN_KEY))
        .use { cursor -> buildList { while (cursor.moveToNext()) add(GENERAL_SUMMARY + cursor.getString(0)) } }
