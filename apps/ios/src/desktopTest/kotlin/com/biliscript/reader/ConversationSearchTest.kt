package com.biliscript.reader

import androidx.compose.runtime.*
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import com.biliscript.mobile.chat.ConversationEntry
import com.biliscript.mobile.chat.ConversationHistoryButton
import com.biliscript.mobile.chat.GeneralChatWorkspace
import com.biliscript.mobile.chat.LocalVideoHistory
import com.biliscript.mobile.chat.rememberConversationDrawerState
import com.biliscript.mobile.chat.rememberConversationSearch
import com.biliscript.mobile.reader.VideoConversation
import com.biliscript.mobile.reader.VideoConversationArchive
import com.biliscript.mobile.sample.SampleTheme
import java.util.concurrent.Executors
import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class ConversationSearchTest {
    private class Shelf : VideoConversationArchive {
        override fun listVideoConversations() = listOf(
            VideoConversation("playing", "en", "最后一问", 2.0, 4),
            VideoConversation("other", "zh", "旧记录", 1.0, 2)
        )
        override fun read(clip: String, track: String) = when (clip) {
            "playing" -> """{"turns":[{"question":"原文","answer":"第一轮   答复"},
                {"question":"最后一问","answer":"最近一轮"}]}"""
            else -> "{"
        }
        override fun visit(clip: String, title: String, author: String, url: String, coverUrl: String) = null
        override fun select(clip: String, track: String, seconds: Double) = Unit
        override fun deleteVideoConversation(clip: String, track: String) = false
        override fun readOverview(clip: String, track: String, revision: String) = null
        override fun cacheOverview(clip: String, track: String, revision: String, data: String) = false
        override fun save(clip: String, track: String, data: String, preview: String, conversationChanged: Boolean) = false
    }

    @Test fun unrelatedUnreadableNotesDoNotHideMatchesOnTheCurrentVideo() = runBlocking {
        val shelf = Shelf()
        withConfigurationWorker({ asset("biliscript-core.js") }, ::installPlatform) {
            val keyword = "第一轮   答复"
            val rows = videoConversations(shelf, keyword, videoKey = "playing")
            assertNotNull(rows)
            val match = checkNotNull(rows).single()
            assertEquals("en", match.track)
            assertEquals("第一轮 答复", match.preview)
            assertEquals(keyword, match.matchedQuery)
            assertNull(videoConversations(shelf, keyword))
        }
    }

    private fun ComposeUiTest.awaitLabel(label: String) {
        waitUntil(timeoutMillis = 10_000) { onAllNodesWithText(label).fetchSemanticsNodes().isNotEmpty() }
        onNodeWithText(label).assertIsDisplayed()
    }

    @Test fun scopeAndKeywordChangesKeepOnlyTheWorkerMatchForTheActiveSearch() =
        runDesktopComposeUiTest(width = 390, height = 740) {
            val shelf = Shelf()
            setContent {
                SampleTheme {
                    val drawer = rememberConversationDrawerState("playing")
                    var query by remember { mutableStateOf("") }
                    val matches = if (!drawer.open) null else rememberConversationSearch(
                        shelf, 1, query, drawer.videoScope
                    ) { term, scope ->
                        if (term.isEmpty()) shelf.conversationRows(scope)
                        else withConfigurationWorker({ asset("biliscript-core.js") }, ::installPlatform) {
                            videoConversations(shelf, term, scope)
                        }
                    }
                    val items = matches?.items.orEmpty().map {
                        ConversationEntry(it.id, "视频", it.preview, videoKey = it.clip, matchedQuery = it.matchedQuery)
                    }
                    GeneralChatWorkspace(
                        title = "", items = items, currentId = null, query = query, onQueryChange = { query = it },
                        onNew = {}, onOpen = {}, itemActions = {}, videoKey = "playing", drawer = drawer,
                        historyBusy = matches?.loading == true, historyError = "无法读取历史".takeIf { matches?.failed == true }
                    ) {
                        ConversationHistoryButton(checkNotNull(LocalVideoHistory.current))
                    }
                }
            }
            onNodeWithTag("unified_chat_drawer_button").performClick()
            onNodeWithText("当前视频").performClick()
            val search = onNodeWithTag("unified_chat_drawer_search")
            search.performTextInput("第一轮   答复")
            awaitLabel("第一轮 答复")
            onNodeWithText("全部").performClick()
            awaitLabel("无法读取历史")
            onNodeWithText("第一轮 答复").assertDoesNotExist()
            onNodeWithText("当前视频").performClick()
            search.performTextReplacement("最近")
            awaitLabel("最近一轮")
            onNodeWithText("无法读取历史").assertDoesNotExist()
            onNodeWithText("第一轮 答复").assertDoesNotExist()
        }

    @Test fun leavingHistoryWhileTheChatWorkerIsBusyCancelsOnlyTheLookup() = runBlocking {
        withTimeout(30_000) {
            val started = CompletableDeferred<Unit>()
            val resume = CompletableDeferred<Unit>()
            val source = Replay(::asset) {
                started.complete(Unit)
                resume.await()
            }
            Executors.newSingleThreadExecutor().asCoroutineDispatcher().use { thread ->
                val reader = CoreReader(thread, source, ::installPlatform, TestChatArchive())
                try {
                    reader.saveGeneral("saved", TurnHistory(Turn("历史问题", 0.0, "原来的回答")))
                    val chats = GeneralConversations(reader, this) { 0L }
                    chats.current.ask("保持生成")
                    try {
                        started.await()
                        val lookup = launch(start = CoroutineStart.UNDISPATCHED) { chats.refresh("历史") }
                        assertTrue(chats.listing)
                        lookup.cancelAndJoin()
                        assertFalse(chats.listing)
                        assertTrue(chats.current.busy)
                    } finally {
                        resume.complete(Unit)
                        chats.current.awaitReply()
                    }
                    assertTrue(chats.history.isEmpty())
                    assertFalse(chats.current.turns.single().stopped)
                    assertTrue(source.idle)
                } finally {
                    reader.close()
                }
            }
        }
    }
}
