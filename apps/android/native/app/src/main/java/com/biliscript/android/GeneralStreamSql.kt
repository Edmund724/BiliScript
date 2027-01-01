package com.biliscript.android

import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteDoneException
import android.os.ParcelFileDescriptor
import com.biliscript.mobile.reader.ChatSchema
import com.biliscript.mobile.reader.CONVERSATION_PREFIX
import com.biliscript.mobile.reader.GENERAL_MAIN_KEY
import com.biliscript.mobile.reader.GENERAL_MAIN_STREAM_ID
import com.biliscript.mobile.reader.GENERAL_PREFIX
import com.biliscript.mobile.reader.GENERAL_SUMMARY
import com.biliscript.mobile.reader.GeneralStreamStorage
import com.biliscript.mobile.reader.HISTORY_PAGE
import java.util.UUID
import kotlinx.serialization.json.*

internal fun SQLiteDatabase.readBlob(table: String, key: String, column: String = "name"): ByteArray? {
    // 单条字幕、消息或迁移前的会话可能超过 CursorWindow 容量。
    compileStatement("SELECT value FROM $table WHERE $column = ?").use { statement ->
        statement.bindString(1, key)
        val descriptor = try {
            statement.simpleQueryForBlobFileDescriptor()
        } catch (_: SQLiteDoneException) {
            return null
        }
        return ParcelFileDescriptor.AutoCloseInputStream(checkNotNull(descriptor)).use { it.readBytes() }
    }
}

internal inline fun <T> SQLiteDatabase.inWrite(block: SQLiteDatabase.() -> T): T {
    beginTransaction()
    try {
        val result = block()
        setTransactionSuccessful()
        return result
    } finally {
        endTransaction()
    }
}

internal fun JsonObject.text(field: String) =
    (get(field) as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim().orEmpty()

private fun SQLiteDatabase.header(key: String): JsonObject? =
    readBlob("user_assets", key)?.let { Json.parseToJsonElement(it.decodeToString()).jsonObject }

internal class GeneralStreamSql(private val database: () -> SQLiteDatabase) : GeneralStreamStorage {
    companion object {
        private const val FIELDS = "id,seq,position,pageTitle,pageOrigin,CASE WHEN length(value)<1048576 THEN value END,assetKey"
        private val recallFields = setOf("role", "content", "userInput", "segmentId", "createdAt", "pageAnchor")
        private const val BATCH = 100

        private fun SQLiteDatabase.rebuild() {
            delete("general_index", null, null)
            delete("general_pending", null, null)
            execSQL("INSERT INTO general_pending SELECT id,seq,position FROM history_messages")
            execSQL("UPDATE general_state SET token = token + 1")
        }

        fun create(db: SQLiteDatabase) = ChatSchema.statements.forEach(db::execSQL)

        fun upgrade(db: SQLiteDatabase, oldVersion: Int) = with(db) {
            if (oldVersion == 3) {
                execSQL("ALTER TABLE general_messages RENAME TO previous_messages")
                execSQL("DROP INDEX general_images")
                ChatSchema.messageStatements.forEach(db::execSQL)
                execSQL("INSERT INTO general_messages SELECT *, '$GENERAL_MAIN_KEY' FROM previous_messages")
                execSQL("DROP TABLE previous_messages")
            }
            create(db)
            if (oldVersion in 2..4) rebuild()

            fun keys(prefix: String) = rawQuery("SELECT name FROM user_assets WHERE name GLOB ?", arrayOf("$prefix*")).use {
                buildList { while (it.moveToNext()) add(it.getString(0)) }
            }
            for (key in keys(CONVERSATION_PREFIX)) {
                val row = checkNotNull(header(key))
                if (row.text("kind") == "live-text-tool") continue
                if ("messages" in row) {
                    write(db, key, row, false, null, null)
                } else if ("messageCount" in row) {
                    restoreTopics(key, row)
                }
            }
            for (key in keys(GENERAL_SUMMARY)) {
                val anchor = checkNotNull(readBlob("user_assets", key)).decodeToString()
                setGeneralAnchor(key.removePrefix(GENERAL_SUMMARY), anchor)
                delete("user_assets", "name=?", arrayOf(key))
            }
        }

        private fun SQLiteDatabase.restoreTopics(key: String, header: JsonObject) {
            val sql = """SELECT seq,segmentId,CASE WHEN length(value)<1048576 THEN value END
                         FROM general_messages WHERE assetKey=? ORDER BY segmentId,position"""
            rawQuery(sql, arrayOf(key)).use { cursor ->
                var previous: ChatTopic? = null
                while (cursor.moveToNext()) {
                    val segment = cursor.getString(1)
                    if (previous == null || previous.segmentId != segment) {
                        previous?.save(this, key, header)
                        previous = ChatTopic(segment)
                    }
                    val data = if (cursor.isNull(2)) checkNotNull(readBlob("general_messages", cursor.getString(0), "seq"))
                        else cursor.getBlob(2)
                    previous.include(Json.parseToJsonElement(data.decodeToString()).jsonObject)
                    previous.count++
                }
                val topic = previous ?: header.text("segmentId").takeIf { it.isNotBlank() }?.let(::ChatTopic)
                topic?.save(this, key, header)
            }
            if ("summaryAnchor" in header) {
                execSQL("UPDATE user_assets SET value=? WHERE name=?",
                    arrayOf(JsonObject(header - "summaryAnchor").toString().encodeToByteArray(), key))
            }
        }

        private fun clearMessages(db: SQLiteDatabase, key: String) = with(db) {
            delete("general_messages", "assetKey=?", arrayOf(key))
            execSQL("UPDATE general_state SET token = token + 1")
        }

        fun clear(db: SQLiteDatabase, key: String) {
            clearMessages(db, key)
            db.delete("general_topics", "assetKey=?", arrayOf(key))
        }

        fun replace(db: SQLiteDatabase, key: String, row: JsonObject) {
            if ("messages" in row && row.text("kind") != "live-text-tool") {
                write(db, key, row, false, null, null)
            } else {
                clear(db, key)
                db.execSQL("INSERT OR REPLACE INTO user_assets VALUES (?,?)", arrayOf(key, row.toString().encodeToByteArray()))
            }
        }

        private fun deleteSuffix(db: SQLiteDatabase, id: String, segment: String): Int {
            val start = db.rawQuery("SELECT position FROM general_stream WHERE id=? AND segmentId=?", arrayOf(id, segment))
                .use {
                    check(it.moveToFirst())
                    it.getLong(0)
                }
            val where = "assetKey=? AND segmentId=? AND position>=?"
            val args = arrayOf(GENERAL_MAIN_KEY, segment, start.toString())
            return db.delete("general_messages", where, args)
        }

        private data class Segment(var position: Int = 0, var title: String = "", var origin: String = "")

        private fun previous(db: SQLiteDatabase, segment: String): Segment =
            db.rawQuery(
                "SELECT position,pageTitle,pageOrigin FROM general_stream WHERE segmentId=? ORDER BY position DESC LIMIT 1",
                arrayOf(segment)
            ).use { cursor ->
                if (cursor.moveToFirst()) Segment(cursor.getInt(0) + 1, cursor.getString(1), cursor.getString(2)) else Segment()
            }

        private fun write(
            db: SQLiteDatabase, key: String, row: JsonObject, append: Boolean, replaceFromId: String?, summaries: JsonObject?
        ) {
            val main = key == GENERAL_MAIN_KEY
            val segmentId = when {
                main -> null
                row.text("contextKey") == "general" -> "legacy:${row.text("id")}"
                else -> "video:${row.text("id")}"
            }
            val messages = row.getValue("messages").jsonArray
            val header = if (append) db.header(key) else null
            var count = header?.get("messageCount")?.jsonPrimitive?.int ?: 0
            if (segmentId != null) {
                db.delete("general_messages", "assetKey=? AND segmentId=? AND position>=?",
                    arrayOf(key, segmentId, messages.size.toString()))
            } else if (!append) {
                clearMessages(db, key)
            } else if (replaceFromId != null) {
                val segment = messages.first().jsonObject.text("segmentId").ifBlank { "legacy" }
                count -= deleteSuffix(db, replaceFromId, segment)
            }
            val segments = mutableMapOf<String, Segment>()
            val topics = mutableMapOf<String, ChatTopic>()
            val usedIds = mutableSetOf<String>()
            val suppliedIds = messages.mapNotNullTo(mutableSetOf()) { it.jsonObject.text("id").ifBlank { null } }
            val legacyAnchor = (row["summaryAnchor"] as? JsonObject)?.takeIf { main && !append }
            val covered = (legacyAnchor?.get("coveredMessageCount") as? JsonPrimitive)?.intOrNull ?: 0
            var legacySegment: String? = null
            var owner = "legacy"
            var lastSegment = header?.text("lastSegmentId").orEmpty()
            val target = "general_messages(id,segmentId,position,role,pageTitle,pageOrigin,hasImages,value,assetKey)"
            // 整段保存也只写入变更的行，摘要更新和续聊保留原消息序号。
            val insert = if (main) "INSERT INTO $target VALUES (?,?,?,?,?,?,?,?,?)" else """
                INSERT OR REPLACE INTO $target SELECT ?,?,?,?,?,?,?,?,?
                WHERE NOT EXISTS (
                    SELECT 1 FROM general_messages WHERE assetKey=?9 AND segmentId=?2 AND position=?3
                    AND value=?8 AND pageTitle=?5 AND pageOrigin=?6
                )
            """
            db.compileStatement(insert).use { statement ->
                statement.bindString(9, key)
                for (item in messages) {
                    val raw = item.jsonObject
                    val role = raw.text("role")
                    val explicit = segmentId ?: raw.text("segmentId")
                    if (role == "user") owner = explicit.ifBlank { "legacy" }
                    lastSegment = explicit.ifBlank { owner }
                    if (count < covered) {
                        if (count == 0) legacySegment = lastSegment
                        if (legacySegment != lastSegment) legacySegment = null
                    }
                    val state = segments.getOrPut(lastSegment) { if (append) previous(db, lastSegment) else Segment() }
                    val topic = topics.getOrPut(lastSegment) {
                        if (state.position == 0) ChatTopic(lastSegment) else db.topics(key, lastSegment).single()
                    }
                    topic.include(raw)
                    topic.count = state.position + 1
                    val page = raw["pageAnchor"] as? JsonObject
                    if (role == "user" && page != null) {
                        state.title = page.text("title")
                        state.origin = page.text("origin").ifBlank { page.text("url") }
                    }
                    val supplied = raw.text("id")
                    val id = when {
                        supplied.isNotBlank() && usedIds.add(supplied) -> supplied
                        !append && "m_$count" !in suppliedIds -> "m_$count"
                        else -> UUID.randomUUID().toString()
                    }
                    val entry = JsonObject(raw + mapOf("id" to JsonPrimitive(id), "segmentId" to JsonPrimitive(lastSegment)))
                    val position = state.position.toLong()
                    state.position++
                    statement.bindString(1, id)
                    statement.bindString(2, lastSegment)
                    statement.bindLong(3, position)
                    statement.bindString(4, role)
                    statement.bindString(5, state.title)
                    statement.bindString(6, state.origin)
                    statement.bindLong(7, if ((raw["images"] as? JsonArray).isNullOrEmpty()) 0L else 1L)
                    statement.bindBlob(8, entry.toString().encodeToByteArray())
                    statement.executeInsert()
                    count++
                }
            }
            val hasImages = db.rawQuery("SELECT 1 FROM general_messages WHERE assetKey=? AND hasImages=1 LIMIT 1",
                arrayOf(key)).use { it.moveToFirst() }
            val meta = buildJsonObject {
                row.forEach { (name, value) -> if (name != "messages" && name != "summaryAnchor") put(name, value) }
                if (segmentId == null) put("lastSegmentId", lastSegment) else put("segmentId", segmentId)
                put("messageCount", count)
                put("hasImages", hasImages)
            }
            val put = "INSERT OR REPLACE INTO user_assets VALUES (?,?)"
            db.execSQL(put, arrayOf(key, meta.toString().encodeToByteArray()))
            if (segmentId != null && messages.isEmpty()) topics[segmentId] = ChatTopic(segmentId)
            for (topic in topics.values) topic.save(db, key, row)
            if (!append && main) {
                db.delete("general_topics", "assetKey=? AND segmentId NOT IN (SELECT segmentId FROM general_stream)", arrayOf(key))
            }
            if (append || !main) db.execSQL("UPDATE general_state SET token = token + 1")
            if (!main) return
            summaries?.get("invalidated")?.jsonArray?.forEach {
                db.setGeneralAnchor(it.jsonPrimitive.content, "")
            }
            // 旧摘要只归入覆盖前缀所属的单段。读取时由 Worker 校验边界哈希与消息 ID。
            val migrated = summaries?.get("migrated") as? JsonObject
            val segment = migrated?.text("segmentId") ?: legacySegment
            val anchor = migrated?.get("anchor") ?: legacyAnchor?.takeIf { covered <= count && it.text("boundaryHash").isNotEmpty() }
            if (segment != null && anchor != null) {
                db.setGeneralAnchor(segment, anchor.toString(), onlyIfEmpty = true)
            }
        }
    }

    override fun save(key: String, row: JsonObject, append: Boolean, replaceFromId: String?, summaries: JsonObject?) {
        database().inWrite { write(this, key, row, append, replaceFromId, summaries) }
    }

    private enum class Projection { Raw, Segment, Recall }

    private fun messages(
        sql: String, args: Array<String>, projection: Projection = Projection.Raw
    ): List<JsonElement> {
        val db = database()
        return db.rawQuery(sql, args).use { cursor ->
            buildList {
                while (cursor.moveToNext()) {
                    val id = cursor.getString(0)
                    val bytes = when {
                        !cursor.isNull(5) -> cursor.getBlob(5)
                        cursor.isNull(3) -> null
                        else -> checkNotNull(db.readBlob("general_messages", cursor.getString(1), "seq"))
                    }
                    val message = bytes?.let { Json.parseToJsonElement(it.decodeToString()) }
                    if (projection == Projection.Raw) {
                        add(checkNotNull(message))
                        continue
                    }
                    add(buildJsonObject {
                        put("id", id)
                        put("seq", cursor.getLong(1))
                        put("segmentPosition", cursor.getInt(2))
                        if (message != null) {
                            if (cursor.getString(6) != GENERAL_MAIN_KEY) {
                                put("videoKey", cursor.getString(6).removePrefix(CONVERSATION_PREFIX))
                            }
                            if (projection == Projection.Segment) put("message", message) else {
                                val body = message.jsonObject.filterKeys { it in recallFields }
                                put("message", JsonObject(body + ("id" to JsonPrimitive(id))))
                            }
                            if (cursor.getString(3).isNotEmpty()) put("pageTitle", cursor.getString(3))
                            if (cursor.getString(4).isNotEmpty()) put("pageOrigin", cursor.getString(4))
                        }
                    })
                }
            }
        }
    }

    override fun readHeader(key: String): JsonObject? {
        val db = database()
        val header = db.header(key) ?: return null
        if (key == GENERAL_MAIN_KEY || "segmentId" !in header) return header
        val anchor = db.topicAnchor(key, header.text("segmentId")) ?: return header
        return JsonObject(header + ("summaryAnchor" to Json.parseToJsonElement(anchor)))
    }

    fun load(key: String): JsonObject? {
        val row = readHeader(key) ?: return null
        if ("messageCount" !in row || row.text("kind") == "live-text-tool") return row
        return withMessages(key, row, if (key == GENERAL_MAIN_KEY) null else row.text("segmentId"))
    }

    override fun readSegment(segmentId: String?): JsonObject? {
        val row = readHeader(GENERAL_MAIN_KEY) ?: return null
        return withMessages(GENERAL_MAIN_KEY, row, segmentId ?: row.text("lastSegmentId"))
    }

    fun readPage(key: String, segment: String, start: Int, limit: Int): List<JsonElement> {
        require(start >= 0 && limit > 0)
        return messages(
            "SELECT $FIELDS FROM general_messages WHERE assetKey=? AND segmentId=? AND position>=? ORDER BY position LIMIT ?",
            arrayOf(key, segment, start.toString(), limit.toString())
        )
    }

    private fun segmentMessages(key: String, segment: String) = buildList {
        do {
            val page = readPage(key, segment, size, HISTORY_PAGE)
            addAll(page)
        } while (page.size == HISTORY_PAGE)
    }

    private fun withMessages(key: String, row: JsonObject, segmentId: String?): JsonObject {
        val body = when (segmentId) {
            null -> messages("SELECT $FIELDS FROM general_stream ORDER BY seq", emptyArray())
            "" -> emptyList()
            else -> segmentMessages(key, segmentId)
        }
        return JsonObject(row + ("messages" to JsonArray(body)))
    }

    fun latestTurn(id: String): String? {
        val rows = messages(
            """SELECT $FIELDS FROM general_stream WHERE segmentId=(SELECT segmentId FROM general_stream WHERE id=?1)
                AND position >= (SELECT position FROM general_stream WHERE id=?1) ORDER BY position""",
            arrayOf(id)
        )
        return rows.takeIf { it.isNotEmpty() }?.let { JsonArray(it).toString() }
    }

    fun mergeLegacy(ids: List<String>) = database().inWrite {
        val previous = header(GENERAL_MAIN_KEY)
        for (sourceId in ids) {
            require(sourceId.isNotBlank() && sourceId != GENERAL_MAIN_STREAM_ID)
            val key = GENERAL_PREFIX + sourceId
            val old = load(key) ?: continue
            require(old.text("kind") == "chat" && old.text("contextKey") == "general")
            val entries = old.getValue("messages").jsonArray
            if (entries.isNotEmpty()) {
                val segment = if (topics(GENERAL_MAIN_KEY, sourceId).isEmpty()) sourceId else UUID.randomUUID().toString()
                val renamed = mutableMapOf<String, String>()
                val created = old["createdAt"]?.jsonPrimitive?.longOrNull ?: 0L
                val messages = entries.mapIndexed { index, entry ->
                    val raw = entry.jsonObject
                    val id = raw.text("id")
                    val collision = rawQuery("SELECT 1 FROM general_stream WHERE id=?", arrayOf(id)).use { it.moveToFirst() }
                    val target = if (collision) UUID.randomUUID().toString().also { renamed[id] = it } else id
                    buildJsonObject {
                        raw.forEach { (name, value) -> put(name, value) }
                        put("segmentId", segment)
                        put("id", target)
                        if ((raw["createdAt"]?.jsonPrimitive?.longOrNull ?: 0L) <= 0) put("createdAt", created + index)
                    }
                }
                val row = buildJsonObject {
                    put("id", GENERAL_MAIN_STREAM_ID)
                    put("title", "通用对话")
                    put("kind", "chat")
                    put("contextKey", "general")
                    put("isVideoContext", false)
                    put("createdAt", created)
                    put("updatedAt", old["updatedAt"] ?: JsonPrimitive(created))
                    previous?.forEach { (name, value) -> put(name, value) }
                    put("messages", JsonArray(messages))
                }
                write(this, GENERAL_MAIN_KEY, row, true, null, null)
                (old["summaryAnchor"] as? JsonObject)?.let { anchor ->
                    val covered = anchor["coveredMessageIds"] as? JsonArray
                    val mapped = if (covered == null) anchor else JsonObject(anchor + ("coveredMessageIds" to
                        JsonArray(covered.map { renamed[it.jsonPrimitive.content]?.let(::JsonPrimitive) ?: it })))
                    setGeneralAnchor(segment, mapped.toString())
                }
                header("quiz:$key")?.let { cards ->
                    val progressKey = "quiz:$GENERAL_MAIN_KEY"
                    val progress = header(progressKey).orEmpty() + cards.mapKeys { (name) ->
                        val source = name.substringBeforeLast(':')
                        renamed[source]?.let { "$it:${name.substringAfterLast(':')}" } ?: name
                    }
                    execSQL("INSERT OR REPLACE INTO user_assets VALUES (?,?)",
                        arrayOf(progressKey, JsonObject(progress).toString().encodeToByteArray()))
                }
            }
            clear(this, key)
            delete("user_assets", "name IN (?,?)", arrayOf(key, "quiz:$key"))
        }
        // 导入旧会话不切换当前话题。主流里的新回合仍按原顺序恢复。
        val last = previous?.text("lastSegmentId").orEmpty()
        if (last.isNotEmpty()) {
            val merged = checkNotNull(header(GENERAL_MAIN_KEY))
            val row = JsonObject(merged + ("lastSegmentId" to JsonPrimitive(last)))
            execSQL("UPDATE user_assets SET value=? WHERE name=?", arrayOf(row.toString().encodeToByteArray(), GENERAL_MAIN_KEY))
        }
    }

    fun deleteSegment(segment: String) = database().inWrite {
        val header = header(GENERAL_MAIN_KEY) ?: return@inWrite false
        val args = arrayOf(GENERAL_MAIN_KEY, segment)
        val removed = delete("general_messages", "assetKey=? AND segmentId=?", args)
        if (removed == 0) return@inWrite false
        delete("general_topics", "assetKey=? AND segmentId=?", args)
        val last = rawQuery("SELECT segmentId FROM general_stream ORDER BY seq DESC LIMIT 1", null)
            .use { if (it.moveToFirst()) it.getString(0) else "" }
        val hasImages = rawQuery("SELECT 1 FROM general_stream WHERE hasImages=1 LIMIT 1", null).use { it.moveToFirst() }
        val updated = JsonObject(header + mapOf(
            "lastSegmentId" to JsonPrimitive(last),
            "messageCount" to JsonPrimitive(header.getValue("messageCount").jsonPrimitive.int - removed),
            "updatedAt" to JsonPrimitive(System.currentTimeMillis()),
            "hasImages" to JsonPrimitive(hasImages)
        ))
        execSQL("UPDATE user_assets SET value=? WHERE name=?", arrayOf(updated.toString().encodeToByteArray(), GENERAL_MAIN_KEY))
        execSQL("UPDATE general_state SET token = token + 1")
        true
    }

    private fun dirty(limit: Int) = messages(
        """SELECT p.id,p.seq,p.position,m.pageTitle,m.pageOrigin,CASE WHEN length(m.value)<1048576 THEN m.value END,m.assetKey
           FROM general_pending p LEFT JOIN history_messages m ON m.id=p.id ORDER BY p.seq DESC LIMIT ?""",
        arrayOf(limit.toString()), Projection.Recall
    ).asReversed()

    private fun byKeys(column: String, keys: JsonArray) =
        keys.map { it.jsonPrimitive.content }.distinct().chunked(300).flatMap { batch ->
            val slots = batch.joinToString(",") { "?" }
            messages("SELECT $FIELDS FROM history_messages WHERE $column IN ($slots)", batch.toTypedArray(), Projection.Recall)
        }.sortedBy { it.jsonObject.getValue("seq").jsonPrimitive.long }

    fun query(request: JsonObject): String {
        val rows = when {
            "ids" in request -> byKeys("id", request.getValue("ids").jsonArray)
            "sequences" in request -> byKeys("seq", request.getValue("sequences").jsonArray)
            "segmentId" in request -> messages(
                "SELECT $FIELDS FROM general_stream WHERE segmentId=? ORDER BY position",
                arrayOf(request.text("segmentId")), Projection.Segment
            )
            "dirty" in request -> dirty(request.getValue("dirty").jsonPrimitive.int.coerceAtLeast(0))
            "recent" in request -> messages(
                "SELECT $FIELDS FROM history_messages WHERE seq < ? ORDER BY seq DESC LIMIT ?",
                arrayOf(
                    (request["before"]?.jsonPrimitive?.longOrNull ?: Long.MAX_VALUE).toString(),
                    request.getValue("recent").jsonPrimitive.int.coerceAtLeast(0).toString()
                ), Projection.Recall
            ).asReversed()
            else -> {
                val id = request.text("around")
                val radius = request.getValue("radius").jsonPrimitive.int.coerceAtLeast(0)
                val select = """SELECT $FIELDS FROM history_messages
                    WHERE (assetKey,segmentId)=(SELECT assetKey,segmentId FROM history_messages WHERE id=?)
                    AND position"""
                val target = "(SELECT position FROM history_messages WHERE id=?) ORDER BY position"
                messages("$select <= $target DESC LIMIT ?", arrayOf(id, id, (radius + 1).toString()), Projection.Recall).asReversed() +
                    messages("$select > $target LIMIT ?", arrayOf(id, id, radius.toString()), Projection.Recall)
            }
        }
        return JsonArray(rows).toString()
    }

    private var lastRepair: Long? = null

    fun repair(sequences: List<Long>) {
        if (sequences.isEmpty()) {
            val now = android.os.SystemClock.elapsedRealtime()
            if (lastRepair?.let { now - it < 30_000 } == true) return
            database().inWrite { rebuild() }
            lastRepair = now
            return
        }
        database().inWrite {
            for (batch in sequences.chunked(300)) {
                val slots = batch.joinToString(",") { "?" }
                execSQL("INSERT OR REPLACE INTO general_pending SELECT id,seq,position FROM history_messages WHERE seq IN ($slots)",
                    batch.toTypedArray())
            }
            execSQL("UPDATE general_state SET token = token + 1")
        }
    }

    private fun SQLiteDatabase.token() =
        compileStatement("SELECT token FROM general_state").use { it.simpleQueryForLong() }

    fun prepare(version: String): String = database().inWrite {
        if (compileStatement("SELECT version FROM general_state").use { it.simpleQueryForString() } != version) {
            rebuild()
            execSQL("UPDATE general_state SET version=?", arrayOf(version))
        }
        val token = token()
        buildJsonObject {
            put("token", token)
            put("changes", JsonArray(dirty(BATCH)))
        }.toString()
    }

    fun commitIndex(expected: Long, write: SQLiteDatabase.() -> Unit): String = database().inWrite {
        // 回填期间的追加、删除、重建或另一批提交都会使旧批次失效。
        if (token() != expected) return@inWrite "stale"
        write()
        execSQL("DELETE FROM general_pending WHERE id IN (SELECT id FROM general_pending ORDER BY seq DESC LIMIT $BATCH)")
        execSQL("UPDATE general_state SET token = token + 1")
        "true"
    }
}
