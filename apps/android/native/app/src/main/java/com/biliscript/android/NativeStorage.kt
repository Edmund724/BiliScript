package com.biliscript.android

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteDoneException
import android.database.sqlite.SQLiteOpenHelper
import android.os.ParcelFileDescriptor
import com.dokar.quickjs.QuickJs
import com.dokar.quickjs.binding.define
import org.json.JSONArray
import org.json.JSONObject
import java.io.Closeable
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

internal class NativeStorage(
    context: Context,
    databaseName: String = "biliscript.db"
) : Closeable {
    private val cacheLock = ReentrantLock()
    private val activeClips = mutableMapOf<QuickJs, MutableList<String>>()
    private val keystore = StorageKeystore(databaseName)
    private val helper = object : SQLiteOpenHelper(context.applicationContext, databaseName, null, 1) {
        override fun onCreate(db: SQLiteDatabase) {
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
            error("存储版本不兼容，请更新应用。")
        }
    }

    private val db get() = helper.writableDatabase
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
        readBlob("credentials", key)?.let { keystore.decrypt("credentials:$key", it) }

    fun deleteCredential(key: String) {
        db.delete("credentials", "name = ?", arrayOf(key))
    }

    fun getCacheTotalBytes(): Long =
        db.compileStatement("SELECT COALESCE(SUM(bytes), 0) FROM cache").use { it.simpleQueryForLong() }

    fun readCacheEntry(key: String): String? = readBlob("cache", key)?.decodeToString()

    fun removeCacheEntry(key: String) {
        cacheLock.withLock { db.delete("cache", "name = ?", arrayOf(key)) }
    }

    fun clearCache() {
        cacheLock.withLock { db.delete("cache", null, null) }
    }

    private fun readBlob(table: String, key: String): ByteArray? {
        // 单条字幕或会话可能超过 CursorWindow 的容量。
        db.compileStatement("SELECT value FROM $table WHERE name = ?").use { statement ->
            statement.bindString(1, key)
            val descriptor = try {
                statement.simpleQueryForBlobFileDescriptor()
            } catch (_: SQLiteDoneException) {
                return null
            }
            return ParcelFileDescriptor.AutoCloseInputStream(checkNotNull(descriptor)).use { it.readBytes() }
        }
    }

    private inline fun transaction(block: SQLiteDatabase.() -> Unit) {
        val database = db
        database.beginTransaction()
        try {
            database.block()
            database.setTransactionSuccessful()
        } finally {
            database.endTransaction()
        }
    }

    private fun write(scope: String, rows: JSONArray, evicted: JSONArray) = transaction {
        val target = table(scope)
        for (index in 0 until rows.length()) {
            val row = rows.getJSONObject(index)
            val name = row.getString("key")
            val json = row.getString("json")
            val value = when (scope) {
                "local" -> keystore.encrypt("local:$name", cleanLocalValue(name, json))
                else -> json.toByteArray()
            }
            if (scope == "cache") {
                execSQL(
                    "INSERT OR REPLACE INTO cache VALUES (?, ?, ?, ?, ?, ?, ?)",
                    arrayOf(
                        name, value, row.getString("family"), row.getString("clipKey"),
                        row.getLong("bytes"), row.getLong("updatedAtMs"), row.getLong("lastUsedAtMs")
                    )
                )
            } else {
                execSQL("INSERT OR REPLACE INTO $target VALUES (?, ?)", arrayOf(name, value))
            }
        }
        deleteKeys("cache", evicted)
    }

    private fun SQLiteDatabase.deleteKeys(table: String, keys: JSONArray) {
        for (index in 0 until keys.length()) {
            delete(table, "name = ?", arrayOf(keys.getString(index)))
        }
    }

    // 原生绑定抛异常会中断整次 QuickJS 求值，交给 JS 调用方决定是否允许缓存失败。
    private inline fun mutationError(commit: () -> Unit): String? = try {
        commit()
        null
    } catch (_: Exception) {
        "本机存储更新失败，请检查设备存储空间和系统密钥状态。"
    }

    private fun listMetadata(): JSONArray {
        val result = JSONArray()
        db.rawQuery("SELECT name, family, clipKey, bytes, updatedAtMs, lastUsedAtMs FROM cache", null)
            .use { cursor ->
                while (cursor.moveToNext()) {
                    result.put(
                        JSONObject().put("key", cursor.getString(0))
                            .put("family", cursor.getString(1))
                            .put("clipKey", cursor.getString(2))
                            .put("bytes", cursor.getLong(3))
                            .put("updatedAtMs", cursor.getLong(4))
                            .put("lastUsedAtMs", cursor.getLong(5))
                    )
                }
            }
        return result
    }

    fun unbind(js: QuickJs) {
        cacheLock.withLock { activeClips.remove(js) }
    }

    fun bind(js: QuickJs) {
        js.define("__bsStorage") {
            function("lockCache") { cacheLock.lock() }
            function("unlockCache") { cacheLock.unlock() }
            function("acquireClip") { args ->
                cacheLock.withLock { activeClips.getOrPut(js) { mutableListOf() } += args[0] as String }
            }
            function("releaseClip") { args ->
                cacheLock.withLock { activeClips.getValue(js).remove(args[0] as String) }
            }
            function("activeClips") {
                cacheLock.withLock { JSONArray(activeClips.values.flatten()).toString() }
            }
            function("read") { args ->
                val scope = args[0] as String
                val name = args[1] as String
                readBlob(table(scope), name)?.let { bytes ->
                    if (scope == "local") keystore.decrypt("local:$name", bytes) else bytes.decodeToString()
                }
            }
            function("write") { args ->
                mutationError {
                    write(args[0] as String, JSONArray(args[1] as String), JSONArray(args[2] as String))
                }
            }
            function("remove") { args ->
                mutationError { transaction { deleteKeys(table(args[0] as String), JSONArray(args[1] as String)) } }
            }
            function("keys") { args ->
                val result = JSONArray()
                db.rawQuery("SELECT name FROM ${table(args[0] as String)} ORDER BY name", null).use {
                    while (it.moveToNext()) result.put(it.getString(0))
                }
                result.toString()
            }
            function("touch") { args ->
                db.execSQL(
                    "UPDATE cache SET lastUsedAtMs = MAX(lastUsedAtMs, ?) WHERE name = ?",
                    arrayOf<Any>((args[1] as Number).toLong(), args[0] as String)
                )
            }
            function("metadata") { listMetadata().toString() }
            function("totalBytes") { getCacheTotalBytes().toDouble() }
        }
    }

    override fun close() = helper.close()
}
