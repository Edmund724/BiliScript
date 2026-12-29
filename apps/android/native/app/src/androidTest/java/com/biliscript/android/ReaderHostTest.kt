package com.biliscript.android

import android.os.Process
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.biliscript.android.store.ReaderStore
import com.biliscript.mobile.core.ReadingInput
import com.biliscript.mobile.reader.PartSearchRequest
import java.io.IOException
import java.net.Proxy
import java.net.UnknownHostException
import java.security.KeyStore
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.onEach
import kotlinx.coroutines.flow.take
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okio.Buffer
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

private const val VIDEO = "BV1mAam6tEL8"
private const val SHORT_LINK = "https://b23.tv/$VIDEO"
private const val PRIMARY_KEY = "bilibili|$VIDEO|101"
private const val ANONYMOUS_PATH = "/bfs/ai_subtitle/prod/461041234567890abcdef1234567890abcdef"

internal class PublicVideoServer {
    var anonymousResponse = """{"code":0,"data":{}}"""
    var rejectChinese = false
    val chineseReads = AtomicInteger()
    val translationReads = AtomicInteger()
    val unexpectedReads = AtomicInteger()
    val referrers = ConcurrentHashMap<String, String>()
    val client = OkHttpClient.Builder().proxy(Proxy.NO_PROXY).addInterceptor {
        val request = it.request()
        referrers[request.url.encodedPath] = request.header("Referer").orEmpty()
        request.serve()
    }.build()

    private fun Request.json(text: String) = reply(200, text.toByteArray())

    private fun Request.serve(): Response = when (url.host) {
        "b23.tv" -> reply(302, headers = arrayOf("Location", when (url.encodedPath) {
            "/second" -> "https://m.bilibili.com/video/av42?p=2"
            "/foreign" -> "https://www.bilibili.com.example.org/video/$VIDEO"
            "/insecure" -> "http://www.bilibili.com/video/$VIDEO"
            else -> "https://www.bilibili.com/video/$VIDEO"
        }))
        "bili2233.cn" -> reply(307, headers = arrayOf("Location", "https://b23.tv/second"))
        "aisubtitle.hdslb.com" -> when (url.encodedPath) {
            ANONYMOUS_PATH -> {
                check(url.isHttps && header("Cookie") == null && url.query == "private=fixture")
                json("""{"body":[{"from":0,"to":50,"content":"匿名字幕"}]}""")
            }
            "/bfs/zh" -> {
                chineseReads.incrementAndGet()
                if (rejectChinese) reply(503) else json("""{"body":[{"from":0,"to":50,"content":"公开字幕"}]}""")
            }
            "/bfs/lesson" -> json("""
                {"body":[{"from":0,"to":10,"content":"先看函数。"},{"from":21.5,"to":39,"content":"这里使用 ReLU。"},
                    {"from":41,"to":59,"content":"负数返回零。"}]}
            """)
            "/en" -> json("""{"body":[{"from":0,"to":50,"content":"Public captions"}]}""")
            else -> reply(404)
        }
        "api.bilibili.com" -> api()
        "index-translate.bilibili.com" -> {
            translationReads.incrementAndGet()
            check(method == "POST" && url.encodedPath == "/v1/chat/completions")
            check(header("User-Agent") == "Index-Translate-Client/1.0")
            check(header("Origin") == "https://index-translate.bilibili.com")
            check(header("Cookie") == null && header("Authorization").isNullOrBlank())
            val prompt = Buffer().apply { body!!.writeTo(this) }.readUtf8()
            check(prompt.contains("日语"))
            val data = """data: {"choices":[{"delta":{"content":"[{\"id\":\"0\",\"translation\":\"公開字幕\"}]"}}]}"""
            reply(200, "$data\n\ndata: [DONE]\n\n".toByteArray(), "Content-Type", "text/event-stream")
        }
        else -> {
            unexpectedReads.incrementAndGet()
            reply(412)
        }
    }

    private fun Request.api(): Response = when (url.encodedPath) {
        "/x/frontend/finger/spi" -> json("""{"code":0,"data":{"b_3":"fixture3","b_4":"fixture4"}}""")
        "/x/tag/archive/tags" -> json("""{"code":0,"data":[]}""")
        "/x/web-interface/view" -> when (url.query) {
            "aid=117370433574329" -> json("""
                {"code":0,"data":{"aid":117370433574329,"bvid":"BV1mAam6tELb","title":"选集演示",
                 "pic":"https://i0.hdslb.com/bfs/archive/1234567890123456789012345678901234567890.jpg","pages":[
                  {"page":1,"part":"开场","cid":111,"duration":100},
                  {"page":2,"part":"正文","cid":112,"duration":200},
                  {"page":3,"part":"结尾","cid":113,"duration":100}]}}
            """)
            "bvid=BV1xx411c7mD" -> json("""
                {"code":0,"data":{"aid":170001,"bvid":"BV1xx411c7mD","title":"两讲课程","duration":120,
                  "season_id":81,"owner":{"name":"作者","mid":31},"pages":[
                    {"page":1,"part":"导论","cid":411,"duration":60},
                    {"page":2,"part":"实例","cid":412,"duration":60}]}}
            """)
            "bvid=$VIDEO", "aid=42" -> json("""
                {"code":0,"data":{"aid":42,"bvid":"$VIDEO","title":"公开演示","duration":140,"owner":{"name":"作者"},
                  "desc":"00:00 开场\n00:20 讲解\n00:40 结尾","pages":[
                    {"page":1,"part":"第一段","cid":101,"duration":60},
                    {"page":2,"part":"第二段","cid":102,"duration":80}]}}
            """)
            "aid=43" -> json("""{"code":0,"data":{"aid":43,"bvid":"BVrejected","cid":103}}""")
            "aid=44" -> json("""
                {"code":0,"data":{"aid":44,"bvid":"BVmissing","pages":[
                    {"page":1,"cid":101},{"page":2}]}}
            """)
            "aid=45" -> json("""
                {"code":0,"data":{"aid":45,"bvid":"BVgap","pages":[
                    {"page":1,"cid":101},{"page":3,"cid":102}]}}
            """)
            "aid=46" -> json("""
                {"code":0,"data":{"aid":46,"bvid":"BV1FyHn6JE86","title":"匿名字幕示例",
                    "pages":[{"page":1,"cid":104,"duration":60}]}}
            """)
            else -> reply(404)
        }
        "/x/polymer/web-space/seasons_archives_list" -> json("""
            {"code":0,"data":{"archives":[
              {"aid":170001,"bvid":"BV1xx411c7mD","title":"两讲课程","duration":120},
              {"aid":42,"bvid":"$VIDEO","title":"公开演示","duration":140}
            ],"page":{"page_num":1,"total":2}}}
        """)
        "/pgc/view/web/season" -> json("""
            {"code":0,"result":{"season_title":"番剧","episodes":[
                {"id":6,"aid":50,"cid":200},{"id":7,"aid":51,"cid":201,"show_title":"第二话","duration":90000}]}}
        """)
        "/pugv/view/web/season" -> json("""
            {"code":0,"data":{"title":"课堂","episodes":[{"id":7,"cid":301,"aid":61,"title":"第一课","duration":75}]}}
        """)
        "/x/player/wbi/v2", "/x/player/v2" -> when (url.queryParameter("cid")) {
            "411", "412" -> json("""
                {"code":0,"data":{"subtitle":{"subtitles":[
                    {"id_str":"41","lan":"zh-CN","lan_doc":"中文","subtitle_url":"//aisubtitle.hdslb.com/bfs/lesson"}]}}}
            """)
            "101" -> json("""
                {"code":0,"data":{"login_mid":0,"subtitle":{"subtitles":[
                  {"id_str":"11","lan":"zh-CN","lan_doc":"中文","subtitle_url":"//aisubtitle.hdslb.com/bfs/zh?private=fixture"},
                  {"id_str":"12","lan":"en","lan_doc":"英语","subtitle_url":"//aisubtitle.hdslb.com/en"}]}}}
            """)
            "102" -> json("""{"code":0,"data":{"need_login_subtitle":true,"subtitle":{"subtitles":[]}}}""")
            "103" -> json("""{"code":-352,"message":"private=fixture"}""")
            "104" -> json("""
                {"code":0,"data":{"login_mid":0,"need_login_subtitle":true,"subtitle":{"subtitles":[]},
                    "view_points":[{"from":0,"to":60,"content":"播放器章节"}]}}
            """)
            "201", "301" -> json("""{"code":0,"data":{"view_points":[{"from":0,"to":30,"content":"重点"}]}}""")
            else -> reply(404)
        }
        "/x/v2/dm/view" -> if (url.queryParameter("oid") == "104") {
            check(header("Cookie") == null && url.queryParameter("aid") == "46" && url.queryParameter("type") == "1")
            json("""
                {"code":0,"data":{"subtitle":{"subtitles":[{"id_str":"91","lan":"ai-zh","lan_doc":"中文（自动生成）",
                    "subtitle_url":"http://aisubtitle.hdslb.com$ANONYMOUS_PATH?private=fixture"}]}}}
            """)
        } else json(anonymousResponse)
        else -> reply(404)
    }
}

private fun ReaderEvent.snapshot() = JSONObject(json).getJSONObject("snapshot")
private fun ReaderEvent.clip() = snapshot().getJSONObject("clip")

@RunWith(AndroidJUnit4::class)
class ReaderHostTest {
    private val server = PublicVideoServer()
    private val publicVideo = InstrumentationRegistry.getArguments().getString("publicVideo")
    private val shortLink = publicVideo ?: SHORT_LINK
    private val stages = ConcurrentLinkedQueue<String>()
    private val shortLinkClient = publicVideo?.let {
        OkHttpClient.Builder().addInterceptor { chain ->
            val url = chain.request().url
            val stage = when {
                url.host in setOf("b23.tv", "bili2233.cn") -> "短链"
                url.encodedPath == "/x/frontend/finger/spi" -> "匿名标识"
                url.encodedPath == "/x/web-interface/view" -> "元信息"
                url.encodedPath == "/x/tag/archive/tags" -> "标签"
                url.encodedPath.startsWith("/x/player/") -> "字幕列表"
                url.host.endsWith(".hdslb.com") -> "字幕正文"
                else -> "视频页"
            }
            try {
                val response = chain.proceed(chain.request())
                val code = Regex(""""code"\s*:\s*(-?\d{1,8})\b""")
                    .find(response.peekBody(512).string())?.groupValues?.get(1)
                stages.add("$stage HTTP ${response.code} code ${code ?: "-"}")
                response
            } catch (failure: IOException) {
                stages.add("$stage ${failure.javaClass.simpleName} ${failure.cause?.javaClass?.simpleName}")
                throw failure
            }
        }.build()
    } ?: server.client

    private fun exercise(
        client: OkHttpClient = server.client,
        verify: suspend ReaderHost.() -> Unit
    ) = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val database = "reader-${UUID.randomUUID()}.db"
        val reader = ReaderHost(context, NativeStorage(context, database), NativeHttp(client))
        try {
            reader.verify()
        } finally {
            reader.close()
            context.deleteDatabase(database)
        }
    }

    private suspend fun saveReader(database: String) = coroutineScope {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val first = ReaderHost(context, NativeStorage(context, database), NativeHttp(server.client))
        try {
            val preferences = JSONObject("""{"readerTheme":"dark","readerPalette":"editorial","onboarded":true,"readerBilingualTargetLang":"ja"}""")
            first.dispatch("saveSettings", JSONArray().put(preferences))
            val opened = JSONObject(first.dispatch("open", JSONArray().put(VIDEO)))
            val snapshot = opened.getJSONObject("snapshot")
            assertEquals("zh-CN", snapshot.getJSONObject("clip").getString("selectedSubtitleLang"))
            assertEquals("第二段", snapshot.getJSONArray("pages").getJSONObject(1).getString("title"))
            val highlights = JSONArray().put(
                JSONObject().put("id", "hl-1").put("text", "公开字幕").put("from", 0).put("source", "subtitle").put("createdAt", 1)
            )
            first.dispatch("saveHighlights", JSONArray().put(PRIMARY_KEY).put(highlights))
            val task = JSONObject().put("kind", "translation").put("targetLanguage", "ja")
                .put("clipKey", PRIMARY_KEY).put("trackId", "11").put("requestId", "read-1")
            val events = async(start = CoroutineStart.UNDISPATCHED) {
                withTimeout(10_000) { first.events.take(2).toList() }
            }
            first.dispatch("startTask", JSONArray().put(task))
            val (delta, ready) = events.await()
            assertEquals("translation-delta", delta.type)
            assertEquals("translation-ready", ready.type)
            assertEquals("公開字幕", JSONObject(delta.json).getJSONArray("items").getJSONObject(0).getString("content"))
            assertTrue(first.dispatch("cacheBytes", JSONArray()).toLong() > 0)
            first.dispatch("saveConversation", JSONArray().put(compactionRecord(PRIMARY_KEY, Process.myPid().toString())))
            first.storage.history.saveOverview(PRIMARY_KEY, """{"summary":"离线概览","chapters":[]}""")
        } finally {
            first.close()
        }
    }

    private suspend fun verifyOfflineReader(database: String, restarted: Boolean) {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val disconnected = OkHttpClient.Builder().addInterceptor { throw UnknownHostException() }.build()
        val offline = ReaderHost(context, NativeStorage(context, database), NativeHttp(disconnected))
        try {
            val row = JSONArray(offline.dispatch("listHistory", JSONArray())).getJSONObject(0)
            val target = offline.resolveReadingInput(row.getString("input")) as ReadingInput.Video
            val snapshot = offline.open(target.input).snapshot()
            val clip = snapshot.getJSONObject("clip")
            assertEquals("公开字幕", clip.getJSONArray("subtitleBody").getJSONObject(0).getString("content"))
            assertEquals("公開字幕", snapshot.getJSONObject("secondary").getJSONArray("body").getJSONObject(0).getString("content"))
            assertEquals("离线概览", snapshot.getJSONObject("overview").getString("summary"))
            assertEquals("hl-1", snapshot.getJSONArray("highlights").getJSONObject(0).getString("id"))
            assertEquals("conv-1", snapshot.getString("conversationId"))
            val saved = JSONObject(offline.dispatch("loadConversation", JSONArray().put("conv-1")))
            val originalPid = saved.getJSONArray("messages").getJSONObject(0).getString("content").toInt()
            assertEquals(restarted, originalPid != Process.myPid())
            val settings = JSONObject(offline.dispatch("getSettings", JSONArray()))
            assertEquals("dark", settings.getString("readerTheme"))
            assertEquals("ja", settings.getString("readerBilingualTargetLang"))
            assertTrue(snapshot.getBoolean("offline"))
            assertFalse(snapshot.getBoolean("asrEligible"))
            assertFalse(context.getDatabasePath(database).readBytes().decodeToString().contains("private=fixture"))
            assertTrue(runCatching { offline.open(row.getString("input") + "?p=2") }.isFailure)
        } finally {
            offline.close()
        }
    }

    private fun removeReader(database: String) {
        InstrumentationRegistry.getInstrumentation().targetContext.deleteDatabase(database)
        KeyStore.getInstance("AndroidKeyStore").apply {
            load(null)
            deleteEntry(database)
        }
    }

    @Test
    fun reopeningRestoresPreferencesAndTranslationsUntilCacheIsCleared() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val database = "reader-${UUID.randomUUID()}.db"
        try {
            saveReader(database)
            verifyOfflineReader(database, restarted = false)
            val next = ReaderHost(context, NativeStorage(context, database), NativeHttp(server.client))
            try {
                val restored = next.open(VIDEO).snapshot().getJSONObject("secondary")
                assertEquals("ja", restored.getString("language"))
                assertEquals("公開字幕", restored.getJSONArray("body").getJSONObject(0).getString("content"))
                assertEquals(1, server.chineseReads.get())
                assertEquals(1, server.translationReads.get())
                next.dispatch("clearCache", JSONArray())
                assertEquals("0", next.dispatch("cacheBytes", JSONArray()))
                val settings = JSONObject(next.dispatch("getSettings", JSONArray()))
                assertEquals("dark", settings.getString("readerTheme"))
                assertEquals("editorial", settings.getString("readerPalette"))
                assertTrue(settings.getBoolean("onboarded"))
                assertEquals(UiBootstrapState("dark", "editorial", true), UiBootstrapPrefs(context).read())
                val reopenedSnapshot = next.open(VIDEO).snapshot()
                assertFalse(reopenedSnapshot.has("secondary"))
                assertEquals("hl-1", reopenedSnapshot.getJSONArray("highlights").getJSONObject(0).getString("id"))
                assertEquals(2, server.chineseReads.get())
            } finally {
                next.close()
            }
        } finally {
            removeReader(database)
        }
    }

    @Test
    fun offlineReaderProcessProbe() = runBlocking {
        val args = InstrumentationRegistry.getArguments()
        val stage = args.getString("readerProcess")
        assumeTrue(stage != null)
        runReaderProbe("reader-probe-${UUID.fromString(args.getString("probeId"))}.db", requireNotNull(stage))
    }

    private suspend fun runReaderProbe(database: String, stage: String) {
        require(stage in setOf("save", "restore"))
        if (stage == "save") check(!InstrumentationRegistry.getInstrumentation().targetContext.getDatabasePath(database).exists())
        var saved = false
        try {
            if (stage == "save") {
                saveReader(database)
                saved = true
            } else {
                verifyOfflineReader(database, restarted = true)
            }
        } finally {
            if (!saved) removeReader(database)
        }
    }

    @Test
    fun publicShortLink() = exercise(shortLinkClient) {
        val event = runCatching { open(shortLink) }.getOrElse { throw AssertionError(stages.joinToString()) }
        val clip = event.clip()
        assertEquals("snapshot", event.type)
        assertTrue(clip.getString("title").isNotBlank())
        assertTrue(clip.getString("cid").isNotBlank())
        assertTrue(clip.getString("bvid").startsWith("BV"))
        assertTrue(stages.joinToString(), clip.getString("subtitleFetchState") in setOf("ready", "empty"))
        assertEquals(0, server.unexpectedReads.get())
    }

    @Test
    fun shortLinksRejectForeignAndInsecureRedirectsWithoutContactingTheirDestinations() = exercise {
        assertTrue(runCatching { open("https://b23.tv/foreign") }.isFailure)
        assertTrue(runCatching { open("https://b23.tv/insecure") }.isFailure)
        assertEquals(0, server.unexpectedReads.get())
    }

    @Test
    fun mediaLookupChecksLongIdsAndPartsWithoutReplacingTheOpenReader() = exercise {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val active = open(VIDEO)
        val store = ReaderStore(context, this, UiBootstrapPrefs(context))
        val playback = BiliPlayback("1173704335743290", "选集演示", 199400L, "")
        val url = "https://www.bilibili.com/video/BV1mAam6tELb/"
        try {
            assertEquals(listOf(PlaybackChoice("$url?p=2", "P2 正文")), store.resolvePlayback(playback))
            val translated = playback.copy(title = "Sample", coverPath = "/bfs/archive/1234567890123456789012345678901234567890.jpg@320w")
            assertEquals(listOf(PlaybackChoice("$url?p=2", "P2 正文")), store.resolvePlayback(translated))
            assertEquals(
                listOf(PlaybackChoice(url, "P1 开场"), PlaybackChoice("$url?p=3", "P3 结尾")),
                store.resolvePlayback(playback.copy(durationMs = 100000L))
            )
            assertTrue(store.resolvePlayback(playback.copy(title = "其他视频")).isEmpty())
            assertTrue(store.resolvePlayback(playback.copy(durationMs = 250000L)).isEmpty())
            assertTrue(store.resolvePlayback(BiliPlayback("420", "公开演示", 60000L, "")).isEmpty())
            assertEquals(active, state.value)
            assertEquals("12", JSONObject(loadSubtitles(PRIMARY_KEY, "12")).getString("trackId"))
        } finally {
            store.close()
        }
    }

    @Test
    fun publicCaptionsAndChaptersReachTheReaderAndCacheWithoutExposingSignedLinks() = exercise {
        val event = open(VIDEO)
        assertEquals(PRIMARY_KEY, event.clipKey)
        assertEquals(event, state.value)
        assertEquals(event, subscribe(PRIMARY_KEY).first())
        assertTrue(event.snapshot().isNull("overview"))
        assertEquals(0, event.snapshot().getJSONArray("highlights").length())
        assertEquals(0, event.snapshot().getJSONArray("activeTasks").length())
        val clip = event.clip()
        assertEquals("ready", clip.getString("subtitleFetchState"))
        assertTrue(clip.isNull("noSubtitleReason"))
        assertEquals("公开字幕", clip.getJSONArray("subtitleBody").getJSONObject(0).getString("content"))
        val chapters = clip.getJSONArray("chapters")
        assertEquals(3, chapters.length())
        assertEquals("description", chapters.getJSONObject(0).getString("source"))
        assertEquals(60, chapters.getJSONObject(2).getInt("to"))
        assertFalse(event.json.contains("private="))
        assertFalse(event.json.contains("fixture3"))
        val english = JSONObject(dispatch("loadSubtitles", JSONArray().put(PRIMARY_KEY).put("12")))
        assertEquals("12", english.getString("trackId"))
        assertEquals("en", english.getString("language"))
        assertEquals("Public captions", english.getJSONArray("body").getJSONObject(0).getString("content"))
        assertEquals("11", JSONObject(loadSubtitles(PRIMARY_KEY)).getString("trackId"))
        assertEquals(1, server.chineseReads.get())
        assertTrue(runCatching { dispatch("storage", JSONArray()) }.isFailure)
    }

    @Test
    fun replacingCachedCaptionsWithAnotherPartOrFamilyRequiresANewDownload() = exercise {
        open(VIDEO)
        val entry = storage.metadata().single { it.family == "biliscript_subtitle_cache_" }
        val stale = """[{"from":0,"to":10,"content":"错误的字幕"}]"""
        val bytes = stale.toByteArray().size.toLong()
        storage.seedCache(entry.key, "bilibili|$VIDEO|102", entry.family, stale, 1, bytes)
        val otherPart = open(VIDEO).clip()
        assertEquals("公开字幕", otherPart.getJSONArray("subtitleBody").getJSONObject(0).getString("content"))
        assertEquals(2, server.chineseReads.get())
        storage.seedCache(entry.key, PRIMARY_KEY, "asr-preview", stale, 2, bytes)
        val otherType = open(VIDEO).clip()
        assertEquals("公开字幕", otherType.getJSONArray("subtitleBody").getJSONObject(0).getString("content"))
        assertEquals(3, server.chineseReads.get())
    }

    @Test
    fun cancellingQueuedOptionsKeepsTheActiveSubtitleTrack() = withBlockedRequest("aid=42") { reader, entered, release ->
        val share = async { reader.readForShare("av42") }
        entered.await()
        val languages = launch(start = CoroutineStart.UNDISPATCHED) {
            reader.dispatch("getTranslationLanguageView", JSONArray().put("zh-CN").put("en"))
        }
        val thinking = launch(start = CoroutineStart.UNDISPATCHED) {
            reader.dispatch("getThinkingView", JSONArray().put(JSONObject().put("model", "custom").put("level", "default")))
        }
        languages.cancelAndJoin()
        thinking.cancelAndJoin()
        release.countDown()
        assertEquals(PRIMARY_KEY, share.await().clipKey)
    }

    @Test
    fun cancellingActiveShareAbortsOnlyItsHttpCall() = withBlockedRequest("aid=42") { reader, entered, release ->
        val share = launch { reader.readForShare("av42") }
        val call = entered.await()
        share.cancel()
        assertTrue(call.isCanceled())
        release.countDown()
        share.join()
    }

    @Test
    fun reorderedPartDoesNotReplaceTheOriginalReadingSession() = exercise {
        val original = open(VIDEO)
        val stale = runCatching { open("https://www.bilibili.com/video/BV1xx411c7mD/?p=2", "bilibili|BV1xx411c7mD|411") }
        assertEquals("目标分 P 已变化或字幕不可用，请重新搜索。", stale.exceptionOrNull()?.message)
        assertEquals(original, state.value)
        assertEquals("12", JSONObject(loadSubtitles(PRIMARY_KEY, "12")).getString("trackId"))
    }

    @Test
    fun cancellingPartSearchStopsTheOtherPageAndKeepsTheActiveTrack() = withBlockedRequest("cid=102") { reader, entered, release ->
        val search = launch { reader.searchParts(PRIMARY_KEY, PartSearchRequest("公开", "video")) }
        val call = entered.await()
        search.cancel()
        assertTrue(call.isCanceled())
        release.countDown()
        search.join()
    }

    @Test
    fun cancelledNavigationDoesNotReplaceThePreviousClip() = withBlockedRequest("cid=102") { reader, entered, release ->
        val next = launch { reader.open("https://www.bilibili.com/video/$VIDEO?p=2") }
        entered.await()
        next.cancel()
        release.countDown()
        next.join()
    }

    private fun withBlockedRequest(
        query: String,
        action: suspend CoroutineScope.(ReaderHost, CompletableDeferred<okhttp3.Call>, CountDownLatch) -> Unit
    ) {
        val entered = CompletableDeferred<okhttp3.Call>()
        val release = CountDownLatch(1)
        val client = server.client.newBuilder().apply {
            interceptors().add(0, okhttp3.Interceptor { chain ->
                val url = chain.request().url
                if (url.query == query || "cid=${url.queryParameter("cid")}" == query) {
                    entered.complete(chain.call())
                    check(release.await(15, TimeUnit.SECONDS))
                }
                chain.proceed(chain.request())
            })
        }.build()
        exercise(client) {
            val original = open(VIDEO)
            withTimeout(10_000) {
                try {
                    action(this@exercise, entered, release)
                } finally {
                    release.countDown()
                }
            }
            assertEquals(original, state.value)
            assertEquals("12", JSONObject(loadSubtitles(PRIMARY_KEY, "12")).getString("trackId"))
        }
    }

    @Test
    fun changingTrackAndEditingHistoryKeepEarlierSnapshotsIntact() = exercise {
        val initial = open(VIDEO)
        val highlight = JSONObject().put("id", "hl-1").put("text", "公开字幕")
            .put("from", 0).put("source", "subtitle").put("createdAt", 1)
        dispatch("saveHighlights", JSONArray().put(PRIMARY_KEY).put(JSONArray().put(highlight)))
        highlight.put("text", "外部修改")
        val annotated = checkNotNull(state.value)
        loadSubtitles(PRIMARY_KEY, "12")
        val latest = subscribe(PRIMARY_KEY).first()
        assertEquals(0, initial.snapshot().getJSONArray("highlights").length())
        assertEquals("公开字幕", annotated.snapshot().getJSONArray("highlights").getJSONObject(0).getString("text"))
        assertEquals("11", annotated.clip().getString("selectedSubtitleId"))
        assertEquals("公开字幕", checkNotNull(annotated.snapshotModel).clip.subtitleBody.single().content)
        assertEquals("Public captions", checkNotNull(latest.snapshotModel).clip.subtitleBody.single().content)
        assertEquals("12", latest.clip().getString("selectedSubtitleId"))
    }

    private fun queuedCues(count: Int) = Channel<String>(Channel.UNLIMITED).apply {
        repeat(count) { trySend("""{"content":"$it"}""").getOrThrow() }
    }

    @Test
    fun translationPublishesFirstCueThenFullBatchesAndDrainsTheTailInOrder() = runBlocking {
        val cues = queuedCues(20)
        cues.close()
        val batches = mutableListOf<Pair<Int, Int>>()
        val preview = JSONArray()
        cues.emitTranslationBatches(preview) { start, items -> batches.add(start to items.length()) }
        assertEquals(listOf(0 to 1, 1 to 16, 17 to 3), batches)
        assertEquals("0", preview.getJSONObject(0).getString("content"))
        assertEquals("16", preview.getJSONObject(16).getString("content"))
        assertEquals("19", preview.getJSONObject(19).getString("content"))
    }

    @Test
    fun slowTranslationFlushesWhileOpenAndCancellationDropsBufferedCues() = runBlocking {
        withTimeout(10_000) {
            val stream = Channel<String>()
            val published = Channel<Int>(Channel.UNLIMITED)
            val preview = JSONArray()
            val worker = launch {
                stream.emitTranslationBatches(preview) { start, _ -> published.send(start) }
            }
            stream.send("""{"content":"首条"}""")
            assertEquals(0, published.receive())
            stream.send("""{"content":"待刷新"}""")
            assertEquals(1, published.receive())
            stream.send("""{"content":"已取消"}""")
            worker.cancelAndJoin()
            assertEquals(2, preview.length())
            assertTrue(published.tryReceive().isFailure)
        }
    }

    @Test
    fun anonymousCaptionsKeepPlayerChaptersAndHideSignedLinks() = exercise {
        val event = open("av46")
        val clip = event.clip()
        assertEquals("ready", clip.getString("subtitleFetchState"))
        assertTrue(clip.isNull("noSubtitleReason"))
        assertEquals("中文", clip.getJSONArray("subtitleOptions").getJSONObject(0).getString("lanDoc"))
        assertEquals("匿名字幕", clip.getJSONArray("subtitleBody").getJSONObject(0).getString("content"))
        assertEquals("播放器章节", clip.getJSONArray("chapters").getJSONObject(0).getString("title"))
        assertFalse(event.json.contains("private="))
    }

    @Test
    fun avAndSecondShortDomainResolveTheCorrectPartAndLoginGate() = exercise {
        assertEquals(PRIMARY_KEY, open("av42").clipKey)
        val event = open("https://bili2233.cn/demo")
        assertEquals("bilibili|$VIDEO|102", event.clipKey)
        val clip = event.clip()
        assertEquals(2, clip.getInt("pageIndex"))
        assertEquals("第二段", clip.getString("pageTitle"))
        assertEquals("empty", clip.getString("subtitleFetchState"))
        assertEquals("bili-login-required", clip.getString("noSubtitleReason"))
        assertFalse(event.snapshot().getBoolean("asrEligible"))
        assertEquals(0, clip.getJSONArray("subtitleBody").length())
        assertEquals(0, clip.getJSONArray("chapters").length())
        assertTrue(runCatching { loadSubtitles(PRIMARY_KEY) }.isFailure)
    }

    @Test
    fun anonymousSubtitleFailureAllowsRetryWithoutOfferingTranscription() = exercise {
        server.anonymousResponse = """{"code":-1,"data":{"subtitle":{"subtitles":[]}}}"""
        val failed = open("https://bili2233.cn/demo")
        assertEquals("error", failed.clip().getString("subtitleFetchState"))
        assertFalse(failed.snapshot().getBoolean("asrEligible"))

        server.anonymousResponse = """{"code":0,"data":{"subtitle":{"subtitles":[]}}}"""
        val retried = open("https://bili2233.cn/demo")
        assertEquals("empty", retried.clip().getString("subtitleFetchState"))
        assertEquals("bili-login-required", retried.clip().getString("noSubtitleReason"))
        assertTrue(retried.snapshot().getBoolean("asrEligible"))
    }

    @Test
    fun aMissingOrMismatchedPartNeverReadsAnotherPartsSubtitles() = exercise {
        assertTrue(runCatching { open("https://www.bilibili.com/video/av44?p=2") }.isFailure)
        assertTrue(runCatching { open("https://www.bilibili.com/video/av45?p=2") }.isFailure)
        assertFalse(server.referrers.containsKey("/x/player/wbi/v2"))
        assertFalse(server.referrers.containsKey("/x/player/v2"))
        assertEquals(null, state.value)
    }

    @Test
    fun metadataUsesTheRequestedVideoAndSubtitleReadsUseTheResolvedVideoAsReferrer() = exercise {
        val root = "https://www.bilibili.com"
        open("av42")
        loadSubtitles(PRIMARY_KEY, "12")
        assertTrue(server.referrers["/x/web-interface/view"] == "$root/video/av42/")
        assertTrue(server.referrers["/x/tag/archive/tags"] == "$root/video/av42/")
        assertTrue(server.referrers["/x/player/wbi/v2"] == "$root/video/$VIDEO/")
        assertTrue(server.referrers["/bfs/zh"] == "$root/video/$VIDEO/")
        assertTrue(server.referrers["/en"] == "$root/video/$VIDEO/")
        open("cheese:ss3")
        assertTrue(server.referrers["/pugv/view/web/season"] == "$root/cheese/play/ss3")
        assertTrue(server.referrers["/x/player/wbi/v2"] == "$root/cheese/play/ep7")
    }

    @Test
    fun subtitleTrackFallbackRecordsOneRecoveryWithoutVideoDetails() = exercise {
        server.rejectChinese = true
        val clip = open(VIDEO).clip()
        assertEquals("ready", clip.getString("subtitleFetchState"))
        assertEquals("12", clip.getString("selectedSubtitleId"))
        val entry = storage.feedback.snapshot().records.single()
        assertTrue(entry.contains("字幕获取 · 已恢复"))
        assertTrue(entry.contains("字幕正文 · HTTP 503 · 重试 1 次"))
        assertFalse(entry.contains("private"))
        assertFalse(entry.contains(VIDEO))
    }

    @Test
    fun externalSnapshotsCannotReplaceTheForegroundVideo() = exercise {
        val stale = open("cheese:ss3")
        val active = open(VIDEO)
        assertTrue(runCatching { publish(stale) }.isFailure)
        assertEquals(active, state.value)
        assertEquals("11", JSONObject(loadSubtitles(active.clipKey)).getString("trackId"))
    }

    @Test
    fun aSlowSubscriberCanReadTheCurrentTrackWithoutBlockingQueuedSnapshots() = exercise {
        withTimeout(10_000) {
            val started = CompletableDeferred<Unit>()
            val snapshots = async(start = CoroutineStart.UNDISPATCHED) {
                events.take(3).onEach {
                    started.complete(Unit)
                    val active = state.first { it?.clipKey == PRIMARY_KEY }
                    loadSubtitles(checkNotNull(active).clipKey)
                }.toList()
            }
            val episode = open("bangumi:ep7")
            started.await()
            val course = open("cheese:ss3")
            val video = open(VIDEO)
            assertEquals(listOf(episode, course, video), snapshots.await())
        }
    }

    @Test
    fun seriesAndCourseWithSameEpisodeNumberHaveDistinctIdentities() = exercise {
        val episode = open("https://www.bilibili.com/bangumi/play/ep7")
        assertEquals("bilibili|pgc~7|201", episode.clipKey)
        assertEquals("番剧 · 第二话", episode.clip().getString("title"))
        assertEquals(90, episode.clip().getInt("videoDuration"))
        val lesson = open("cheese:ss3")
        assertEquals("bilibili|cheese~7|301", lesson.clipKey)
        assertEquals("课堂 · 第一课", lesson.clip().getString("title"))
        assertEquals("native", lesson.clip().getJSONArray("chapters").getJSONObject(0).getString("source"))
    }

    @Test
    fun siteRefusalKeepsMetadataAndReportsFailureOnlyForTheSubscribedClip() = exercise {
        coroutineScope {
            val next = async(start = CoroutineStart.UNDISPATCHED) {
                subscribe("bilibili|BVrejected|103").first()
            }
            open(VIDEO)
            val snapshot = open("av43")
            assertEquals(snapshot, next.await())
            assertEquals("error", snapshot.clip().getString("subtitleFetchState"))
            assertFalse(server.referrers.containsKey("/x/player/v2"))
            assertFalse(snapshot.json.contains("private="))
            assertTrue(runCatching { loadSubtitles(snapshot.clipKey) }.isFailure)
        }
    }
}
