package com.biliscript.android

import android.content.ComponentCallbacks2
import android.graphics.Bitmap
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.biliscript.android.model.ConversationSummaryModel
import com.biliscript.android.model.HistoryItem
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.home.BiliCoverImageLoader
import com.biliscript.mobile.reader.LocalRecord
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.Proxy
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.OkHttpClient
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class HomeHistoryTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val database = "home-${UUID.randomUUID()}.db"
    private val video = "BV1mAam6tEL8"
    private val key = "bilibili|$video|101"
    private val client = OkHttpClient.Builder().proxy(Proxy.NO_PROXY).addInterceptor { chain ->
        val request = chain.request()
        val data = when (request.url.encodedPath) {
            "/x/web-interface/view" -> """{"bvid":"$video","aid":42,"title":"演示","pic":"http://i0.hdslb.com/bfs/archive/demo.jpg?private=fixture#image","pages":[
                {"page":1,"cid":101,"part":"第一段"},{"page":2,"cid":102,"part":"第二段"}]}"""
            "/x/tag/archive/tags" -> "[]"
            "/x/frontend/finger/spi" -> """{"b_3":"fixture3","b_4":"fixture4"}"""
            else -> "{}"
        }
        request.reply(200, """{"code":0,"data":$data}""".toByteArray())
    }.build()

    @After
    fun dispose() {
        context.deleteDatabase(database)
    }

    private suspend fun withReader(action: suspend ReaderHost.() -> Unit) {
        val reader = ReaderHost(context, NativeStorage(context, database), NativeHttp(client))
        try {
            reader.action()
        } finally {
            reader.close()
        }
    }

    @Test
    fun offlineHistoryAndHighlightsSurviveAClosedWorkerAndDeletingADifferentPart() = runBlocking {
        val marker = """{"id":"h1","text":"第一句字幕","from":1,"source":"subtitle","subtitleIndex":0,"createdAt":100}"""
        withReader {
            open(video)
            dispatch("saveHighlights", JSONArray().put(key).put(JSONArray("[$marker]")))
            open("https://www.bilibili.com/video/$video/?p=2")
        }
        NativeStorage(context, database).use {
            val history = it.history
            history.remove("bilibili|$video|102")
            val item = JSONArray(history.list("第一段")).getJSONObject(0)
            assertEquals(key, item.getString("clipKey"))
            assertEquals("演示 · P1 第一段", item.getString("title"))
            assertEquals("第一句字幕", JSONArray(history.loadHighlights(key)).getJSONObject(0).getString("text"))
        }
        withReader {
            val snapshot = JSONObject(open(video).json).getJSONObject("snapshot")
            val actual = snapshot.getJSONArray("highlights").getJSONObject(0)
            assertEquals("h1", actual.getString("id"))
            assertEquals(0, actual.getInt("subtitleIndex"))
            assertEquals(100, actual.getLong("createdAt"))
        }
    }

    @Test
    fun clearingDerivedDataRemovesVisibleHistoryButKeepsSavedHighlights() = runBlocking {
        withReader {
            val store = ReaderStore(context, this, UiBootstrapPrefs(context))
            try {
                assertEquals(key, store.openVideo(video).getOrThrow().clipKey)
                val mark = """[{"id":"h1","text":"第一句字幕","source":"subtitle","from":1}]"""
                dispatch("saveHighlights", JSONArray().put(key).put(JSONArray(mark)))
                assertEquals(1, store.refreshHistory("第一段").getOrThrow().size)
                assertEquals(key, store.history.value.single().clipKey)
                assertEquals(0L, store.clearDerivedCache().getOrThrow())
                assertTrue(store.history.value.isEmpty())
                assertEquals("h1", JSONArray(storage.history.loadHighlights(key)).getJSONObject(0).getString("id"))
            } finally {
                store.close()
            }
        }
    }

    @Test
    fun browsingDoesNotTouchCacheAndRemovingOnePartPreservesAssets() = runBlocking {
        withReader {
            open(video)
            open("https://www.bilibili.com/video/$video/?p=2")
            storage.persist("user-asset", listOf(
                LocalRecord("androidDraft:$key", "\"复盘\""),
                LocalRecord("androidConversation:$key:1", """{"title":"追问"}""")
            ))
            storage.history.saveOverview(key, """{"summary":"摘要","chapters":[]}""")
        }
        val before = NativeStorage(context, database).use { it.metadata() }
        withReader {
            assertEquals(0, JSONArray(dispatch("listHistory", JSONArray().put("复盘"))).length())
            val result = JSONArray(dispatch("listHistory", JSONArray().put("摘要")))
            assertEquals(1, result.length())
            val first = result.getJSONObject(0)
            assertTrue(first.getBoolean("hasChat"))
            assertTrue(first.getBoolean("hasOverview"))
            assertEquals("https://i0.hdslb.com/bfs/archive/demo.jpg", first.optString("coverUrl"))
        }
        NativeStorage(context, database).use { assertEquals(before, it.metadata()) }
        withReader {
            val restored = JSONObject(open(video).json).getJSONObject("snapshot")
            assertEquals("摘要", restored.getJSONObject("overview").getString("summary"))
            dispatch("deleteHistory", JSONArray().put(key))
            val remaining = JSONArray(dispatch("listHistory", JSONArray()))
            assertEquals(1, remaining.length())
            assertEquals("bilibili|$video|102", open(remaining.getJSONObject(0).getString("input")).clipKey)
            val reopened = JSONObject(open(video).json).getJSONObject("snapshot")
            assertTrue(reopened.isNull("overview"))
            assertEquals(2, JSONArray(dispatch("listHistory", JSONArray())).length())
        }
        NativeStorage(context, database).use {
            assertEquals("\"复盘\"", it.read("user-asset", "androidDraft:$key"))
            val conversation = JSONObject(checkNotNull(it.read("user-asset", "androidConversation:$key:1")))
            assertEquals("追问", conversation.getString("title"))
        }
    }

    @Test
    fun articleThumbnailsKeepAspectRatioAndStaySeparateFromVideoCovers() = runBlocking {
        val paths = mutableListOf<String>()
        val image = ByteArrayOutputStream().use { out ->
            Bitmap.createBitmap(9, 16, Bitmap.Config.ARGB_8888).compress(Bitmap.CompressFormat.PNG, 100, out)
            out.toByteArray()
        }
        val images = OkHttpClient.Builder().proxy(Proxy.NO_PROXY).addInterceptor { chain ->
            paths.add(chain.request().url.encodedPath)
            chain.request().reply(200, image, "Content-Type", "image/png")
        }.build()
        val path = "/bfs/new_dyn/${UUID.randomUUID()}.png"
        val raw = "https://i0.hdslb.com$path"
        assertNotNull(BiliCoverImageLoader.load(context, raw, images, article = true))
        assertNotNull(BiliCoverImageLoader.load(context, raw, images))
        assertNotNull(BiliCoverImageLoader.load(context, "https://i1.biliimg.com$path", images, article = true))
        assertNull(BiliCoverImageLoader.load(context, "https://i1.biliimg.com.example.org$path", images, article = true))
        assertEquals(listOf("$path@640w.webp", "$path@480w_270h_1c.webp", "$path@640w.webp"), paths)
    }

    @Test
    fun cancellingFirstCoverSubscriberKeepsSharedDownloadAlive() = runBlocking {
        val coverUrl = "https://i0.hdslb.com/bfs/archive/shared-cover.jpg"
        val png = ByteArrayOutputStream().use { out ->
            Bitmap.createBitmap(16, 9, Bitmap.Config.ARGB_8888).compress(Bitmap.CompressFormat.PNG, 100, out)
            out.toByteArray()
        }
        val started = CompletableDeferred<Unit>()
        val release = CountDownLatch(1)
        val requests = AtomicInteger()
        val imageClient = OkHttpClient.Builder().proxy(Proxy.NO_PROXY).addInterceptor { chain ->
            requests.incrementAndGet()
            started.complete(Unit)
            check(release.await(10, TimeUnit.SECONDS))
            chain.request().reply(200, png, "Content-Type", "image/png")
        }.build()
        BiliCoverImageLoader.clearCache(context)
        try {
            withTimeout(10_000) {
                val first = async { BiliCoverImageLoader.load(context, coverUrl, imageClient) }
                started.await()
                val second = async(start = CoroutineStart.UNDISPATCHED) {
                    BiliCoverImageLoader.load(context, coverUrl, imageClient)
                }
                first.cancel()
                release.countDown()
                assertNotNull(second.await())
                assertEquals(1, requests.get())
            }
        } finally {
            release.countDown()
            BiliCoverImageLoader.clearCache(context)
        }
    }

    @Test
    fun conversationSummariesReadLegacyDatesAndPreferCurrentFields() {
        val summaries = ConversationSummaryModel.listFromJson(
            """[null,{"id":"old","updatedAtMs":"123","contextKey":"general","messageCount":"2","extra":true},
                {"id":"new","updatedAt":456,"updatedAtMs":123,"title":null},
                {"id":"partial","updatedAt":"bad","updatedAtMs":789,"messageCount":"?"},
                {"id":"reversed","updatedAtMs":123,"updatedAt":"456"},
                {"id":"zero","updatedAt":0,"updatedAtMs":789},
                {"id":"missing","updatedAtMs":"321","updatedAt":null}]"""
        )
        assertEquals(listOf(123L, 456L, 789L, 456L, 0L, 321L), summaries.map { it.updatedAtMs })
        assertEquals(2, summaries[0].messageCount)
        assertEquals(false, summaries[0].isVideoContext)
        assertEquals("新对话", summaries[1].title)
        assertEquals(0, summaries[2].messageCount)
    }

    @Test
    fun legacyHistoryWithoutCoverAndCoverImageLoaderCacheLifecycle() = runBlocking {
        val legacy = HistoryItem.listFromJson(
            """[{"input":"https://www.bilibili.com/video/BV1legacy","title":"旧记录","author":"UP","clipKey":"bilibili|BV1legacy|1"}]"""
        ).single()
        assertEquals("", legacy.coverUrl)

        assertNotNull(BiliCoverImageLoader.normalizeCoverUrl("http://i0.hdslb.com/bfs/archive/a.jpg"))
        assertNotNull(BiliCoverImageLoader.normalizeCoverUrl("//i1.hdslb.com/bfs/archive/b.png"))
        assertNull(BiliCoverImageLoader.normalizeCoverUrl("https://evil.example.com/a.jpg"))
        assertNull(BiliCoverImageLoader.normalizeCoverUrl("https://i0.hdslb.com:8443/bfs/archive/a.jpg"))

        BiliCoverImageLoader.clearCache(context)
        val pngBytes = ByteArrayOutputStream().use { out ->
            Bitmap.createBitmap(16, 9, Bitmap.Config.ARGB_8888).compress(Bitmap.CompressFormat.PNG, 100, out)
            out.toByteArray()
        }
        val hits = AtomicInteger(0)
        var capturedUserAgent = ""
        var capturedReferer = ""
        var capturedPath = ""
        val imageClient = OkHttpClient.Builder().proxy(Proxy.NO_PROXY).addInterceptor { chain ->
            val request = chain.request()
            hits.incrementAndGet()
            capturedUserAgent = request.header("User-Agent").orEmpty()
            capturedReferer = request.header("Referer").orEmpty()
            capturedPath = request.url.encodedPath
            request.reply(200, pngBytes, "Content-Type", "image/png")
        }.build()

        val coverUrl = "https://i0.hdslb.com/bfs/archive/test-cover.jpg"
        val first = BiliCoverImageLoader.load(context, coverUrl, imageClient)
        assertNotNull(first)
        assertEquals(1, hits.get())
        assertEquals(BILI_USER_AGENT, capturedUserAgent)
        assertEquals(BILI_REFERER, capturedReferer)
        assertEquals("/bfs/archive/test-cover.jpg@480w_270h_1c.webp", capturedPath)

        val fromMemory = BiliCoverImageLoader.load(context, coverUrl, imageClient)
        assertNotNull(fromMemory)
        assertEquals(1, hits.get())

        // Android 10–13 在前台内存不足时会发送比 UI_HIDDEN 更低的级别。
        @Suppress("DEPRECATION")
        val runningLow = ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW
        BiliCoverImageLoader.onTrimMemory(runningLow)
        assertNull(BiliCoverImageLoader.peekMemory(coverUrl))
        val fromDisk = BiliCoverImageLoader.load(context, coverUrl, imageClient)
        assertNotNull(fromDisk)
        assertEquals(1, hits.get())

        assertNotNull(BiliCoverImageLoader.peekMemory(coverUrl))
        BiliCoverImageLoader.onTrimMemory(ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN)
        assertNull(BiliCoverImageLoader.peekMemory(coverUrl))
        assertNotNull(BiliCoverImageLoader.load(context, coverUrl, imageClient))
        assertEquals(1, hits.get())

        val diskDir = File(context.cacheDir, "video-covers")
        assertTrue(diskDir.listFiles()?.isNotEmpty() == true)
        BiliCoverImageLoader.clearCache(context)
        assertNull(BiliCoverImageLoader.peekMemory(coverUrl))
        assertTrue(diskDir.listFiles().isNullOrEmpty())
    }
}
