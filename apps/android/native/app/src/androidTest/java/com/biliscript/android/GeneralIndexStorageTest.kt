package com.biliscript.android

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.os.Bundle
import android.os.SystemClock
import android.system.Os
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.DataInputStream
import java.util.UUID
import java.util.zip.GZIPInputStream

@RunWith(AndroidJUnit4::class)
class GeneralIndexStorageTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext

    private fun DataInputStream.field(size: Int): ByteArray {
        require(size in 1..(16 * 1024 * 1024))
        return ByteArray(size).also { readFully(it) }
    }

    private fun load(db: SQLiteDatabase, label: String): Long {
        val asset = instrumentation.context.assets.open("general-index/$label.bin")
        return DataInputStream(GZIPInputStream(asset).buffered()).use { input ->
            var count = 0L
            db.inWrite {
                compileStatement("INSERT INTO general_index VALUES (?,?)").use { statement ->
                    while (true) {
                        val size = input.readInt()
                        if (size == 0) break
                        statement.bindString(1, input.field(size).decodeToString())
                        statement.bindBlob(2, input.field(input.readInt()))
                        statement.executeInsert()
                        count++
                    }
                }
            }
            assertEquals(-1, input.read())
            count
        }
    }

    private fun measure(label: String) {
        val name = "index-benchmark-${UUID.randomUUID()}.db"
        val file = context.getDatabasePath(name)
        fun open() = context.openOrCreateDatabase(name, Context.MODE_PRIVATE, null)
        try {
            open().use { GeneralStreamSql.create(it) }
            val emptyBytes = Os.stat(file.path).st_blocks * 512
            val start = SystemClock.elapsedRealtime()
            val rows = open().use { load(it, label) }
            val importMs = SystemClock.elapsedRealtime() - start
            val report = JSONObject().put("label", label).put("rows", rows).put("importMs", importMs)
            open().use { db ->
                fun scalar(sql: String) = db.compileStatement(sql).use { it.simpleQueryForLong() }
                assertEquals(rows, scalar("SELECT count(*) FROM general_index"))
                val meta = db.readBlob("general_index", "meta")
                assertEquals(label.substringAfter('-').toInt(), JSONObject(checkNotNull(meta).decodeToString()).getInt("count"))
                report.put("valueBytes", scalar("SELECT sum(length(value)) FROM general_index"))
                    .put("pageSize", scalar("PRAGMA page_size"))
            }
            report.put("emptyBytes", emptyBytes).put("fileBytes", file.length())
                .put("allocatedBytes", Os.stat(file.path).st_blocks * 512)
            instrumentation.sendStatus(2, Bundle().apply { putString("generalIndexProbe", report.toString()) })
        } finally {
            context.deleteDatabase(name)
        }
    }

    @Test
    fun compareIndexSnapshots() {
        assumeTrue(InstrumentationRegistry.getArguments().getString("generalIndexProbe") == "true")
        measure("before-10000")
        measure("after-10000")
        measure("before-50000")
        measure("after-50000")
        measure("before-100000")
        measure("after-100000")
    }
}
