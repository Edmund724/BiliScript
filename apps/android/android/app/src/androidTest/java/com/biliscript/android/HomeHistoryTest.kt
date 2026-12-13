package com.biliscript.android

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.net.Proxy
import java.util.UUID
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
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
            "/x/web-interface/view" -> """{"bvid":"$video","aid":42,"title":"演示","pages":[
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

    private suspend fun inspect(script: String): String {
        NativeStorage(context, database).use { storage ->
            val runtime = CoreRuntime(context) { storage.bind(this) }
            return try {
                runtime.evaluate("(async () => { const s = biliscriptCore.storage; $script })()")
            } finally {
                runtime.close()
            }
        }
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
    fun browsingDoesNotTouchCacheAndRemovingOnePartPreservesAssets() = runBlocking {
        withReader {
            open(video)
            open("https://www.bilibili.com/video/$video/?p=2")
        }
        val metadata = "return JSON.stringify(await s.listCacheEntries());"
        val before = inspect("""
            await s.setMany("user-asset", {
              "androidDraft:$key": "复盘",
              "androidConversation:$key:1": { title: "追问" }
            });
            await s.writeCacheEntry("androidOverview:$key", { summary: "摘要", chapters: [], quotes: [] },
              { family: "androidOverview:", clipKey: "$key" });
            $metadata
        """)
        withReader {
            val result = JSONArray(dispatch("listHistory", JSONArray().put("复盘")))
            assertEquals(1, result.length())
            assertTrue(result.getJSONObject(0).getBoolean("hasChat"))
            assertTrue(result.getJSONObject(0).getBoolean("hasOverview"))
        }
        assertEquals(before, inspect(metadata))
        withReader {
            val restored = JSONObject(open(video).json).getJSONObject("snapshot")
            assertEquals("摘要", restored.getJSONObject("overview").getString("summary"))
            assertEquals("复盘", restored.getString("noteDraft"))
            dispatch("deleteHistory", JSONArray().put(key))
            val remaining = JSONArray(dispatch("listHistory", JSONArray()))
            assertEquals(1, remaining.length())
            assertEquals("bilibili|$video|102", open(remaining.getJSONObject(0).getString("input")).clipKey)
            val reopened = JSONObject(open(video).json).getJSONObject("snapshot")
            assertTrue(reopened.isNull("overview"))
            assertEquals("复盘", reopened.getString("noteDraft"))
            assertEquals(2, JSONArray(dispatch("listHistory", JSONArray())).length())
        }
        assertEquals("追问", inspect("""return (await s.get("user-asset", "androidConversation:$key:1")).title;"""))
    }
}
