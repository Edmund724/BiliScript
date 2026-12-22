package com.biliscript.android

import android.content.Context
import android.content.ContextWrapper
import android.os.Bundle
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.nio.file.Files
import java.util.UUID
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class OcrTaskTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val assets = instrumentation.context.assets
    private val video by lazy { assets.open("R.mp4").use { it.readBytes() } }
    private val served = AtomicLong()
    private val clipKey = "bilibili|BV1mAam6tEL8|101"

    private fun Request.json(value: String) = reply(200, value.toByteArray())

    private fun Request.page(): Response {
        check(header("Cookie") == null && header("Authorization") == null)
        val range = checkNotNull(header("Range")).removePrefix("bytes=").split("-")
        val start = range.first().toInt()
        val end = minOf(video.lastIndex, range.last().toInt())
        served.addAndGet((end - start + 1).toLong())
        return reply(206, video.copyOfRange(start, end + 1), "Content-Range", "bytes $start-$end/${video.size}")
    }

    private fun Request.serve(): Response = when (url.host) {
        "api.bilibili.com" -> when (url.encodedPath) {
            "/x/frontend/finger/spi" -> json("""{"code":0,"data":{"b_3":"a","b_4":"b"}}""")
            "/x/tag/archive/tags" -> json("""{"code":0,"data":[]}""")
            "/x/web-interface/view" -> json("""
                {"code":0,"data":{"aid":42,"bvid":"BV1mAam6tEL8","title":"样片","owner":{"name":"作者"},
                "pages":[{"page":1,"cid":101,"duration":30}]}}
            """)
            "/x/player/wbi/v2", "/x/player/v2" -> json("""{"code":0,"data":{"subtitle":{"subtitles":[]}}}""")
            "/x/player/playurl" -> json("""
                {"code":0,"data":{"dash":{"video":[{"codecid":7,"height":720,
                "baseUrl":"https://upos-a.bilivideo.com/test.mp4"}]}}}
            """)
            else -> reply(404)
        }
        "www.modelscope.cn" -> reply(200, ByteArray(1))
        "huggingface.co" -> {
            val name = when {
                url.encodedPath.endsWith(".yml") -> "tiny.yml"
                "_det_" in url.encodedPath -> "det.onnx"
                else -> "tiny.onnx"
            }
            reply(200, assets.open(name).use { it.readBytes() })
        }
        "upos-a.bilivideo.com" -> page()
        else -> error("非预期网络请求")
    }

    private fun report(text: String) {
        instrumentation.sendStatus(2, Bundle().apply { putString("ocrEval", text) })
    }

    private fun normalize(text: String) = text.replace(Regex("[^一-鿿a-zA-Z0-9]"), "")

    private fun exercise(verify: suspend (ReaderHost) -> Unit) = runBlocking {
        val root = Files.createTempDirectory(instrumentation.targetContext.cacheDir.toPath(), "ocr-test").toFile()
        val context = object : ContextWrapper(instrumentation.targetContext) {
            override fun getApplicationContext(): Context = this
            override fun getNoBackupFilesDir(): File = root
        }
        val database = "ocr-${UUID.randomUUID()}.db"
        val client = OkHttpClient.Builder().addInterceptor { it.request().serve() }.build()
        val host = ReaderHost(context, NativeStorage(context, database), NativeHttp(client))
        try {
            assertEquals(clipKey, host.open("BV1mAam6tEL8").clipKey)
            verify(host)
        } finally {
            host.close()
            context.deleteDatabase(database)
            root.deleteRecursively()
        }
    }

    private suspend fun ReaderHost.runOcr(onBatch: suspend (Long) -> Unit) = coroutineScope {
        val terminal = async(start = CoroutineStart.UNDISPATCHED) {
            withTimeout(300_000) {
                subscribe(clipKey).first { event ->
                    val payload = JSONObject(event.json)
                    if (event.type == "progress" && payload.optDouble("fraction") > 0) {
                        val bytes = served.get()
                        report(payload.getString("message") + " bytes=" + bytes)
                        onBatch(bytes)
                    }
                    event.type in setOf("ocr-ready", "cancelled", "failed")
                }
            }
        }
        dispatch("startTask", JSONArray().put(JSONObject()
            .put("kind", "ocr").put("clipKey", clipKey).put("requestId", "video")))
        terminal.await()
    }

    @Test
    fun cancellingDuringInferenceDoesNotPublishPartialSubtitles() = exercise { host ->
        val result = host.runOcr {
            host.dispatch("cancelTask", JSONArray().put(JSONObject()
                .put("clipKey", clipKey).put("requestId", "video")))
        }
        assertEquals(result.json.take(300), "cancelled", result.type)
        val reopened = JSONObject(host.open("BV1mAam6tEL8").json).getJSONObject("snapshot")
        assertTrue(reopened.getBoolean("asrEligible"))
        assertEquals(0, reopened.getJSONArray("activeTasks").length())
        assertEquals(0, reopened.getJSONObject("clip").getJSONArray("subtitleBody").length())
    }

    @Test
    fun readsVideoProgressivelyAndRestoresRecognizedTrack() = exercise { host ->
        val samples = mutableListOf<Long>()
        val result = host.runOcr { samples.add(it) }
        assertEquals(result.json.take(300), "ocr-ready", result.type)
        assertTrue(samples.first() in 1L until video.size.toLong())
        val subtitles = JSONObject(result.json).getJSONObject("subtitles")
        val id = subtitles.getString("trackId")
        assertEquals("ocr-pp-ocrv6-tiny", id)
        val body = subtitles.getJSONArray("body")
        val lines = List(body.length()) { body.getJSONObject(it) }
        val expected = assets.open("truth.tsv").bufferedReader().useLines { rows ->
            rows.filter { it.startsWith("P\t") }.map { normalize(it.substringAfterLast('\t')) }.toList()
        }
        val actual = lines.map { normalize(it.getString("content")) }
        val hits = expected.count { it in actual }
        report("matched=$hits/${expected.size} body=$body")
        assertTrue("匹配不足，$actual", hits >= 17)
        assertTrue(lines.all { it.getDouble("from") < it.getDouble("to") })
        assertTrue(lines.zipWithNext().all { (a, b) -> a.getDouble("to") <= b.getDouble("from") })
        assertEquals(body.toString(), JSONObject(host.loadSubtitles(clipKey, id)).getJSONArray("body").toString())
        val reopened = JSONObject(host.open("BV1mAam6tEL8").json).getJSONObject("snapshot").getJSONObject("clip")
        assertEquals(id, reopened.getString("selectedSubtitleId"))
        assertEquals(body.toString(), reopened.getJSONArray("subtitleBody").toString())
        assertTrue(runCatching { host.loadSubtitles(clipKey, "asr") }.isFailure)
    }
}
