package com.biliscript.android

import android.os.Process
import android.util.Base64
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.IOException
import java.net.Proxy
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.KeyStore
import java.util.UUID
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.Call
import okhttp3.EventListener
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okio.Buffer
import okio.ByteString.Companion.encodeUtf8
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

private const val VIDEO = "BV1mAam6tEL8"
private const val OTHER_VIDEO = "BV1mAam6tEL9"
private const val CLIP = "bilibili|$VIDEO|101"
private const val REQUEST = "transcribe"

internal class AsrServer : EventListener() {
    val downloads = ConcurrentLinkedQueue<String>()
    val uploads = ConcurrentLinkedQueue<Double>()
    val playRequests = AtomicInteger()
    val paused = CompletableDeferred<Call>()
    val opening = CompletableDeferred<Unit>()
    val resumeOpen = CountDownLatch(1)
    private val cancelled = CountDownLatch(1)
    private val sequence = AtomicInteger()
    private val senseVoiceUploads = CountDownLatch(8)
    var pauseHost: String? = null
    val requestsBeforePause = AtomicInteger()
    var seconds = 3
    var sampleRate = 48_000
    var denyUpload = false
    var subtitleData = """{"subtitle":{"subtitles":[]}}"""
    val client = OkHttpClient.Builder().proxy(Proxy.NO_PROXY).eventListener(this).addInterceptor {
        if (it.request().url.host == pauseHost && requestsBeforePause.getAndDecrement() <= 0) {
            paused.complete(it.call())
            cancelled.await(30, TimeUnit.SECONDS)
            throw IOException("测试请求已中断")
        }
        it.request().serve()
    }.build()

    override fun canceled(call: Call) {
        if (call.request().url.host == pauseHost) cancelled.countDown()
    }

    private fun Request.json(text: String) = reply(200, text.toByteArray())

    private fun Request.serve(): Response = when (url.host) {
        "api.bilibili.com" -> when (url.encodedPath) {
            "/x/frontend/finger/spi" -> json("""{"code":0,"data":{"b_3":"fixture3","b_4":"fixture4"}}""")
            "/x/tag/archive/tags" -> json("""{"code":0,"data":[]}""")
            "/x/web-interface/view" -> if (url.queryParameter("bvid") == OTHER_VIDEO) {
                opening.complete(Unit)
                check(resumeOpen.await(30, TimeUnit.SECONDS))
                json("""
                    {"code":0,"data":{"aid":43,"bvid":"$OTHER_VIDEO","title":"下一段","owner":{"name":"作者"},
                      "pages":[{"page":1,"cid":102,"duration":60}]}}
                """)
            } else json("""
                {"code":0,"data":{"aid":42,"bvid":"$VIDEO","title":"长音轨","owner":{"name":"作者"},
                  "pages":[{"page":1,"cid":101,"duration":$seconds}]}}
            """)
            "/x/player/wbi/v2", "/x/player/v2" -> json("""{"code":0,"data":$subtitleData}""")
            "/x/player/playurl" -> {
                playRequests.incrementAndGet()
                json("""
                  {"code":0,"data":{"dash":{"audio":[
                    {"id":30280,"bandwidth":192000,"baseUrl":"https://upos-a.bilivideo.com/high"},
                    {"id":30216,"bandwidth":64000,"baseUrl":"https://peer.mcdn.bilivideo.cn/peer",
                     "backupUrl":["https://upos-a.bilivideo.com/denied","https://upos-b.bilivideo.com/low.m4s"]}]}}}
                """)
            }
            else -> reply(404)
        }
        "aisubtitle.hdslb.com" -> json("""{"body":[{"from":0,"to":3,"content":"原生字幕"}]}""")
        "member.bilibili.com" -> {
            check(header("Cookie") == null && header("Authorization") == null)
            when (url.encodedPath) {
                "/x/bcut/rubick-interface/resource/create" -> json("""
                    {"code":0,"data":{"resource_id":"r","upload_id":"u","in_boss_key":"audio",
                    "per_size":5242880,"upload_urls":["http://jssz-boss.biliapi.net/rubick/part"]}}
                """)
                "/x/bcut/rubick-interface/resource/create/complete" -> {
                    val form = Buffer().also { checkNotNull(body).writeTo(it) }.readUtf8()
                    check(form.contains("etags=uploaded"))
                    json("""{"code":0,"data":{"download_url":"https://jssz-boss.bilibili.co/rubick/audio"}}""")
                }
                "/x/bcut/rubick-interface/task" -> json("""{"code":0,"data":{"task_id":"task"}}""")
                "/x/bcut/rubick-interface/task/result" -> {
                    check(url.queryParameter("task_id") == "task")
                    val result = """{"utterances":[{"start_time":250,"end_time":2800,"transcript":"必剪字幕"}]}"""
                    json("""{"code":0,"data":{"state":4,"result":${JSONObject.quote(result)}}}""")
                }
                else -> reply(404)
            }
        }
        "jssz-boss.biliapi.net" -> {
            check(url.isHttps && method == "PUT" && header("Cookie") == null && header("Authorization") == null)
            check(Buffer().also { checkNotNull(body).writeTo(it) }.readUtf8(4) == "RIFF")
            reply(200, headers = arrayOf("ETag", "uploaded"))
        }
        "api.siliconflow.cn" -> {
            senseVoiceUploads.countDown()
            if (senseVoiceUploads.await(30, TimeUnit.SECONDS)) transcribe() else reply(400)
        }
        "asr.cloud.tencent.com", "api.groq.com", "openrouter.ai" -> transcribe()
        else -> {
            downloads += url.encodedPath
            when (url.encodedPath) {
                "/low.m4s" -> reply(200, aacFixture(sampleRate, seconds))
                else -> reply(403)
            }
        }
    }

    private fun Request.transcribe(): Response {
        check(header("Cookie") == null)
        if (url.host == "api.groq.com") check(header("Authorization") == "Bearer test-only")
        val body = Buffer().also { checkNotNull(this.body).writeTo(it) }
        if (url.host == "asr.cloud.tencent.com" && body.size > 5 * 1024 * 1024) return reply(413)
        if (url.host == "api.groq.com" && body.size > 25 * 1024 * 1024) return reply(413)
        val wav = when (url.host) {
            "openrouter.ai" -> {
                val input = JSONObject(body.readUtf8()).getJSONObject("input_audio")
                Buffer().write(Base64.decode(input.getString("data"), Base64.DEFAULT))
            }
            "api.groq.com", "api.siliconflow.cn" -> body.apply { skip(indexOf("RIFF".encodeUtf8())) }
            else -> body
        }
        val header = wav.readByteArray(44)
        val data = ByteBuffer.wrap(header).order(ByteOrder.LITTLE_ENDIAN)
        val size = data.getInt(40)
        if (String(header, 0, 4) != "RIFF" || String(header, 8, 8) != "WAVEfmt " ||
            data.getShort(20).toInt() != 1 || data.getShort(22).toInt() != 1 ||
            data.getInt(24) != 16_000 || data.getShort(34).toInt() != 16 ||
            String(header, 36, 4) != "data" || size <= 0 || size % 2 != 0 ||
            size > wav.size || data.getInt(4) != size + 36
        ) return reply(415)
        val duration = size / 32_000.0
        uploads += duration
        if (denyUpload) return reply(401, """{"error":{"message":"private-response test-only"}}""".toByteArray())
        val text = "语音片段" + sequence.incrementAndGet()
        return when (url.host) {
            "asr.cloud.tencent.com" -> json("""
                {"code":0,"flash_result":[{"channel_id":0,"sentence_list":[
                  {"start_time":250,"end_time":${(duration * 1000).toInt()},"text":"$text"}]}]}
            """)
            "api.groq.com" -> json("""{"text":"$text","segments":[{"start":0.25,"end":$duration,"text":"$text"}]}""")
            else -> json("""{"text":"$text"}""")
        }
    }
}

internal suspend fun ReaderHost.configureAsr() {
    val tencent = JSONObject().put("appId", "12345").put("secretId", "test-id").put("secretKey", "test-only")
    val providers = JSONArray("""
        [
          {"id":"tencent","presetId":"tencent-asr","model":"16k_zh","apiKey":${JSONObject.quote(tencent.toString())}},
          {"id":"groq","presetId":"groq-whisper","model":"whisper-large-v3","apiKey":"test-only"},
          {"id":"router","presetId":"openrouter-asr","supportsTimestamps":false,"apiKey":"test-only"},
          {"id":"sensevoice","presetId":"siliconflow-sensevoice","model":"FunAudioLLM/SenseVoiceSmall","apiKey":"test-only"}
        ]
    """)
    dispatch("saveProviders", JSONArray().put("asr").put(providers))
    dispatch("saveSettings", JSONArray().put(JSONObject().put("activeAsrProviderId", "groq")))
}

@RunWith(AndroidJUnit4::class)
class AsrTaskTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val server = AsrServer()
    private val database = "asr-${UUID.randomUUID()}.db"
    private val storage = NativeStorage(context, database)

    private fun exercise(verify: suspend ReaderHost.() -> Unit) = runBlocking {
        val reader = ReaderHost(context, storage, NativeHttp(server.client))
        try {
            reader.configureAsr()
            withTimeout(240_000) { reader.verify() }
        } finally {
            reader.close()
            disposeDatabase(database)
        }
    }

    private fun disposeDatabase(name: String) {
        context.deleteDatabase(name)
        KeyStore.getInstance("AndroidKeyStore").apply {
            load(null)
            if (containsAlias(name)) deleteEntry(name)
        }
    }

    private suspend fun ReaderHost.start(provider: String?, requestId: String = REQUEST) = dispatch("startTask", JSONArray().put(JSONObject()
        .put("resumeAt", state.value?.snapshotModel?.asrRecovery?.updatedAt)
        .put("kind", "asr").put("providerId", provider).put("clipKey", CLIP).put("requestId", requestId)))

    private suspend fun ReaderHost.cancel(clipKey: String, requestId: String) = dispatch("cancelTask",
        JSONArray().put(JSONObject().put("clipKey", clipKey).put("requestId", requestId)))

    // 仪器进程结束会同时终止宿主。跨进程复用同一独立数据库，验证未执行 finally 的路径。
    @Test
    fun processRestartProbe() = runBlocking {
        val args = InstrumentationRegistry.getArguments()
        val stage = args.getString("asrProcess")
        assumeTrue(stage != null)
        val name = "asr-probe-${UUID.fromString(args.getString("probeId"))}.db"
        server.seconds = 601
        runProcessProbe(name, requireNotNull(stage))
    }

    private suspend fun runProcessProbe(name: String, stage: String) {
        require(stage in setOf("interrupt", "interruptAgain", "resume", "resumeAgain"))
        if (stage == "interrupt") check(!context.getDatabasePath(name).exists())
        val reader = ReaderHost(context, NativeStorage(context, name), NativeHttp(server.client))
        var leaveRunning = false
        try {
            withTimeout(90_000) {
                when (stage) {
                    "interrupt", "interruptAgain" -> {
                        if (stage == "interrupt") reader.configureAsr()
                        reader.pauseAfterUpload(
                            "tencent", "asr.cloud.tencent.com", Process.myPid().toString(),
                            completedChunks = if (stage == "interrupt") 1 else 2
                        )
                    }
                    "resume" -> reader.verifyProcessRestart(1)
                    "resumeAgain" -> reader.verifyProcessRestart(2)
                }
            }
            leaveRunning = stage == "interrupt" || stage == "interruptAgain"
        } finally {
            if (!leaveRunning) {
                reader.close()
                disposeDatabase(name)
            }
        }
    }

    private suspend fun ReaderHost.verifyProcessRestart(expectedChunks: Int) = coroutineScope {
        val stale = JSONObject(checkNotNull(storage.readCacheEntry("asr-preview:$CLIP")))
        assertNotEquals(Process.myPid().toString(), stale.getString("requestId"))
        val completed = stale.getJSONObject("preview").getDouble("coveredDurationSec")
        assertTrue(completed > 0)
        // 预览限频落盘，连续中断时可能落后于已完成分片。腾讯夹具的每条响应覆盖到该片末尾。
        val chunks = storage.metadata().filter { it.family == "asr-chunk" && it.clipKey == CLIP }
        assertEquals(expectedChunks, chunks.size)
        val savedSeconds = chunks.sumOf {
            JSONObject(checkNotNull(storage.readCacheEntry(it.key)))
                .getJSONArray("segments").getJSONObject(0).getDouble("end")
        }
        val snapshot = open(VIDEO).payload.getJSONObject("snapshot")
        assertEquals(0, snapshot.getJSONArray("activeTasks").length())
        assertEquals(expectedChunks, snapshot.getJSONObject("asrRecovery").getInt("completed"))
        assertTrue(snapshot.getBoolean("asrEligible"))
        assertEquals(0, server.playRequests.get())
        val terminal = async(start = CoroutineStart.UNDISPATCHED) {
            events.first { it.requestId == REQUEST && it.type != "progress" }
        }
        start("tencent")
        assertEquals("asr-ready", terminal.await().type)
        if (expectedChunks == 1) assertEquals(601.6, completed + server.uploads.sum(), 0.001)
        assertEquals(601.6, savedSeconds + server.uploads.sum(), 0.001)
        val body = JSONObject(loadSubtitles(CLIP)).getJSONArray("body")
        assertEquals(0.25, body.getJSONObject(0).getDouble("from"), 0.001)
        assertEquals(601.6, body.getJSONObject(body.length() - 1).getDouble("to"), 0.002)
    }

    private suspend fun ReaderHost.runTask(
        provider: String?,
        during: suspend ReaderHost.() -> Unit = {}
    ) = coroutineScope {
        val initial = open(VIDEO)
        assertEquals(CLIP, initial.clipKey)
        assertTrue(JSONObject(initial.json).getJSONObject("snapshot").getBoolean("asrEligible"))
        val previews = mutableListOf<JSONObject>()
        val terminal = async(start = CoroutineStart.UNDISPATCHED) {
            subscribe(CLIP).first { event ->
                val payload = JSONObject(event.json)
                if (event.type != "snapshot") assertEquals(REQUEST, payload.getString("requestId"))
                payload.optJSONObject("preview")?.let {
                    assertEquals("progress", event.type)
                    assertTrue(payload.getDouble("fraction") in 0.0..1.0)
                    assertTrue(payload.getString("message").contains("分钟"))
                    previews += it
                }
                event.type in setOf("asr-ready", "cancelled", "failed")
            }
        }
        start(provider)
        during()
        val result = terminal.await()
        val snapshot = JSONObject(checkNotNull(state.value).json).getJSONObject("snapshot")
        assertEquals(0, snapshot.getJSONArray("activeTasks").length())
        assertEquals(result.type != "asr-ready", snapshot.getBoolean("asrEligible"))
        assertTrue(storage.serialized { storage.active().isEmpty() })
        assertTrue(storage.metadata().none { it.family == "asr-preview" })
        assertFalse(context.cacheDir.list()!!.any { it.startsWith("biliscript-audio-") && it.endsWith(".m4s") })
        result to previews
    }

    private suspend fun ReaderHost.transcribe(provider: String?, expectedSeconds: Double, firstStart: Double) {
        val (result, previews) = runTask(provider)
        assertEquals(listOf("/denied", "/low.m4s"), server.downloads.toList())
        assertEquals("uploads=${server.uploads}", "asr-ready", result.type)
        assertTrue(server.uploads.size >= 2)
        assertTrue(previews.size >= 2)
        val island = previews.first().getJSONArray("islands").getJSONObject(0)
        assertTrue(island.getJSONArray("items").length() > 0)
        val counts = previews.map { it.getJSONArray("completedChunkIndices").length() }
        assertTrue(counts.first() < counts.last())
        assertEquals(server.uploads.size, counts.last())
        val subtitles = JSONObject(result.json).getJSONObject("subtitles")
        val items = subtitles.getJSONArray("body")
        assertEquals("asr", subtitles.getString("trackId"))
        assertTrue(items.toString().contains("语音片段 1"))
        val timeline = List(items.length()) { items.getJSONObject(it) }
        assertTrue(timeline.zipWithNext().all { (a, b) -> a.getDouble("to") - b.getDouble("from") < 1.0 / 16_000 })
        assertEquals(firstStart, items.getJSONObject(0).getDouble("from"), 0.05)
        // VAD 会裁掉夹具末尾的 0.7 秒静音。
        val tolerance = if (provider == "router" || provider == "sensevoice") 0.8 else 0.002
        assertEquals(expectedSeconds, items.getJSONObject(items.length() - 1).getDouble("to"), tolerance)
        assertEquals(items.toString(), JSONObject(loadSubtitles(CLIP)).getJSONArray("body").toString())
        val reopened = JSONObject(open(VIDEO).json).getJSONObject("snapshot")
        assertFalse(reopened.getBoolean("asrEligible"))
        assertEquals(items.toString(), reopened.getJSONObject("clip").getJSONArray("subtitleBody").toString())
        assertEquals(0, reopened.getJSONArray("activeTasks").length())
    }

    @Test
    fun bcutTranscribesWithoutCredentialsAndKeepsServerTimestamps() = exercise {
        val providers = JSONArray("""[{"id":"bcut","presetId":"bcut-asr"}]""")
        dispatch("saveProviders", JSONArray().put("asr").put(providers))
        val (event, _) = runTask("bcut")
        assertEquals(event.json, "asr-ready", event.type)
        val item = JSONObject(loadSubtitles(CLIP)).getJSONArray("body").getJSONObject(0)
        assertEquals("必剪字幕", item.getString("content"))
        assertEquals(0.25, item.getDouble("from"), 0.001)
        assertEquals(2.8, item.getDouble("to"), 0.001)
    }

    @Test
    fun tencentFlashKeepsServerTimestampsAcrossTenMinutes() = exercise {
        server.seconds = 601
        transcribe("tencent", 601.6, 0.25)
        assertEquals(601.6, server.uploads.sum(), 0.001)
    }

    private suspend fun ReaderHost.pauseAfterUpload(
        provider: String, host: String, requestId: String, completedChunks: Int
    ) {
        server.pauseHost = host
        server.requestsBeforePause.set(1)
        open(VIDEO)
        start(provider, requestId)
        server.paused.await()
        subscribe(CLIP).first {
            it.payload.optJSONObject("preview")?.getJSONArray("completedChunkIndices")?.length() == completedChunks
        }
        assertEquals(1, server.uploads.size)
    }

    private suspend fun interruptAfterFirstChunk(provider: String, host: String) {
        val previous = ReaderHost(context, NativeStorage(context, database), NativeHttp(server.client))
        try {
            previous.pauseAfterUpload(provider, host, "interrupted", 1)
        } finally {
            previous.close()
            server.pauseHost = null
        }
    }

    @Test
    fun retryAfterHostRestartUploadsOnlyMissingAudioAndSavesTheWholeTimeline() = exercise {
        server.seconds = 601
        interruptAfterFirstChunk("tencent", "asr.cloud.tencent.com")
        val (event, previews) = runTask("tencent") {
            val update = subscribe(CLIP).first { it.payload.has("preview") }
            assertTrue(update.payload.getString("message").contains("已复用 1 片"))
        }
        assertEquals("asr-ready", event.type)
        assertEquals(601.6, server.uploads.sum(), 0.001)
        val body = JSONObject(loadSubtitles(CLIP)).getJSONArray("body")
        assertTrue(body.getJSONObject(0).getString("content").contains("语音片段 1"))
        assertEquals(0.25, body.getJSONObject(0).getDouble("from"), 0.001)
        assertEquals(601.6, body.getJSONObject(body.length() - 1).getDouble("to"), 0.002)
        assertEquals(server.uploads.size, previews.last().getJSONArray("completedChunkIndices").length())
        assertTrue(storage.metadata().none { it.family == "asr-chunk" })
        assertTrue(storage.asrRecoveries().isEmpty())
        assertEquals(null, state.value?.snapshotModel?.asrRecovery)
    }

    @Test
    fun restartRequiresConfirmationAndDiscardRemovesOnlyPendingRecognition() = exercise {
        server.seconds = 20
        interruptAfterFirstChunk("groq", "api.groq.com")
        val progress = checkNotNull(open(VIDEO).snapshotModel?.asrRecovery)
        assertEquals(1, progress.completed)
        val request = JSONObject().put("kind", "asr").put("clipKey", CLIP).put("requestId", REQUEST)
        val failure = runCatching { dispatch("startTask", JSONArray().put(request)) }.exceptionOrNull()
        assertTrue(failure?.message.orEmpty().contains("手动继续"))
        assertEquals(1, server.uploads.size)
        dispatch("discardAsrRecovery", JSONArray().put(CLIP).put(progress.updatedAt))
        assertEquals(null, state.value?.snapshotModel?.asrRecovery)
        assertTrue(storage.asrRecoveries().isEmpty())
        assertEquals(1, JSONArray(dispatch("listHistory", JSONArray())).length())
        assertTrue(checkNotNull(open(VIDEO).snapshotModel).asrEligible)
    }

    @Test
    fun pendingRecognitionExpiresThirtyDaysFromLastProgressEvenIfReadAgain() = exercise {
        server.seconds = 20
        interruptAfterFirstChunk("groq", "api.groq.com")
        val progress = checkNotNull(open(VIDEO).snapshotModel?.asrRecovery)
        val expires = progress.updatedAt + TimeUnit.DAYS.toMillis(30)
        assertEquals(progress, storage.asrRecoveries(expires - 1)[CLIP])
        assertTrue(storage.asrRecoveries(expires).isEmpty())
        assertTrue(storage.metadata().none { it.family.startsWith("asr-") })
        assertEquals(null, open(VIDEO).snapshotModel?.asrRecovery)
        assertEquals(1, server.uploads.size)
    }

    @Test
    fun manualCancellationKeepsVadResultsForANewRequest() = exercise {
        server.seconds = 32
        pauseAfterUpload("router", "openrouter.ai", "cancel-me", 1)
        coroutineScope {
            val cancelled = async(start = CoroutineStart.UNDISPATCHED) { events.first { it.type == "cancelled" } }
            cancel(CLIP, "cancel-me")
            assertEquals("cancel-me", cancelled.await().requestId)
        }
        assertEquals(0, JSONObject(loadSubtitles(CLIP)).getJSONArray("body").length())
        server.pauseHost = null
        val (event, previews) = runTask("router")
        assertEquals("asr-ready", event.type)
        assertEquals(server.uploads.size, previews.last().getJSONArray("completedChunkIndices").length())
        assertTrue(event.json.contains("语音片段 1"))
    }

    @Test
    fun changingProviderRequiresDiscardBeforeUploadingAgain() = exercise {
        server.seconds = 20
        interruptAfterFirstChunk("groq", "api.groq.com")
        server.uploads.clear()
        val (failure, _) = runTask("tencent")
        assertEquals("failed", failure.type)
        assertTrue(failure.payload.getString("error").contains("配置已变化"))
        assertTrue(server.uploads.isEmpty())
        dispatch("discardAsrRecovery", JSONArray().put(CLIP).put(checkNotNull(state.value?.snapshotModel?.asrRecovery).updatedAt))
        val (event, _) = runTask("tencent")
        assertEquals("asr-ready", event.type)
        assertEquals(22.4, server.uploads.sum(), 0.001)
        assertFalse(event.json.contains("语音片段 1"))
    }

    @Test
    fun changedAudioOnTheSameClipRequiresDiscardBeforeUploadingAgain() = exercise {
        server.seconds = 20
        interruptAfterFirstChunk("groq", "api.groq.com")
        server.sampleRate = 44_100
        server.uploads.clear()
        val (failure, _) = runTask("groq")
        assertEquals("failed", failure.type)
        assertTrue(failure.payload.getString("error").contains("音轨"))
        assertTrue(server.uploads.isEmpty())
        dispatch("discardAsrRecovery", JSONArray().put(CLIP).put(checkNotNull(state.value?.snapshotModel?.asrRecovery).updatedAt))
        val (event, previews) = runTask("groq")
        assertEquals("asr-ready", event.type)
        assertEquals(server.uploads.size, previews.last().getJSONArray("completedChunkIndices").length())
        assertFalse(event.json.contains("语音片段 1"))
    }

    @Test
    fun checkpointWriteFailureDoesNotRepeatPaidRequests() = exercise {
        context.openOrCreateDatabase(database, 0, null).use { db ->
            db.execSQL("""
                CREATE TRIGGER block_chunk_write BEFORE INSERT ON cache
                WHEN NEW.family = 'asr-chunk' BEGIN SELECT RAISE(ABORT, 'cache full'); END
            """)
        }
        server.seconds = 20
        val (event, _) = runTask("groq")
        assertEquals("uploads=${server.uploads} error=${event.payload.optString("error")}", "asr-ready", event.type)
        assertEquals(22.4, server.uploads.sum(), 0.001)
    }

    @Test
    fun failedFinalSaveRetriesWithoutUploadingAgain() = exercise {
        context.openOrCreateDatabase(database, 0, null).use { db ->
            db.execSQL("""
                CREATE TRIGGER block_subtitle_write BEFORE INSERT ON cache
                WHEN NEW.family = 'biliscript_subtitle_cache_' BEGIN SELECT RAISE(ABORT, 'full'); END
            """)
            val (failure, _) = runTask("groq")
            assertEquals("failed", failure.type)
            assertTrue(failure.payload.getString("error").contains("存储空间"))
            assertEquals(0, JSONObject(loadSubtitles(CLIP)).getJSONArray("body").length())
            db.execSQL("DROP TRIGGER block_subtitle_write")
        }
        val (event, _) = runTask("groq")
        assertEquals("asr-ready", event.type)
        assertEquals(1, server.uploads.size)
        assertTrue(storage.metadata().none { it.family == "asr-chunk" })
    }

    @Test
    fun senseVoiceUploadsEightChunksConcurrentlyAndMergesShortSpeech() = exercise {
        server.seconds = 96
        transcribe("sensevoice", 96.0, 0.0)
        assertTrue(server.uploads.size < 30)
        assertTrue(server.uploads.all { it <= 12.0 })
    }

    @Test
    fun openRouterGetsClientVadTimestampsAcrossTenMinutes() = exercise {
        server.seconds = 601
        transcribe("router", 601.6, 0.0)
        assertTrue(server.uploads.all { it <= 25.032 })
    }

    @Test
    fun reportsSavedSubtitlesWhenPreviewCleanupFails() = exercise {
        context.openOrCreateDatabase(database, 0, null).use { db ->
            db.execSQL("""
                CREATE TRIGGER block_preview_delete BEFORE DELETE ON cache
                WHEN OLD.family IN ('asr-preview', 'asr-chunk') BEGIN SELECT RAISE(ABORT, 'in use'); END
            """)
        }
        open(VIDEO)
        val terminal = withTimeout(15_000) {
            val result = async(start = CoroutineStart.UNDISPATCHED) {
                subscribe(CLIP).first { it.type == "asr-ready" || it.type == "failed" }
            }
            start("groq")
            result.await()
        }
        assertEquals("asr-ready", terminal.type)
        assertEquals(0, JSONObject(checkNotNull(state.value).json).getJSONObject("snapshot").getJSONArray("activeTasks").length())
        assertTrue(JSONObject(loadSubtitles(CLIP)).getJSONArray("body").length() > 0)
        assertEquals(1, storage.metadata().count { it.family == "asr-preview" })
        assertEquals(1, storage.metadata().count { it.family == "asr-chunk" })
    }

    @Test
    fun groqReadsMultipartWhisperTimestamps() = exercise {
        server.seconds = 20
        transcribe(null, 22.4, 0.25)
    }

    private suspend fun ReaderHost.cancelDuring(host: String, checkProgress: suspend ReaderHost.() -> Unit = {}) {
        server.pauseHost = host
        val (result, _) = runTask("groq") {
            val call = withTimeout(15_000) { server.paused.await() }
            val tasks = JSONObject(checkNotNull(state.value).json).getJSONObject("snapshot").getJSONArray("activeTasks")
            assertEquals(REQUEST, tasks.getJSONObject(0).getString("requestId"))
            storage.seedCache("asset", CLIP, "test", "\"kept\"", 1, 4)
            storage.serialized { storage.evict(0) }
            assertEquals("\"kept\"", storage.readCacheEntry("asset"))
            checkProgress()
            cancel("$CLIP-other", REQUEST)
            cancel(CLIP, "stale")
            assertFalse(call.isCanceled())
            cancel(CLIP, REQUEST)
            assertTrue(call.isCanceled())
        }
        assertEquals("cancelled", result.type)
        assertEquals(0, JSONObject(loadSubtitles(CLIP)).getJSONArray("body").length())
        storage.serialized { storage.evict(0) }
        assertEquals(0L, storage.getCacheTotalBytes())
    }

    @Test
    fun cancellingDownloadStopsOnlyTheMatchingRequestAndReleasesTheClip() = exercise {
        cancelDuring("upos-b.bilivideo.com")
        assertTrue(server.uploads.isEmpty())
    }

    private suspend fun ReaderHost.duringNavigation(verify: suspend ReaderHost.() -> Unit) = coroutineScope {
        val next = async { open(OTHER_VIDEO) }
        try {
            withTimeout(10_000) { server.opening.await() }
            withTimeout(5_000) { verify() }
        } finally {
            server.resumeOpen.countDown()
        }
        assertEquals("bilibili|$OTHER_VIDEO|102", next.await().clipKey)
    }

    private suspend fun ReaderHost.stopTranscription() = coroutineScope {
        val terminal = async(start = CoroutineStart.UNDISPATCHED) {
            events.first { it.type == "cancelled" && it.requestId == REQUEST }
        }
        cancel(CLIP, REQUEST)
        assertEquals(CLIP, terminal.await().clipKey)
        assertEquals(null, activeTask(CLIP))
        assertEquals(0, JSONObject(checkNotNull(state.value).json).getJSONObject("snapshot").getJSONArray("activeTasks").length())
    }

    @Test
    fun cancellingDownloadDoesNotWaitForAnotherVideosMetadata() = exercise {
        server.pauseHost = "upos-b.bilivideo.com"
        open(VIDEO)
        start("groq")
        val download = server.paused.await()
        duringNavigation {
            stopTranscription()
            assertTrue(download.isCanceled())
            assertFalse(context.cacheDir.list()!!.any { it.startsWith("biliscript-audio-") && it.endsWith(".m4s") })
        }
    }

    @Test
    fun stoppingAnAsrSubmissionWhileNavigationIsPendingDoesNotLoseCancellation() = exercise {
        server.pauseHost = "upos-b.bilivideo.com"
        open(VIDEO)
        duringNavigation {
            coroutineScope {
                val submitted = async(start = CoroutineStart.UNDISPATCHED) { start("groq") }
                stopTranscription()
                submitted.await()
            }
        }
        assertTrue(server.uploads.isEmpty())
    }

    @Test
    fun cancellingUploadReleasesTheClipWithoutSavingSubtitles() = exercise {
        server.seconds = 20
        server.requestsBeforePause.set(1)
        cancelDuring("api.groq.com") {
            val update = subscribe(CLIP).first { JSONObject(it.json).has("preview") }
            val preview = storage.metadata().single { it.family == "asr-preview" }
            val stored = JSONObject(checkNotNull(storage.readCacheEntry(preview.key)))
            assertEquals(REQUEST, stored.getString("requestId"))
            val islands = stored.getJSONObject("preview").getJSONArray("islands").toString()
            assertEquals(islands, JSONObject(update.json).getJSONObject("preview").getJSONArray("islands").toString())
            val replay = subscribe(CLIP).first { JSONObject(it.json).has("preview") }
            assertEquals(islands, JSONObject(replay.json).getJSONObject("preview").getJSONArray("islands").toString())
            assertEquals(0, JSONObject(loadSubtitles(CLIP)).getJSONArray("body").length())
        }
    }

    @Test
    fun failedUploadReleasesTheClipWithoutSavingSubtitles() = exercise {
        server.denyUpload = true
        val (result, _) = runTask("groq")
        assertEquals("failed", result.type)
        assertEquals(0, state.value?.snapshotModel?.asrRecovery?.completed)
        assertTrue(JSONObject(result.json).getString("error").contains("更换 API Key"))
        assertFalse(result.json.contains("private-response"))
        assertFalse(result.json.contains("test-only"))
        assertTrue(server.uploads.isNotEmpty())
        val key = "androidHistory:$CLIP"
        val pending = "asr-pending:$CLIP"
        assertEquals(listOf(key, pending, "publicReading:https://www.bilibili.com/video/$VIDEO/"), storage.keys("cache"))
        val marker = JSONObject(checkNotNull(storage.readCacheEntry(pending)))
        assertEquals(setOf("config"), marker.keys().asSequence().toSet())
        assertTrue(marker.getString("config").isNotBlank())
        val history = JSONObject(checkNotNull(storage.readCacheEntry(key)))
        assertEquals(3, history.length())
        assertEquals("https://www.bilibili.com/video/$VIDEO/", history.getString("input"))
        assertEquals("长音轨", history.getString("title"))
        assertEquals("作者", history.getString("author"))
        assertEquals(0, JSONObject(loadSubtitles(CLIP)).getJSONArray("body").length())
    }

    private suspend fun ReaderHost.checkBlocked(data: String) {
        server.subtitleData = data
        assertFalse(JSONObject(open(VIDEO).json).getJSONObject("snapshot").getBoolean("asrEligible"))
        assertTrue(runCatching { start("groq") }.isFailure)
        assertEquals(0, server.playRequests.get())
    }

    @Test
    fun captionedAndUnconfirmedVideosDoNotStartAudioRequests() = exercise {
        checkBlocked("""{"subtitle":{"subtitles":[{"id":1,"lan":"zh-CN","subtitle_url":"//aisubtitle.hdslb.com/zh"}]}}""")
        checkBlocked("""{"subtitle":{"subtitles":[{"id":2,"lan":"ai-zh","subtitle_url":"//aisubtitle.hdslb.com/ai"}]}}""")
        checkBlocked("""{"subtitle":{"subtitles":[{"id":3,"lan":"zh-CN"}]}}""")
        checkBlocked("""{"need_login_subtitle":true,"subtitle":{"subtitles":[]}}""")
        checkBlocked("""{}""")
    }
}
