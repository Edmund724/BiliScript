package com.biliscript.android

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.os.Bundle
import android.os.SystemClock
import android.system.Os
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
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

    private data class Snapshot(val rows: Long, val script: String)

    private fun load(db: SQLiteDatabase, label: String): Snapshot {
        val asset = instrumentation.context.assets.open("general-index/$label.bin")
        return DataInputStream(GZIPInputStream(asset).buffered()).use { input ->
            val script = input.field(input.readInt()).decodeToString()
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
            Snapshot(count, script)
        }
    }

    private fun query(storage: NativeStorage, script: String, report: JSONObject) = runBlocking {
        val runtime = CoreRuntime(context, storage)
        try {
            val cases = JSONArray(runtime.evaluate("""
                (() => {
                    $script
                    globalThis.readIndex = async keys => {
                        const result = __bsStorage.readGeneralIndex(JSON.stringify(keys));
                        if (!result) throw new Error("无法读取测试索引。");
                        return JSON.parse(result);
                    };
                    return JSON.stringify(generalIndexProbe.cases);
                })()
            """.trimIndent()))
            assertEquals(24, cases.length())
            val timings = JSONObject()
            var recalled = 0
            for (i in 0 until cases.length()) {
                val probe = cases.getJSONObject(i)
                val command = "generalIndexProbe.run(readIndex, $i).then(JSON.stringify)"
                val hits = JSONArray(runtime.evaluate(command))
                val target = probe.getString("targetId")
                if ((0 until hits.length()).any { hits.getJSONObject(it).getString("msgId") == target }) recalled++
                val kind = probe.getString("kind")
                if (timings.has(kind)) continue
                repeat(2) { runtime.evaluate(command) }
                val samples = List(9) {
                    val start = SystemClock.elapsedRealtimeNanos()
                    runtime.evaluate(command)
                    (SystemClock.elapsedRealtimeNanos() - start) / 1e6
                }
                timings.put(kind, JSONObject().put("query", probe.getString("query"))
                    .put("samplesMs", JSONArray(samples)).put("ms", samples.sorted()[samples.size / 2]))
            }
            assertEquals(cases.length(), recalled)
            report.put("metrics", timings).put("exact", cases.length()).put("recalled", recalled)
        } finally {
            runtime.close()
        }
    }

    private fun measure(label: String) {
        val name = "index-benchmark-${UUID.randomUUID()}.db"
        val file = context.getDatabasePath(name)
        fun open() = context.openOrCreateDatabase(name, Context.MODE_PRIVATE, null)
        try {
            NativeStorage(context, name).use { it.getCacheTotalBytes() }
            val emptyBytes = Os.stat(file.path).st_blocks * 512
            val start = SystemClock.elapsedRealtime()
            val (rows, script) = open().use { load(it, label) }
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
            NativeStorage(context, name).use { query(it, script, report) }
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
