package com.biliscript.reader

import androidx.compose.runtime.*
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.theme.ReaderThemeMode
import java.util.concurrent.Executors
import kotlinx.coroutines.*
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class StreamingComposerTest {
    private class Searches {
        val second = CompletableDeferred<Unit>()
        val finish = CompletableDeferred<Unit>()
        private var calls = 0

        suspend fun read(number: Int) {
            when (number) {
                2 -> second.await()
                3 -> finish.await()
            }
        }

        fun response(url: String, body: ByteArray?): String? = when (url) {
            "https://service.test/v1/chat/completions" -> {
                val delta = when (val index = ++calls) {
                    1, 2 -> {
                        val args = JsonPrimitive("""{"query":"资料$index"}""")
                        """{"tool_calls":[{"index":0,"id":"search-$index","type":"function","function":{"name":"web_search","arguments":$args}}]}"""
                    }
                    else -> """{"content":"核对完毕。"}"""
                }
                val reason = if (calls <= 2) "tool_calls" else "stop"
                """data: {"choices":[{"index":0,"delta":$delta,"finish_reason":"$reason"}]}""" + "\n\ndata: [DONE]\n\n"
            }
            "https://search.test/search" -> {
                val query = checkNotNull(body).decodeToString().asObject().string("query")
                """{"results":[{"title":"检索$query","content":"正文","url":"https://result.test/$calls"}]}"""
            }
            else -> null
        }
    }

    @Test fun openSourceSheetFollowsFurtherSearchesBeforeAndAfterTheAnswerFinishes() = runBlocking {
        val search = ChatModel("https://search.test", "", "", false, "search", "检索", "custom", "tavily",
            emptyList(), true, false)
        val route = SearchSnapshot(listOf(search), enabled = true, activeId = search.providerId, allowPaid = false)
        val server = Searches()
        val replay = Replay(::asset, server::response, nextFrame = server::read)
        replay.model = SavedModels(listOf(checkNotNull(replay.model)), 0, emptyList(), route).current
        Executors.newSingleThreadExecutor().asCoroutineDispatcher().use { thread ->
            val reader = CoreReader(thread, replay, ::installPlatform)
            try {
                val clip = reader.open()
                runDesktopComposeUiTest(width = 390, height = 844) {
                    lateinit var chat: ChatState
                    setContent {
                        val scope = rememberCoroutineScope()
                        chat = remember { ChatState(reader, scope, clip.tracks.first(), null) { 0L } }
                        SampleTheme(ReaderThemeMode.LIGHT) { chat.Chat(0, clip.title, clip.duration, null, null) {} }
                    }
                    onNodeWithTag("question").performTextInput("分别核对两份资料")
                    onNodeWithTag("send").performClick()
                    try {
                        waitUntil(timeoutMillis = 15_000) {
                            onAllNodesWithTag("chat_search_sources_toggle").fetchSemanticsNodes().isNotEmpty()
                        }
                        onNodeWithTag("chat_search_sources_toggle").performClick()
                        onNodeWithTag("chat_search_source_item_0").assertTextContains("检索资料1")
                        onNodeWithTag("chat_search_source_item_1").assertDoesNotExist()
                        server.second.complete(Unit)
                        waitUntil(timeoutMillis = 15_000) { chat.turns.single().toolSteps.count { it.sources.isNotEmpty() } == 2 }
                        assertTrue(chat.busy)
                        onNodeWithTag("chat_search_source_item_1").assertIsDisplayed().assertTextContains("检索资料2")
                    } finally {
                        server.second.complete(Unit)
                        server.finish.complete(Unit)
                        waitUntil(timeoutMillis = 15_000) { !chat.busy }
                    }
                    assertEquals("核对完毕。", chat.turns.single().answer)
                    onNodeWithTag("chat_search_source_item_0").assertTextContains("检索资料1")
                    onNodeWithTag("chat_search_source_item_1").assertTextContains("检索资料2")
                    assertTrue(replay.idle)
                }
            } finally {
                reader.close()
            }
        }
    }
}
