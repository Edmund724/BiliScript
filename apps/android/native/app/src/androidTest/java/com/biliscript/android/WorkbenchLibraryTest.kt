package com.biliscript.android

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.biliscript.android.store.LibraryKind
import com.biliscript.android.store.WorkbenchLibrary
import com.biliscript.mobile.core.TEXT_ATTACHMENT_MAX_BYTES
import com.biliscript.mobile.reader.LocalRecord
import java.util.UUID
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class WorkbenchLibraryTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val database = "library-" + UUID.randomUUID() + ".db"
    private val clip = "bilibili|BV1Libraries|41"
    private val other = "bilibili|BV1Libraries|42"
    private val url = "https://www.bilibili.com/video/BV1Libraries?p=1"

    @After
    fun dispose() {
        context.deleteDatabase(database)
    }

    private fun useStorage(block: suspend NativeStorage.(WorkbenchLibrary) -> Unit) = runBlocking {
        NativeStorage(context, database).use { storage ->
            storage.configure(100, listOf(100), emptyList())
            storage.block(WorkbenchLibrary(storage))
        }
    }

    private fun NativeStorage.subtitle(track: String, text: String) {
        val raw = """[{"from":73,"to":80,"content":"$text"}]"""
        val family = "biliscript_subtitle_cache_"
        seedCache(family + track, clip, family, raw, 4L, raw.encodeToByteArray().size.toLong())
    }

    @Test
    fun bookmarkedSourceSurvivesCacheEvictionAndIsReleasedAfterItsLastReference() {
        useStorage { library ->
            history.visit(clip, "第一节", url, "作者", "")
            history.visit(other, "第二节", "$url&next", "作者", "")
            subtitle("raw", "阶段划分")
            val video = library.load("阶段划分").items.single()
            assertEquals(clip, video.clipKey)
            library.toggleFavorite(video)
            library.createTopic("入门", listOf(video))
            library.createTopic("复习", emptyList())
            val review = library.load().topics.last()
            library.addTopicItems(review.id, listOf(video, video))
            clearCache()
        }
        useStorage { library ->
            val saved = library.load()
            val item = saved.items.single()
            assertEquals(url, item.input)
            assertTrue(item.id in saved.favorites)
            assertEquals(setOf(item.id), saved.topics.last().itemIds)
            assertTrue(library.load("阶段划分").items.isEmpty())
            assertTrue(runCatching { library.quote(listOf(item)) }.isFailure)
            library.toggleFavorite(item)
            library.deleteTopic(saved.topics.first().id)
            assertEquals(item.id, library.load().items.single().id)
            library.removeTopicItems(saved.topics.last().id, setOf(item.id))
            assertTrue(library.load().items.isEmpty())
        }
    }

    @Test
    fun searchAndQuotesReadVisibleTextAndRespectSourceRemoval() = useStorage { library ->
        history.visit(clip, "第一节", url, "作者", "")
        history.saveHighlights(clip, """[{"id":"h","text":"分段要点","from":73,"createdAt":1}]""")
        subtitle("raw", "分段字幕")
        val chat = """{"kind":"chat","contextKey":"$clip","id":"a","title":"讨论","messages":[
            {"role":"user","userInput":"分段提问","content":"内部材料"},
            {"role":"assistant","content":"<think>内部思考</think>分段解答"},
            {"role":"tool","content":"内部工具"}
        ]}"""
        persist("user-asset", listOf(LocalRecord("androidConversation:$clip:a", chat)))
        val items = library.load("分段").items
        assertEquals(LibraryKind.entries.toSet(), items.map { it.kind }.toSet())
        assertTrue(library.load("内部").items.isEmpty())
        val quote = library.quote(items)
        assertTrue(quote.contains("分段要点"))
        assertTrue(quote.contains("[1:13] 分段字幕"))
        assertTrue(quote.contains("分段解答"))
        assertFalse(quote.contains("内部"))
        assertFalse(quote.contains(clip))
        library.createTopic("基础", items)
        history.deleteConversation(clip, "a")
        history.saveHighlights(clip, "[]")
        val snapshot = library.load()
        assertEquals(setOf(snapshot.items.single().id), snapshot.topics.single().itemIds)
        assertTrue(runCatching { library.quote(items) }.isFailure)
    }

    @Test
    fun oversizedQuotesKeepAllSelectedSourcesWithinTheTextAttachmentBudget() = useStorage { library ->
        history.visit(clip, "cheese~735", url, "作者", "")
        subtitle("raw", "语言🌐".repeat(30_000))
        history.saveHighlights(clip, """[{"id":"h","text":"附加摘录","createdAt":1}]""")
        val quote = library.quote(library.load().items)
        assertTrue(quote.encodeToByteArray().size <= TEXT_ATTACHMENT_MAX_BYTES)
        assertTrue(quote.contains("内容已截取"))
        assertTrue(quote.contains("附加摘录"))
        assertFalse(quote.contains("cheese~"))
        assertFalse(quote.contains('\uFFFD'))
    }
}
