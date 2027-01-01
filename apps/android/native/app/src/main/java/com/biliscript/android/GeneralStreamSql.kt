package com.biliscript.android

import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteDoneException
import android.os.ParcelFileDescriptor
import com.biliscript.mobile.reader.CONVERSATION_PREFIX
import com.biliscript.mobile.reader.GENERAL_MAIN_KEY
import com.biliscript.mobile.reader.GENERAL_SUMMARY
import com.biliscript.mobile.reader.GeneralStreamStorage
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

private fun JsonObject.text(field: String) =
    (get(field) as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim().orEmpty()

private fun SQLiteDatabase.header(key: String): JsonObject? =
    readBlob("user_assets", key)?.let { Json.parseToJsonElement(it.decodeToString()).jsonObject }

internal class GeneralStreamSql(private val database: () -> SQLiteDatabase) : GeneralStreamStorage {
    companion object {
        private const val FIELDS = "id, seq, position, pageTitle, pageOrigin, CASE WHEN length(value) < 1048576 THEN value END"
        private const val VISIBLE = "role IN ('user','assistant')"
        private const val BATCH = 100

        private fun createMessages(db: SQLiteDatabase) = with(db) {
            execSQL("""CREATE TABLE general_messages (
                seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL, segmentId TEXT NOT NULL,
                position INTEGER NOT NULL, role TEXT NOT NULL, pageTitle TEXT NOT NULL, pageOrigin TEXT NOT NULL,
                hasImages INTEGER NOT NULL, value BLOB NOT NULL, assetKey TEXT NOT NULL,
                UNIQUE(assetKey,id), UNIQUE(assetKey,segmentId,position)
            )""")
            // 自动检索、主动记忆和通用聊天只读取主流，显式打开其他分段时才按原会话键取正文。
            execSQL("CREATE VIEW general_stream AS SELECT * FROM general_messages WHERE assetKey='$GENERAL_MAIN_KEY'")
            execSQL("CREATE INDEX general_images ON general_messages(assetKey) WHERE hasImages = 1")
            execSQL("CREATE INDEX general_visible ON general_messages(assetKey,seq) WHERE $VISIBLE")
        }

        fun create(db: SQLiteDatabase) = with(db) {
            createMessages(db)
            execSQL("CREATE TABLE general_pending (id TEXT PRIMARY KEY NOT NULL, seq INTEGER NOT NULL, position INTEGER NOT NULL)")
            execSQL("CREATE INDEX general_pending_seq ON general_pending(seq)")
            execSQL("CREATE TABLE general_state (version TEXT NOT NULL, token INTEGER NOT NULL)")
            execSQL("INSERT INTO general_state VALUES ('', 0)")
            execSQL("CREATE TABLE general_index (name TEXT PRIMARY KEY NOT NULL, value BLOB NOT NULL)")
        }

        fun upgrade(db: SQLiteDatabase, oldVersion: Int) = with(db) {
            if (oldVersion == 3) {
                execSQL("ALTER TABLE general_messages RENAME TO previous_messages")
                execSQL("DROP INDEX general_images")
                execSQL("DROP INDEX general_visible")
                createMessages(db)
                execSQL("INSERT INTO general_messages SELECT *, '$GENERAL_MAIN_KEY' FROM previous_messages")
                execSQL("DROP TABLE previous_messages")
            } else {
                execSQL("DROP TABLE IF EXISTS general_index")
                create(db)
            }
            val keys = rawQuery("SELECT name FROM user_assets WHERE name GLOB ?", arrayOf("$CONVERSATION_PREFIX*")).use {
                buildList { while (it.moveToNext()) add(it.getString(0)) }
            }
            for (key in keys) {
                val row = checkNotNull(header(key))
                if ("messages" in row && row.text("kind") != "live-text-tool") write(db, key, row, false, null, null)
            }
        }

        private fun clearMessages(db: SQLiteDatabase, key: String) = with(db) {
            delete("general_messages", "assetKey=?", arrayOf(key))
            if (key == GENERAL_MAIN_KEY) {
                delete("general_pending", null, null)
                delete("general_index", null, null)
                execSQL("UPDATE general_state SET token = token + 1")
            }
        }

        fun clear(db: SQLiteDatabase, key: String) {
            clearMessages(db, key)
            if (key == GENERAL_MAIN_KEY) db.delete("user_assets", "name GLOB ?", arrayOf("$GENERAL_SUMMARY*"))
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
            db.execSQL("INSERT OR REPLACE INTO general_pending SELECT id,seq,position FROM general_stream WHERE $where", args)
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
                db.compileStatement("INSERT OR REPLACE INTO general_pending VALUES (?,?,?)").use { enqueue ->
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
                        val seq = statement.executeInsert()
                        if (main) {
                            enqueue.bindString(1, id)
                            enqueue.bindLong(2, seq)
                            enqueue.bindLong(3, position)
                            enqueue.executeInsert()
                        }
                        count++
                    }
                }
            }
            val hasImages = db.rawQuery("SELECT 1 FROM general_messages WHERE assetKey=? AND hasImages=1 LIMIT 1",
                arrayOf(key)).use { it.moveToFirst() }
            val meta = buildJsonObject {
                row.forEach { (name, value) -> if (name != "messages" && (!main || name != "summaryAnchor")) put(name, value) }
                if (segmentId == null) put("lastSegmentId", lastSegment) else put("segmentId", segmentId)
                put("messageCount", count)
                put("hasImages", hasImages)
            }
            val put = "INSERT OR REPLACE INTO user_assets VALUES (?,?)"
            db.execSQL(put, arrayOf(key, meta.toString().encodeToByteArray()))
            if (!main) return
            summaries?.get("invalidated")?.jsonArray?.forEach {
                db.delete("user_assets", "name=?", arrayOf(GENERAL_SUMMARY + it.jsonPrimitive.content))
            }
            // 旧摘要只归入覆盖前缀所属的单段。读取时由 Worker 校验边界哈希与消息 ID。
            val migrated = summaries?.get("migrated") as? JsonObject
            val segment = migrated?.text("segmentId") ?: legacySegment
            val anchor = migrated?.get("anchor") ?: legacyAnchor?.takeIf { covered <= count && it.text("boundaryHash").isNotEmpty() }
            if (segment != null && anchor != null) {
                db.execSQL("INSERT OR IGNORE INTO user_assets VALUES (?,?)",
                    arrayOf(GENERAL_SUMMARY + segment, anchor.toString().encodeToByteArray()))
            }
            if (append) db.execSQL("UPDATE general_state SET token = token + 1")
        }
    }

    override fun save(key: String, row: JsonObject, append: Boolean, replaceFromId: String?, summaries: JsonObject?) {
        database().inWrite { write(this, key, row, append, replaceFromId, summaries) }
    }

    private fun messages(sql: String, args: Array<String>, changes: Boolean = false): List<JsonElement> {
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
                    if (changes) add(buildJsonObject {
                        put("id", id)
                        put("seq", cursor.getLong(1))
                        put("segmentPosition", cursor.getInt(2))
                        if (message != null) {
                            put("message", message)
                            if (cursor.getString(3).isNotEmpty()) put("pageTitle", cursor.getString(3))
                            if (cursor.getString(4).isNotEmpty()) put("pageOrigin", cursor.getString(4))
                        }
                    }) else add(checkNotNull(message))
                }
            }
        }
    }

    override fun readHeader(key: String): JsonObject? = database().header(key)

    fun load(key: String): JsonObject? {
        val row = readHeader(key) ?: return null
        if ("messageCount" !in row || row.text("kind") == "live-text-tool") return row
        return withMessages(key, row, if (key == GENERAL_MAIN_KEY) null else row.text("segmentId"))
    }

    override fun readSegment(segmentId: String?): JsonObject? {
        val row = readHeader(GENERAL_MAIN_KEY) ?: return null
        return withMessages(GENERAL_MAIN_KEY, row, segmentId ?: row.text("lastSegmentId"))
    }

    private fun withMessages(key: String, row: JsonObject, segmentId: String?): JsonObject {
        val body = when (segmentId) {
            null -> messages("SELECT $FIELDS FROM general_stream ORDER BY seq", emptyArray())
            "" -> emptyList()
            else -> messages("SELECT $FIELDS FROM general_messages WHERE assetKey=? AND segmentId=? ORDER BY position",
                arrayOf(key, segmentId))
        }
        return JsonObject(row + ("messages" to JsonArray(body)))
    }

    fun latestTurn(id: String): String? {
        val rows = messages(
            "SELECT $FIELDS FROM general_stream WHERE seq >= (SELECT seq FROM general_stream WHERE id=?) ORDER BY seq",
            arrayOf(id)
        )
        return rows.takeIf { it.isNotEmpty() }?.let { JsonArray(it).toString() }
    }

    private fun dirty(limit: Int) = messages(
        """SELECT p.id,p.seq,p.position,m.pageTitle,m.pageOrigin,CASE WHEN length(m.value)<1048576 THEN m.value END
           FROM general_pending p LEFT JOIN general_stream m ON m.id=p.id ORDER BY p.seq DESC LIMIT ?""",
        arrayOf(limit.toString()), true
    ).asReversed()

    private fun byKeys(column: String, keys: JsonArray) =
        keys.map { it.jsonPrimitive.content }.distinct().chunked(300).flatMap { batch ->
            val slots = batch.joinToString(",") { "?" }
            messages("SELECT $FIELDS FROM general_stream WHERE $column IN ($slots)", batch.toTypedArray(), true)
        }.sortedBy { it.jsonObject.getValue("seq").jsonPrimitive.long }

    fun query(request: JsonObject): String {
        val rows = when {
            "ids" in request -> byKeys("id", request.getValue("ids").jsonArray)
            "sequences" in request -> byKeys("seq", request.getValue("sequences").jsonArray)
            "segmentId" in request -> messages(
                "SELECT $FIELDS FROM general_stream WHERE segmentId=? ORDER BY position",
                arrayOf(request.text("segmentId")), true
            )
            "dirty" in request -> dirty(request.getValue("dirty").jsonPrimitive.int.coerceAtLeast(0))
            "recent" in request -> messages(
                "SELECT $FIELDS FROM general_stream WHERE $VISIBLE AND seq < ? ORDER BY seq DESC LIMIT ?",
                arrayOf(
                    (request["before"]?.jsonPrimitive?.longOrNull ?: Long.MAX_VALUE).toString(),
                    request.getValue("recent").jsonPrimitive.int.coerceAtLeast(0).toString()
                ), true
            ).asReversed()
            else -> {
                val id = request.text("around")
                val radius = request.getValue("radius").jsonPrimitive.int.coerceAtLeast(0)
                val select = "SELECT $FIELDS FROM general_stream WHERE $VISIBLE AND seq"
                val target = "(SELECT seq FROM general_stream WHERE id=?) ORDER BY seq"
                messages("$select <= $target DESC LIMIT ?", arrayOf(id, (radius + 1).toString()), true).asReversed() +
                    messages("$select > $target LIMIT ?", arrayOf(id, radius.toString()), true)
            }
        }
        return JsonArray(rows).toString()
    }

    private fun SQLiteDatabase.rebuild() {
        delete("general_index", null, null)
        delete("general_pending", null, null)
        execSQL("INSERT INTO general_pending SELECT id,seq,position FROM general_stream")
        execSQL("UPDATE general_state SET token = token + 1")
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
                execSQL("INSERT OR REPLACE INTO general_pending SELECT id,seq,position FROM general_stream WHERE seq IN ($slots)",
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
