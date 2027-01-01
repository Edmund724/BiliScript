package com.biliscript.mobile.reader

import com.biliscript.mobile.core.JsFunctions
import kotlin.time.Duration.Companion.seconds
import kotlin.time.TimeMark
import kotlin.time.TimeSource
import kotlinx.serialization.json.*

internal class SqlRecallIndex(private val db: ChatSql) : RecallIndex {
    private companion object {
        const val BATCH = 100
        const val BINDINGS = 300
        const val FIELDS = "id,seq,position,pageTitle,pageOrigin,segmentId,CAST(value AS TEXT)"
        const val SEQ = 1
        const val POSITION = 2
        val recallFields = setOf("role", "content", "userInput", "createdAt", "pageAnchor")
    }

    private var lastRepair: TimeMark? = null

    override fun install(host: JsFunctions, initialize: () -> Unit) = with(host) {
        function("readGeneralMessages") { args ->
            val request = Json.parseToJsonElement(args.single() as String).jsonObject
            JsonArray(db.transaction { messages(request) }).toString()
        }
        function("readGeneralIndex") { args ->
            val keys = Json.decodeFromString<List<String>>(args.single() as String)
            db.transaction { readPages(keys) }.toString()
        }
        function("repairGeneralIndex") { args ->
            val sequences = Json.decodeFromString<List<Long>>(args.single() as String)
            db.transaction { repair(sequences) }
            "true"
        }
        function("prepareGeneralIndex") { args ->
            initialize()
            db.transaction { prepare(args.single() as String) }.toString()
        }
        function("writeGeneralIndex") { args ->
            val changes = Json.decodeFromString<Map<String, String?>>(args[0] as String)
            val token = (args[1] as Number).toLong()
            db.transaction { commit(token, changes) }
        }
    }

    private fun project(row: List<String>, pending: Boolean = false): JsonObject? {
        val message = row[6].takeIf { it.isNotEmpty() }?.let { Json.parseToJsonElement(it).jsonObject }
            ?.takeIf { raw ->
                val role = (raw["role"] as? JsonPrimitive)?.content
                val content = raw["content"] as? JsonPrimitive
                (role == "user" || role == "assistant") && content?.isString == true && content.content.isNotBlank() &&
                    raw["stopped"] != JsonPrimitive(true) && (raw["tool_calls"] as? JsonArray).isNullOrEmpty()
            }
        if (message == null && !pending) return null
        return buildJsonObject {
            put("id", row[0])
            put("seq", row[SEQ].toLong())
            put("segmentPosition", row[POSITION].toInt())
            if (message == null) return@buildJsonObject
            if (row[3].isNotEmpty()) put("pageTitle", row[3])
            if (row[4].isNotEmpty()) put("pageOrigin", row[4])
            putJsonObject("message") {
                put("id", row[0])
                put("segmentId", row[5])
                for (field in recallFields) message[field]?.let { put(field, it) }
            }
        }
    }

    private fun dirty(limit: Int) = db.query(
        """SELECT p.id,p.seq,p.position,m.pageTitle,m.pageOrigin,m.segmentId,CAST(m.value AS TEXT)
            FROM general_pending p LEFT JOIN history_messages m ON m.id=p.id ORDER BY p.seq DESC LIMIT ?""",
        limit.toString()
    ).asReversed().mapNotNull { project(it, pending = true) }

    private fun page(sql: String, cursorColumn: Int, start: Long, limit: Int, vararg scope: String) = buildList {
        var cursor = start
        while (size < limit) {
            val count = minOf(limit - size, BATCH)
            val rows = db.query(sql, *scope, cursor.toString(), count.toString())
            rows.mapNotNullTo(this) { project(it) }
            if (rows.size < count) break
            cursor = rows.last()[cursorColumn].toLong()
        }
    }

    private fun slots(batch: List<*>) = batch.joinToString(",") { "?" }

    private fun byKeys(column: String, values: JsonArray) =
        values.map { it.jsonPrimitive.content }.distinct().chunked(BINDINGS).flatMap { batch ->
            db.query("SELECT $FIELDS FROM history_messages WHERE $column IN (${slots(batch)})", *batch.toTypedArray())
                .mapNotNull { project(it) }
        }.sortedBy { it.getValue("seq").jsonPrimitive.long }

    private fun messages(request: JsonObject): List<JsonObject> {
        request["ids"]?.let { return byKeys("id", it.jsonArray) }
        request["sequences"]?.let { return byKeys("seq", it.jsonArray) }
        request["segmentId"]?.let {
            val segment = it.jsonPrimitive.content
            val asset = VideoTopic.parse(segment)?.assetKey ?: GENERAL_MAIN_KEY
            return db.query("SELECT $FIELDS FROM history_messages WHERE assetKey=? AND segmentId=? ORDER BY position", asset, segment)
                .mapNotNull { row -> project(row) }
        }
        request["dirty"]?.let { return dirty(it.jsonPrimitive.int.coerceAtLeast(0)) }
        request["recent"]?.let {
            val before = request["before"]?.jsonPrimitive?.long ?: Long.MAX_VALUE
            return page("SELECT $FIELDS FROM history_messages WHERE seq < ? ORDER BY seq DESC LIMIT ?",
                SEQ, before, it.jsonPrimitive.int.coerceAtLeast(0)).asReversed()
        }
        val id = request.getValue("around").jsonPrimitive.content
        val radius = request.getValue("radius").jsonPrimitive.int.coerceAtLeast(0)
        val target = db.query("SELECT $FIELDS,assetKey FROM history_messages WHERE id=?", id).singleOrNull() ?: return emptyList()
        val hit = project(target) ?: return emptyList()
        val select = "SELECT $FIELDS FROM history_messages WHERE assetKey=? AND segmentId=? AND position"
        val position = target[POSITION].toLong()
        return page("$select < ? ORDER BY position DESC LIMIT ?", POSITION, position, radius, target[7], target[5]).asReversed() +
            hit + page("$select > ? ORDER BY position LIMIT ?", POSITION, position, radius, target[7], target[5])
    }

    private fun readPages(keys: List<String>) = buildJsonObject {
        for (batch in keys.distinct().chunked(BINDINGS)) {
            val sql = "SELECT name,CAST(value AS TEXT) FROM general_index WHERE name IN (${slots(batch)})"
            for ((name, value) in db.query(sql, *batch.toTypedArray())) put(name, value)
        }
    }

    private fun rebuild() {
        db.exec("DELETE FROM general_index")
        db.exec("DELETE FROM general_pending")
        db.exec("INSERT INTO general_pending SELECT id,seq,position FROM history_messages")
    }

    private fun repair(sequences: List<Long>) {
        if (sequences.isEmpty()) {
            if (lastRepair?.elapsedNow()?.let { it < 30.seconds } == true) return
            rebuild()
            lastRepair = TimeSource.Monotonic.markNow()
        } else {
            for (batch in sequences.distinct().chunked(BINDINGS)) {
                db.exec("INSERT OR REPLACE INTO general_pending SELECT id,seq,position FROM history_messages WHERE seq IN (${slots(batch)})",
                    *batch.map { it.toString() }.toTypedArray())
            }
        }
        db.exec("UPDATE general_state SET token=token+1")
    }

    private fun prepare(version: String): JsonObject {
        val (saved, previous) = db.query("SELECT version,token FROM general_state").single()
        var token = previous.toLong()
        if (saved != version) {
            if (saved.isNotEmpty()) rebuild()
            token++
            db.exec("UPDATE general_state SET version=?, token=?", version, token.toString())
        }
        return buildJsonObject {
            put("token", token)
            put("changes", JsonArray(dirty(BATCH)))
        }
    }

    private fun commit(expected: Long, changes: Map<String, String?>): String {
        val token = db.query("SELECT token FROM general_state").single().single().toLong()
        if (token != expected) return "stale"
        val removed = changes.filterValues { it == null }.keys
        for (batch in removed.chunked(BINDINGS)) {
            db.exec("DELETE FROM general_index WHERE name IN (${slots(batch)})", *batch.toTypedArray())
        }
        val pages = changes.entries.filter { it.value != null }
        for (batch in pages.chunked(BINDINGS / 2)) {
            val slots = batch.joinToString(",") { "(?,CAST(? AS BLOB))" }
            val args = batch.flatMap { listOf(it.key, checkNotNull(it.value)) }
            db.exec("INSERT OR REPLACE INTO general_index VALUES $slots", *args.toTypedArray())
        }
        db.exec("DELETE FROM general_pending WHERE id IN (SELECT id FROM general_pending ORDER BY seq DESC LIMIT $BATCH)")
        db.exec("UPDATE general_state SET token=token+1")
        return "true"
    }
}
