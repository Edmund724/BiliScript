package com.biliscript.reader

import androidx.compose.ui.graphics.toAwtImage
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import com.biliscript.mobile.chat.ChatComposerDraft
import com.biliscript.mobile.chat.MobileChat
import com.biliscript.mobile.chat.VideoChatContext
import com.biliscript.mobile.core.JsRuntimePort
import com.biliscript.mobile.reader.formatTimestampSeconds
import com.biliscript.mobile.sample.SampleTheme
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger
import javax.imageio.ImageIO
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class VideoContextTest {
    private fun observingModelRequests(requests: AtomicInteger) = Replay(::asset, fixture = { url, _ ->
        if (url.endsWith("/chat/completions")) requests.incrementAndGet()
        null
    }) { yield() }

    @Test fun publicVideoQuotesTheSelectedCueAndOnlySendsAfterExplicitSubmit() {
        val requests = AtomicInteger()
        val replay = observingModelRequests(requests)
        val source = object : ReaderSource by replay {
            var network: ReaderSource = replay
            override fun bind(js: JsRuntimePort, generationModel: () -> ChatModel) = network.bind(js, generationModel)
        }
        Executors.newSingleThreadExecutor().asCoroutineDispatcher().use { dispatcher ->
            val reader = CoreReader(dispatcher, source, ::installPlatform)
            try {
                val video = runBlocking { reader.open() }
                val track = video.tracks.first()
                val cue = track.cues[1]
                val draft = "请解释这句话"
                source.network = replay.forQuestion(draft, track.copy(code = "zh"), 1)
                runDesktopComposeUiTest(width = 320, height = 720) {
                    setContent {
                        ReaderApp(reader, prepared = video, copy = {}, onModels = {}, fontSizeScale = 130)
                    }
                    onNodeWithTag("reader-tab").performClick()
                    onNodeWithTag("subtitle_cue_body_1").performClick()
                    onNodeWithTag("chat-tab").performClick()
                    onNodeWithTag("question").performTextInput(draft)
                    onNodeWithTag("context").assertIsDisplayed().performClick()
                    waitUntil(timeoutMillis = 15_000) {
                        requests.get() > 0 || onAllNodesWithTag("reader_chat_quote_banner").fetchSemanticsNodes().isNotEmpty()
                    }
                    assertEquals("引用当前字幕不应发送模型请求", 0, requests.get())
                    onNodeWithTag("reader_chat_quote_banner")
                        .assert(hasAnyDescendant(hasText("引用字幕 · ${formatTimestampSeconds(cue.from)}", substring = true)))
                        .assert(hasAnyDescendant(hasText(cue.content.trim())))
                    onNodeWithTag("question").assertTextContains(draft)
                    onNodeWithTag("answer-0").assertDoesNotExist()
                    onNodeWithTag("reader_chat_quote_clear").performClick()
                    onNodeWithTag("reader_chat_quote_banner").assertDoesNotExist()
                    onNodeWithTag("context").assertContentDescriptionEquals("引用字幕").performClick()
                    onNodeWithTag("reader-tab").performClick()
                    onNodeWithTag("chat-tab").performClick()
                    onNodeWithTag("reader_chat_quote_banner").assertIsDisplayed()
                    onNodeWithTag("question").assertTextContains(draft)
                    assertTrue(ImageIO.write(onRoot().captureToImage().toAwtImage(), "png",
                        File("build/video-context-320-130.png")))
                    runOnIdle { assertEquals(0, requests.get()) }
                    onNodeWithTag("send").assertIsEnabled().performClick()
                    waitUntil(timeoutMillis = 15_000) {
                        onAllNodesWithTag("answer-0").fetchSemanticsNodes().isNotEmpty() &&
                            onAllNodesWithTag("send").fetchSemanticsNodes().isNotEmpty()
                    }
                    onNodeWithTag("reader_chat_quote_banner").assertDoesNotExist()
                    runOnIdle {
                        assertEquals(1, requests.get())
                        val sent = replay.messages.last().jsonObject.string("content")
                        assertTrue(sent.contains(cue.content.trim()))
                        assertTrue(sent.endsWith(draft))
                    }
                }
            } finally {
                runBlocking { reader.close() }
            }
        }
    }

    @Test fun hostWithoutAQuoteHandlerDoesNotOfferAnAutomaticPrompt() {
        runDesktopComposeUiTest(width = 360, height = 700) {
            setContent {
                SampleTheme {
                    MobileChat(
                        turns = emptyList(), busy = false, draft = ChatComposerDraft(), error = null, conversationKey = "clip",
                        onDraft = {}, onSubmit = {}, onEdit = { _, _ -> },
                        onStop = {}, onRetry = {},
                        video = VideoChatContext(0.0, "中文", "示例", onAsk = { error("未请求提问") }, onJump = {})
                    )
                }
            }
            onNodeWithTag("question").assertIsDisplayed()
            onNodeWithTag("context").assertDoesNotExist()
        }
    }
}
