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
import org.junit.Assert.assertTrue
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

    private suspend fun CoreRuntime.installProbe(script: String, initialToken: Long) = JSONArray(evaluate("""
        (() => {
            $script
            const probe = generalIndexProbe;
            let token = $initialToken;
            let reads = 0, keys = 0, calls = 0, failures = 0;
            const read = async names => {
                reads++;
                keys += names.length;
                const result = __bsStorage.readGeneralIndex(JSON.stringify(names));
                if (!result) throw new Error("无法读取测试索引。");
                return JSON.parse(result);
            };
            const write = async changes => {
                const result = __bsStorage.writeGeneralIndex(JSON.stringify(changes), token);
                if (result !== "true") throw new Error("无法提交索引变更：" + result);
                token++;
            };
            const score = request => {
                calls++;
                const result = JSON.parse(__bsStorage.scoreGeneralBlocks(JSON.stringify(request)));
                if (Array.isArray(result)) return result;
                failures++;
            };
            globalThis.runIndexProbe = async (i, native) => {
                reads = keys = calls = failures = 0;
                const hits = await probe.run(read, i, native ? score : undefined);
                if (failures) throw new Error("原生评分失败次数：" + failures);
                return JSON.stringify({hits, reads, keys, calls});
            };
            globalThis.changeIndex = async kind => {
                await probe.change(read, write, kind, false);
                return "";
            };
            globalThis.verifyAndRestore = async (kind, native) => {
                failures = 0;
                await probe.verify(read, kind, false);
                if (native) await probe.verify(read, kind, false, score);
                await probe.change(read, write, kind, true);
                await probe.verify(read, kind, true);
                if (native) await probe.verify(read, kind, true, score);
                if (failures) throw new Error("变更后原生评分失败次数：" + failures);
                return "";
            };
            return JSON.stringify(probe.cases);
        })()
    """.trimIndent()))

    private suspend fun CoreRuntime.sample(command: String, restore: String? = null): JSONObject {
        val samples = List(11) {
            val start = SystemClock.elapsedRealtimeNanos()
            evaluate(command)
            val ms = (SystemClock.elapsedRealtimeNanos() - start) / 1e6
            if (restore != null) evaluate(restore)
            ms
        }.drop(2)
        return JSONObject().put("samplesMs", JSONArray(samples)).put("ms", samples.sorted()[samples.size / 2])
    }

    private suspend fun CoreRuntime.checkQueries(
        cases: JSONArray, useNative: Boolean, report: JSONObject?
    ): Int {
        val timings = JSONObject()
        var recalled = 0
        var calls = 0
        for (i in 0 until cases.length()) {
            val probe = cases.getJSONObject(i)
            val command = "runIndexProbe($i, $useNative)"
            val result = JSONObject(evaluate(command))
            calls += result.getInt("calls")
            val hits = result.getJSONArray("hits")
            val target = probe.getString("targetId")
            if ((0 until hits.length()).any { hits.getJSONObject(it).getString("msgId") == target }) recalled++
            val kind = probe.getString("kind")
            if (report == null || timings.has(kind)) continue
            timings.put(kind, sample(command).put("query", probe.getString("query"))
                .put("reads", result.getInt("reads")).put("keys", result.getInt("keys"))
                .put("scoreCalls", result.getInt("calls")))
        }
        assertEquals(cases.length(), recalled)
        if (useNative && report != null) assertTrue(timings.getJSONObject("mixed").getInt("scoreCalls") > 0)
        report?.put("metrics", timings)?.put("exact", cases.length())?.put("recalled", recalled)?.put("scoreCalls", calls)
        return recalled
    }

    private fun query(storage: NativeStorage, snapshot: Snapshot, token: Long, report: JSONObject): Unit = runBlocking {
        val runtime = CoreRuntime(context, storage)
        try {
            val cases = runtime.installProbe(snapshot.script, token)
            assertEquals(24, cases.length())
            runtime.checkQueries(cases, false, report)
            val native = report.getString("label").startsWith("after-") &&
                runtime.evaluate("typeof __bsStorage.scoreGeneralBlocks") == "function"
            if (native) {
                val comparison = JSONObject()
                runtime.checkQueries(cases, true, comparison)
                report.put("native", comparison)
            }
            val mutations = JSONObject()
            for (kind in listOf("append", "edit", "delete")) {
                mutations.put(kind, runtime.sample("changeIndex('$kind')", "verifyAndRestore('$kind', $native)"))
            }
            report.put("mutations", mutations).put("restored", runtime.checkQueries(cases, false, null))
            if (native) report.getJSONObject("native").put("restored", runtime.checkQueries(cases, true, null))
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
            val snapshot = open().use { load(it, label) }
            val importMs = SystemClock.elapsedRealtime() - start
            val report = JSONObject().put("label", label).put("rows", snapshot.rows).put("importMs", importMs)
            val token = open().use { db ->
                fun scalar(sql: String) = db.compileStatement(sql).use { it.simpleQueryForLong() }
                assertEquals(snapshot.rows, scalar("SELECT count(*) FROM general_index"))
                val meta = db.readBlob("general_index", "meta")
                assertEquals(label.substringAfter('-').toInt(), JSONObject(checkNotNull(meta).decodeToString()).getInt("count"))
                report.put("valueBytes", scalar("SELECT sum(length(value)) FROM general_index"))
                    .put("pageSize", scalar("PRAGMA page_size"))
                scalar("SELECT token FROM general_state")
            }
            report.put("emptyBytes", emptyBytes).put("fileBytes", file.length())
                .put("allocatedBytes", Os.stat(file.path).st_blocks * 512)
            NativeStorage(context, name).use { query(it, snapshot, token, report) }
            instrumentation.sendStatus(2, Bundle().apply { putString("generalIndexProbe", report.toString()) })
        } finally {
            context.deleteDatabase(name)
        }
    }

    @Test
    fun compareIndexSnapshots() {
        val selection = InstrumentationRegistry.getArguments().getString("generalIndexProbe")
        assumeTrue(selection != null)
        measureSelected(checkNotNull(selection))
    }

    private fun measureSelected(selection: String) {
        val labels = listOf(10000, 50000, 100000).flatMap { listOf("before-$it", "after-$it") }
        if (selection == "true") return labels.forEach(::measure)
        require(selection in labels) { "未知通用索引快照：$selection" }
        measure(selection)
    }
}
