package com.biliscript.reader

import androidx.compose.runtime.*
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import com.biliscript.mobile.widgets.AnkiAction
import java.io.File
import java.util.concurrent.Executors
import kotlinx.coroutines.*
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class WidgetStreamingTest {
    private class Stream(first: String, second: String? = null) {
        private val replies = ArrayDeque(listOfNotNull(first, second))
        private val pauseAt = replies.size
        private var reads = 0
        val paused = CompletableDeferred<Unit>()
        val resume = CompletableDeferred<Unit>()
        val visits = mutableListOf<Double?>()
        val exports = mutableListOf<Pair<ReaderFile, AnkiAction>>()
        lateinit var state: ReaderSessionState
        val chat get() = state.chats.values.single()

        private fun reply(url: String, body: ByteArray?): String? {
            if (url != "https://service.test/v1/chat/completions") return null
            check(body != null)
            val content = JsonPrimitive(replies.removeFirst() + "\n\n")
            return """data: {"choices":[{"index":0,"delta":{"content":$content},"finish_reason":null}]}""" +
                "\r\n\r\n" + """data: {"choices":[{"index":0,"delta":{"content":"后续正文"},"finish_reason":"stop"}]}""" +
                "\n\ndata: [DONE]\n\n"
        }

        val replay = Replay(::asset, fixture = ::reply) { number ->
            if (number == pauseAt && ++reads == 2) {
                paused.complete(Unit)
                resume.await()
            }
        }
    }

    private fun withStream(stream: Stream, test: ComposeUiTest.() -> Unit) {
        Executors.newSingleThreadExecutor().asCoroutineDispatcher().use { thread ->
            val reader = CoreReader(thread, stream.replay, ::installPlatform)
            try {
                val clip = runBlocking { reader.open() }
                runDesktopComposeUiTest(width = 900, height = 1280) {
                    setContent {
                        val scope = rememberCoroutineScope()
                        stream.state = remember { ReaderSessionState(clip, null, scope) }
                        val widgets = rememberWidgetReader { block ->
                            withConfigurationWorker({ asset("biliscript-core.js") }, ::installPlatform, block)
                        }
                        CompositionLocalProvider(LocalWidgetReader provides widgets) {
                            ReaderApp(reader, copy = {}, retained = stream.state, onOpenVideo = { stream.visits += it },
                                sendAnki = { file, action -> stream.exports += file to action })
                        }
                    }
                    try {
                        test()
                    } finally {
                        stream.resume.complete(Unit)
                    }
                    assertTrue(stream.replay.idle)
                }
            } finally {
                runBlocking { reader.close() }
            }
        }
    }

    private fun ComposeUiTest.ask() {
        onNodeWithTag("question").performTextInput("解释原文")
        onNodeWithTag("send").performClick()
    }

    @Test fun closedChartSeeksBeforeTheNextStreamEvent() {
        val stream = Stream("""~~~biliscript-chart
            |{"title":"请求量","x":["甲","乙"],"timestamps":[125,150],
            |"series":[{"type":"line","name":"记录数","values":[2,4]}]}
            |~~~""".trimMargin())
        withStream(stream) {
            ask()
            waitUntil(timeoutMillis = 15_000) { stream.paused.isCompleted }
            waitUntil(timeoutMillis = 10_000) {
                onAllNodesWithTag("diagram_chart_plot", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
            }
            onNodeWithContentDescription("跳转到 02:05").assertIsDisplayed().performClick()
            assertEquals(listOf(125.0), stream.visits)
            assertTrue(stream.chat.busy)
            stream.resume.complete(Unit)
            waitUntil(timeoutMillis = 15_000) { !stream.chat.busy }
            onNodeWithTag("diagram_chart_plot", useUnmergedTree = true).assertIsDisplayed()
            onNodeWithText("后续正文", substring = true).assertIsDisplayed()
            assertFalse(stream.chat.turns.single().stopped)
        }
    }

    @Test fun previousCardsExportBeforeTheNextReplyIsStopped() {
        val fixture = File("../../tests/fixtures/native-widgets/widget-contract.json").readText().asObject()
        val stream = Stream("~~~biliscript-cards\n" + fixture.string("cards") + "\n~~~", "待停止的回答")
        withStream(stream) {
            ask()
            waitUntil(timeoutMillis = 15_000) {
                !stream.chat.busy && onAllNodesWithTag("widget_cards_share_tsv").fetchSemanticsNodes().isNotEmpty()
            }
            ask()
            waitUntil(timeoutMillis = 15_000) { stream.paused.isCompleted }
            onNodeWithTag("widget_cards_share_tsv").assertIsDisplayed().performClick()
            waitUntil(timeoutMillis = 10_000) { stream.exports.isNotEmpty() }
            val expected = ReaderFile(fixture.string("filename"), fixture.string("content"))
            assertEquals(expected to AnkiAction.SHARE, stream.exports.single())
            assertTrue(stream.chat.busy)
            onNodeWithTag("stop").performClick()
            waitUntil(timeoutMillis = 15_000) { !stream.chat.busy }
            assertTrue(stream.chat.turns.last().stopped)
            assertFalse(stream.chat.turns.first().stopped)
            assertEquals(1, stream.exports.size)
        }
    }
}
