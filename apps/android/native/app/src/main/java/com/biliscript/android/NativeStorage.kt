package com.biliscript.android

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import com.biliscript.mobile.core.JsRuntimePort
import com.biliscript.mobile.reader.CacheMetadata
import com.biliscript.mobile.reader.CONVERSATION_PREFIX
import com.biliscript.mobile.reader.GENERAL_MAIN_KEY
import com.biliscript.mobile.reader.GENERAL_SUMMARY
import com.biliscript.mobile.reader.LocalRecord
import com.biliscript.mobile.reader.MobileStorage
import java.io.Closeable
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.jsonObject

internal class NativeStorage(
    context: Context,
    databaseName: String = "biliscript.db"
) : MobileStorage(), Closeable {
    private val cacheLock = ReentrantLock()
    override fun <T> serialized(action: () -> T): T = cacheLock.withLock(action)
    private val keystore = StorageKeystore(databaseName)
    private val helper = object : SQLiteOpenHelper(context.applicationContext, databaseName, null, 6) {
        override fun onCreate(db: SQLiteDatabase) {
            GeneralStreamSql.create(db)
            for (table in listOf("preferences", "local_values", "credentials", "user_assets")) {
                db.execSQL("CREATE TABLE $table (name TEXT PRIMARY KEY NOT NULL, value BLOB NOT NULL)")
            }
            db.execSQL(
                """CREATE TABLE cache (
                    name TEXT PRIMARY KEY NOT NULL, value BLOB NOT NULL,
                    family TEXT NOT NULL, clipKey TEXT NOT NULL, bytes INTEGER NOT NULL,
                    updatedAtMs INTEGER NOT NULL, lastUsedAtMs INTEGER NOT NULL
                )"""
            )
        }

        override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
            GeneralStreamSql.upgrade(db, oldVersion)
        }
    }

    private val db get() = helper.writableDatabase
    override val generalStream = GeneralStreamSql { db }
    val feedback = FeedbackLog(context.applicationContext.assets) { db }

    private fun table(scope: String) = when (scope) {
        "sync" -> "preferences"
        "local" -> "local_values"
        "user-asset" -> "user_assets"
        "cache" -> "cache"
        else -> error("存储范围无效，请检查调用参数。")
    }

    fun writeCredential(key: String, value: String) {
        val bytes = keystore.encrypt("credentials:$key", cleanCredential(value))
        db.execSQL("INSERT OR REPLACE INTO credentials VALUES (?, ?)", arrayOf(key, bytes))
    }

    fun readCredential(key: String): String? =
        db.readBlob("credentials", key)?.let { keystore.decrypt("credentials:$key", it) }

    fun deleteCredential(key: String) {
        db.delete("credentials", "name = ?", arrayOf(key))
    }

    override fun getCacheTotalBytes(): Long =
        db.compileStatement("SELECT COALESCE(SUM(bytes), 0) FROM cache").use { it.simpleQueryForLong() }

    fun readCacheEntry(key: String): String? = db.readBlob("cache", key)?.decodeToString()

    fun removeCacheEntry(key: String) {
        cacheLock.withLock { db.delete("cache", "name = ?", arrayOf(key)) }
    }

    fun clearCache() {
        cacheLock.withLock { db.delete("cache", null, null) }
    }

    override fun read(scope: String, key: String): String? {
        if (scope == "user-asset" && key.startsWith(CONVERSATION_PREFIX)) return serialized { generalStream.load(key)?.toString() }
        if (scope == "user-asset" && key.startsWith(GENERAL_SUMMARY)) {
            return db.topicAnchor(GENERAL_MAIN_KEY, key.removePrefix(GENERAL_SUMMARY))
        }
        val bytes = db.readBlob(table(scope), key) ?: return null
        return if (scope == "local") keystore.decrypt("local:$key", bytes) else bytes.decodeToString()
    }

    override fun contains(scope: String, key: String) =
        if (scope == "user-asset" && key.startsWith(GENERAL_SUMMARY)) read(scope, key) != null
        else db.rawQuery("SELECT 1 FROM ${table(scope)} WHERE name = ?", arrayOf(key)).use { it.moveToFirst() }

    override fun keys(scope: String) = buildList {
        db.rawQuery("SELECT name FROM ${table(scope)} ORDER BY name", null).use {
            while (it.moveToNext()) add(it.getString(0))
        }
        if (scope == "user-asset") addAll(db.generalAnchorKeys())
    }

    override fun commit(scope: String, rows: List<LocalRecord>, evicted: List<String>) = db.inWrite {
        val target = table(scope)
        for ((name, json, cache) in rows) {
            if (scope == "user-asset" && name.startsWith(GENERAL_SUMMARY)) continue
            if (scope == "user-asset" && name.startsWith(CONVERSATION_PREFIX)) {
                GeneralStreamSql.replace(this, name, Json.parseToJsonElement(json).jsonObject)
                continue
            }
            val value = when (scope) {
                "local" -> keystore.encrypt("local:$name", cleanLocalValue(name, json))
                else -> json.toByteArray()
            }
            if (cache != null) {
                execSQL(
                    "INSERT OR REPLACE INTO cache VALUES (?, ?, ?, ?, ?, ?, ?)",
                    arrayOf(name, value, cache.family, cache.clipKey, cache.bytes, cache.updatedAtMs, cache.lastUsedAtMs)
                )
            } else {
                execSQL("INSERT OR REPLACE INTO $target VALUES (?, ?)", arrayOf(name, value))
            }
        }
        if (scope == "user-asset") {
            for ((key, value) in rows) {
                if (key.startsWith(GENERAL_SUMMARY)) setGeneralAnchor(key.removePrefix(GENERAL_SUMMARY), value)
            }
        }
        deleteKeys("cache", evicted)
    }

    override fun remove(scope: String, keys: List<String>) = db.inWrite {
        if (scope == "user-asset") {
            for (key in keys) {
                if (key.startsWith(CONVERSATION_PREFIX)) GeneralStreamSql.clear(this, key)
                if (key.startsWith(GENERAL_SUMMARY)) setGeneralAnchor(key.removePrefix(GENERAL_SUMMARY), "")
            }
        }
        deleteKeys(table(scope), keys)
    }

    private fun SQLiteDatabase.deleteKeys(table: String, keys: List<String>) {
        for (key in keys) delete(table, "name = ?", arrayOf(key))
    }

    override fun matchesArtifact(key: String, family: String, clip: String): Boolean =
        db.rawQuery(
            "SELECT 1 FROM cache WHERE name = ? AND family = ? AND clipKey = ?",
            arrayOf(key, family, clip)
        ).use { it.moveToFirst() }

    override fun metadata() = buildList {
        db.rawQuery("SELECT name, family, clipKey, bytes, updatedAtMs, lastUsedAtMs FROM cache", null)
            .use { cursor ->
                while (cursor.moveToNext()) {
                    add(CacheMetadata(
                        cursor.getString(0), cursor.getString(1), cursor.getString(2),
                        cursor.getLong(3), cursor.getLong(4), cursor.getLong(5)
                    ))
                }
            }
    }

    override fun touch(key: String, nowMs: Long) {
        db.execSQL(
            "UPDATE cache SET lastUsedAtMs = MAX(lastUsedAtMs, ?) WHERE name = ?",
            arrayOf<Any>(nowMs, key)
        )
    }

    fun latestGeneralTurn(firstUserId: String): String? = serialized { generalStream.latestTurn(firstUserId) }

    fun generalTopics(): List<ChatTopic> = serialized {
        val byId = db.topics(GENERAL_MAIN_KEY).associateByTo(linkedMapOf()) { it.segmentId }
        for (task in activeChatTasks("general")) {
            val raw = Json.parseToJsonElement(task).jsonObject
            val conversation = raw["conversation"] as? JsonObject ?: continue
            val id = raw.text("segmentId")
            if (id.isBlank()) continue
            val topic = byId.getOrPut(id) { ChatTopic(id) }
            for (item in conversation.getValue("messages").jsonArray) {
                topic.include(item.jsonObject)
                topic.count++
            }
        }
        byId.values.toList()
    }

    fun deleteGeneralSegment(segment: String) = serialized {
        if (activeChatTasks("general").any { Json.parseToJsonElement(it).jsonObject.text("segmentId") == segment }) false
        else generalStream.deleteSegment(segment)
    }

    fun mergeLegacy(ids: List<String>) = serialized { generalStream.mergeLegacy(ids) }

    private fun readGeneralIndex(keys: List<String>) = buildJsonObject {
        visitGeneralIndex(keys) { key, bytes -> put(key, bytes.decodeToString()) }
    }

    private fun visitGeneralIndex(keys: Collection<String>, visit: (String, ByteArray) -> Unit) {
        // 词条分片可能超过 CursorWindow，超大行复用单条 BLOB 读取。
        for (batch in keys.chunked(300)) {
            val slots = batch.joinToString(",") { "?" }
            val sql = "SELECT name, CASE WHEN length(value) < 1048576 THEN value END FROM general_index WHERE name IN ($slots)"
            db.rawQuery(sql, batch.toTypedArray()).use { cursor ->
                while (cursor.moveToNext()) {
                    val key = cursor.getString(0)
                    val bytes = if (cursor.isNull(1)) db.readBlob("general_index", key) else cursor.getBlob(1)
                    if (bytes != null) visit(key, bytes)
                }
            }
        }
    }

    private fun SQLiteDatabase.writeGeneralIndex(changes: Map<String, String?>) {
        compileStatement("INSERT OR REPLACE INTO general_index VALUES (?, ?)").use { statement ->
            for ((key, value) in changes) {
                if (value == null) {
                    delete("general_index", "name = ?", arrayOf(key))
                } else {
                    statement.bindString(1, key)
                    statement.bindBlob(2, value.encodeToByteArray())
                    statement.executeInsert()
                }
            }
        }
    }

    fun bind(js: JsRuntimePort) {
        js.define("__bsStorage") {
            install(js, this)
            function("readGeneralIndex") { args ->
                runCatching { serialized { readGeneralIndex(Json.decodeFromString(args.single() as String)).toString() } }
                    .getOrNull()
            }
            function("scoreGeneralBlocks") { args ->
                runCatching {
                    serialized { scoreGeneralBlocks(args.single() as String, ::visitGeneralIndex) }
                }.getOrDefault("null")
            }
            function("readGeneralMessages") { args ->
                runCatching { serialized { generalStream.query(Json.parseToJsonElement(args.single() as String).jsonObject) } }
                    .getOrNull()
            }
            function("repairGeneralIndex") { args ->
                runCatching { serialized { generalStream.repair(Json.decodeFromString(args.single() as String)) } }
                    .isSuccess.toString()
            }
            function("prepareGeneralIndex") { args ->
                runCatching { serialized { generalStream.prepare(args.single() as String) } }.getOrNull()
            }
            function("writeGeneralIndex") { args ->
                runCatching {
                    val changes = Json.decodeFromString<Map<String, String?>>(args[0] as String)
                    serialized {
                        generalStream.commitIndex((args[1] as Number).toLong()) { writeGeneralIndex(changes) }
                    }
                }.getOrDefault("false")
            }
        }
    }

    override fun close() = helper.close()
}
