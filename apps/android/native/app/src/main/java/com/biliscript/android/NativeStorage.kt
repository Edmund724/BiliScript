package com.biliscript.android

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteDoneException
import android.database.sqlite.SQLiteOpenHelper
import android.os.ParcelFileDescriptor
import com.biliscript.mobile.core.JsRuntimePort
import com.biliscript.mobile.reader.CacheMetadata
import com.biliscript.mobile.reader.LocalRecord
import com.biliscript.mobile.reader.MobileStorage
import java.io.Closeable
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

internal class NativeStorage(
    context: Context,
    databaseName: String = "biliscript.db"
) : MobileStorage(), Closeable {
    private val cacheLock = ReentrantLock()
    override fun <T> serialized(action: () -> T): T = cacheLock.withLock(action)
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

    override fun getCacheTotalBytes(): Long =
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

    override fun read(scope: String, key: String) = readBlob(table(scope), key)?.let { bytes ->
        if (scope == "local") keystore.decrypt("local:$key", bytes) else bytes.decodeToString()
    }

    override fun contains(scope: String, key: String) =
        db.rawQuery("SELECT 1 FROM ${table(scope)} WHERE name = ?", arrayOf(key)).use { it.moveToFirst() }

    override fun keys(scope: String) = buildList {
        db.rawQuery("SELECT name FROM ${table(scope)} ORDER BY name", null).use {
            while (it.moveToNext()) add(it.getString(0))
        }
    }

    override fun commit(scope: String, rows: List<LocalRecord>, evicted: List<String>) = transaction {
        val target = table(scope)
        for ((name, json, cache) in rows) {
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
        deleteKeys("cache", evicted)
    }

    override fun remove(scope: String, keys: List<String>) = transaction { deleteKeys(table(scope), keys) }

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

    fun bind(js: JsRuntimePort) {
        js.define("__bsStorage") {
            install(js, this)
        }
    }

    override fun close() = helper.close()
}
