package com.biliscript.reader

import androidx.compose.ui.graphics.toAwtImage
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import com.biliscript.mobile.chat.ChatComposerDraft
import com.biliscript.mobile.chat.MobileChat
import com.biliscript.mobile.chat.MobileChatTurn
import com.biliscript.mobile.richmedia.TAG_RICH_MEDIA_IMAGE
import com.biliscript.mobile.richmedia.TAG_RICH_MEDIA_SKELETON
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.theme.ReaderThemeMode
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class ChatDiagramTest {
    private fun SemanticsNodeInteraction.pixels(): IntArray {
        val image = captureToImage().toAwtImage()
        return image.getRGB(0, 0, image.width, image.height, null, 0, image.width)
    }

    @Test fun returningToAStreamingAnswerShowsTheSameDiagram() =
        runDesktopComposeUiTest(width = 390, height = 760) {
            val diagram = """<svg viewBox="0 0 320 160"><circle cx="224" cy="28" r="13" fill="#Aa3366"/></svg>"""
            val turns = List(25) { MobileChatTurn("第 ${it + 1} 段", answer = "回顾之前的数据。") } +
                MobileChatTurn("画出这一周的变化", answer = "~~~svg\n$diagram\n~~~\n\n周四达到峰值。")
            setContent {
                SampleTheme(ReaderThemeMode.LIGHT) {
                    MobileChat(
                        turns = turns, busy = true, draft = ChatComposerDraft(), error = null, conversationKey = "走势",
                        onDraft = {}, onSubmit = {}, onEdit = { _, _ -> },
                        onStop = {}, onRetry = {}
                    )
                }
            }
            val messages = onNodeWithTag("reader_chat_messages")
            val image = onNodeWithTag(TAG_RICH_MEDIA_IMAGE, useUnmergedTree = true)
            messages.performScrollToIndex(turns.lastIndex * 2)
            onNodeWithTag(TAG_RICH_MEDIA_SKELETON, useUnmergedTree = true).assertDoesNotExist()
            val initial = image.assertIsDisplayed().pixels()
            assertTrue(0xffaa3366.toInt() in initial)
            messages.performScrollToIndex(0)
            image.assertDoesNotExist()
            messages.performScrollToIndex(turns.lastIndex * 2)
            onNodeWithTag(TAG_RICH_MEDIA_SKELETON, useUnmergedTree = true).assertDoesNotExist()
            assertArrayEquals(initial, image.assertIsDisplayed().pixels())
        }
}
