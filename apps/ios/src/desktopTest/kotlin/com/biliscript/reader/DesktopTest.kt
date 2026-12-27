package com.biliscript.reader

import androidx.compose.ui.graphics.toAwtImage
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import java.io.File
import javax.imageio.ImageIO
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class DesktopTest {
    private fun ComposeUiTest.waitFor(tag: String) {
        waitUntil(timeoutMillis = 15000) { onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty() }
    }

    @Test fun selectedSubtitlesKeepDraftAndVideoOrder() {
        val track = Transcript("zh", listOf(
            Cue(7.9, 9.0, " 第一段 "), Cue(9.0, 12.0, "跳过"), Cue(12.0, 14.0, "末段")
        ))
        val video = Video("id", "测试", "", "https://www.bilibili.com/video/av42?from=x&p=2&t=9#test",
            listOf(track), 15.0)
        assertEquals("测试\n[0:07 - 0:14] 第一段\n末段\nhttps://www.bilibili.com/video/av42?p=2&t=7",
            track.quote(setOf(2, 0))?.share(video))
        assertNull(track.quote(emptySet()))
        DesktopSession { yield() }.use { host ->
            runDesktopComposeUiTest(width = 390, height = 844) {
                setContent { DesktopContent(host.reader) }
                waitFor("workspace")
                onNodeWithTag("chat-tab").performClick()
                onNodeWithTag("question").performTextInput("请解释")
                onNodeWithTag("reader-tab").performClick()
                onNodeWithTag("cue-0").performTouchInput { longClick() }
                onNodeWithTag("subtitles").performScrollToIndex(45)
                onNodeWithTag("cue-45").performClick()
                onNodeWithTag("quote-count").assertTextEquals("已选 2 段")
                onNodeWithTag("ask-quote").performClick()
                onNodeWithTag("question").assertTextContains("请解释", substring = true)
                onNodeWithTag("question").assertTextContains("[0:00", substring = true)
                onNodeWithTag("answer-0").assertDoesNotExist()
                onNodeWithTag("reader-tab").performClick()
                onNodeWithTag("quote-count").assertDoesNotExist()
                onNodeWithTag("cue-0").assertIsDisplayed()
            }
        }
    }

    @Test fun phonePreservesStreamAndSelectionAcrossTabs() {
        val frames = Channel<Unit>(2)
        frames.trySend(Unit)
        frames.trySend(Unit)
        DesktopSession { frames.receiveCatching() }.use { host ->
            runDesktopComposeUiTest(width = 390,height = 844) {
                setContent { DesktopContent(host.reader) }
                waitFor("workspace")
                onNodeWithTag("question").assertDoesNotExist()
                onNodeWithTag("search").performTextInput("AI")
                onNodeWithTag("matches").assertTextEquals("20 段匹配")
                onNodeWithTag("cue-0").performClick()
                assertTrue(ImageIO.write(onRoot().captureToImage().toAwtImage(),"png",File("build/phone-reader.png")))
                onNodeWithTag("chat-tab").performClick()
                onNodeWithTag("example").performClick()
                waitFor("answer-0")
                onNodeWithTag("answer-0").assertTextContains("这条字幕",substring = true)
                onNodeWithTag("reader-tab").performClick()
                onNodeWithTag("matches").assertTextEquals("20 段匹配")
                onNodeWithTag("en").assertIsNotEnabled()
                onNodeWithTag("chat-tab").performClick()
                onNodeWithTag("stop").assertIsDisplayed()
                frames.close()
                waitFor("send")
                onNodeWithTag("answer-0").assertTextContains("20 个阅读段",substring = true)
                assertTrue(ImageIO.write(onRoot().captureToImage().toAwtImage(),"png",File("build/phone-chat.png")))
                onNodeWithTag("reader-tab").performClick()
                onNodeWithTag("en").performClick()
                onNodeWithTag("cue-1").performClick()
                onNodeWithTag("chat-tab").performClick()
                onNodeWithTag("answer-0").assertDoesNotExist()
                onNodeWithTag("selected").assertTextEquals("已选 0:09")
                onNodeWithTag("context").performClick()
                waitFor("answer-0")
                waitFor("send")
                onNodeWithTag("answer-0").assertTextContains("EN-5",substring = true)
            }
        }
    }

    @Test fun searchSwitchSelectAndSend() {
        DesktopSession { yield() }.use { host ->
            runDesktopComposeUiTest(width = 1120,height = 760) {
                setContent { DesktopContent(host.reader) }
                waitFor("workspace")
                onNodeWithTag("count").assertTextContains("69 段",substring = true)
                onNodeWithTag("en").performClick()
                onNodeWithTag("count").assertTextContains("51 段",substring = true)
                onNodeWithTag("cue-0").assertTextContains("EN-1",substring = true)
                onNodeWithTag("zh").performClick()
                onNodeWithTag("cue-1").performClick()
                onNodeWithTag("selected").assert(!hasText("已选 0:00"))
                onNodeWithTag("search").performTextInput("AI")
                onNodeWithTag("matches").assertTextEquals("20 段匹配")
                onNodeWithTag("question").performTextInput("查找 AI")
                onNodeWithTag("send").performClick()
                waitFor("answer-0")
                waitFor("send")
                onNodeWithTag("answer-0").assertTextContains("20 个阅读段",substring = true)
                onNodeWithTag("question").performClick()
                assertTrue(ImageIO.write(onRoot().captureToImage().toAwtImage(),"png",File("build/reader.png")))
            }
        }
    }

    @Test fun stopAndRetryFromChat() {
        DesktopSession(pauseAfterFirstEvent()).use { host ->
            runDesktopComposeUiTest(width = 960, height = 470) {
                setContent { DesktopContent(host.reader) }
                waitFor("workspace")
                onNodeWithTag("en").performClick()
                onNodeWithTag("cue-1").performClick()
                onNodeWithTag("context").performClick()
                waitFor("answer-0")
                onNodeWithTag("answer-0").assertTextContains("以下是",substring = true)
                onNodeWithTag("stop").assertExists()
                assertTrue(ImageIO.write(onRoot().captureToImage().toAwtImage(),"png",File("build/partial.png")))
                onNodeWithTag("stop").performClick()
                waitFor("retry-0")
                onNodeWithTag("retry-0").assertIsDisplayed()
                assertEquals(1,host.replay.interrupted)
                onNodeWithTag("retry-0").performClick()
                waitFor("answer-1")
                waitFor("send")
                onNodeWithTag("answer-1").assertTextContains("EN-",substring = true)
                assertFalse(host.replay.messages.any { it.jsonObject.string("role") == "assistant" })
                assertTrue(host.replay.idle)
            }
        }
    }

    @Test fun summaryLivesInChatAndKeepsDraftAcrossChapterJump() {
        DesktopSession { yield() }.use { host ->
            runDesktopComposeUiTest(width = 390, height = 844) {
                setContent { DesktopContent(host.reader) }
                waitFor("workspace")
                onNodeWithTag("summary-tab").assertDoesNotExist()
                onNodeWithTag("search").performTextInput("AI")
                onNodeWithTag("chat-tab").performClick()
                onNodeWithTag("question").performTextInput("保留草稿")
                onNodeWithTag("summarize").performClick()
                waitFor("summary-text")
                onNodeWithTag("summary-text").assertIsDisplayed()
                onNodeWithTag("question").assertTextContains("保留草稿")
                onNodeWithTag("chapter-1").performScrollTo().performClick()
                onNodeWithTag("count").assertTextContains("69 段", substring = true)
                onNodeWithTag("chat-tab").performClick()
                onNodeWithTag("selected").assert(!hasText("已选 0:00"))
                onNodeWithTag("suggestion-0").performScrollTo().performClick()
                waitFor("answer-0")
                waitFor("send")
                onNodeWithTag("answer-0").assertIsDisplayed()
                onNodeWithTag("question").assertTextContains("保留草稿")
                onNodeWithTag("summary-text").performScrollTo().assertIsDisplayed()
            }
        }
    }
}
