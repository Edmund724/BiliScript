package com.biliscript.reader

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.toAwtImage
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import com.biliscript.mobile.markdown.MarkdownView
import com.biliscript.mobile.markdown.TAG_MARKDOWN_CODE_COPY
import com.biliscript.mobile.markdown.TAG_MARKDOWN_ROOT
import com.biliscript.mobile.markdown.TAG_MARKDOWN_TABLE
import com.biliscript.mobile.richmedia.TAG_RICH_MEDIA_FALLBACK
import com.biliscript.mobile.richmedia.TAG_RICH_MEDIA_SKELETON
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.theme.ReaderPalette
import com.biliscript.mobile.theme.ReaderThemeMode
import com.biliscript.mobile.widgets.TAG_WIDGET_FALLBACK_CARD
import com.biliscript.mobile.widgets.TAG_WIDGET_STREAMING_SKELETON
import java.io.File
import javax.imageio.ImageIO
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class MarkdownRenderingTest {
    @Test fun streamingReplyKeepsTimestampAndTableLinksWhenCodeFinishes() {
        runDesktopComposeUiTest(width = 320, height = 640) {
            val jumps = mutableListOf<Double>()
            val links = mutableListOf<String>()
            var live by mutableStateOf(true)
            var reply by mutableStateOf("**回顾** [01:25]\n\n| 资料 | 进度 |\n| --- | --- |\n| [原文](https://example.org/lesson) | 20% |")
            setContent {
                SampleTheme(ReaderThemeMode.DARK, ReaderPalette.EDITORIAL, 130) {
                    MarkdownView(
                        markdown = reply,
                        isStreaming = live,
                        onJumpToTime = { jumps.add(it) },
                        onOpenUrl = { links.add(it) },
                        selectable = true
                    )
                }
            }
            onNodeWithTag(TAG_MARKDOWN_TABLE).assertIsDisplayed()
            onNodeWithText("回顾", substring = true).performFirstLinkClick()
            runOnIdle { reply += "\n\n~~~kotlin\nval total = 20" }
            onNodeWithText("生成中").assertIsDisplayed()
            runOnIdle {
                reply += "\n~~~\n\n- [x] 记录进度"
                live = false
            }
            onNodeWithText("生成中").assertDoesNotExist()
            onNodeWithTag(TAG_MARKDOWN_CODE_COPY).assertIsDisplayed()
            onNodeWithText("原文").performFirstLinkClick()
            assertEquals(listOf(85.0), jumps)
            assertEquals(listOf("https://example.org/lesson"), links)
            val code = onNodeWithText("val total = 20").assertIsDisplayed().fetchSemanticsNode()
            assertTrue(code.config[SemanticsProperties.Text].single().spanStyles.isNotEmpty())
            onNodeWithText("记录进度").assertIsDisplayed()
            val file = File("build/reports/markdown-screenshots/streamed-reply.png")
            file.parentFile.mkdirs()
            assertTrue(ImageIO.write(onNodeWithTag(TAG_MARKDOWN_ROOT).captureToImage().toAwtImage(), "png", file))
        }
    }

    @Test fun appendingTextAndStoppingKeepsExpandedCodeInPlace() {
        runDesktopComposeUiTest(width = 390, height = 1080) {
            var streaming by mutableStateOf(true)
            var reply by mutableStateOf("~~~kotlin\n" + "println(1)\n".repeat(15) + "~~~")
            setContent {
                SampleTheme(ReaderThemeMode.LIGHT) {
                    MarkdownView(markdown = reply, isStreaming = streaming)
                }
            }

            onNodeWithText("展开全部代码").performClick()
            runOnIdle { reply += "\n\n正" }
            onNodeWithText("正").assertIsDisplayed()
            runOnIdle { reply += "文" }
            onNodeWithText("正文").assertIsDisplayed()
            runOnIdle { reply += "\n\n~~~js\nlet x" }
            onNodeWithText("生成中").assertIsDisplayed()
            runOnIdle { streaming = false }
            onNodeWithText("生成中").assertDoesNotExist()
            onNodeWithText("let x").assertIsDisplayed()
            onNodeWithText("收起代码").assertIsDisplayed()
        }
    }

    @Test fun unrenderableGraphicsKeepSourceVisibleUntilRetry() {
        runDesktopComposeUiTest(width = 600, height = 844) {
            var reply by mutableStateOf("行内公式 \$x^2\$。\n\n\$\$y=x^2\$\$\n\n~~~mermaid\ninvalid\nA-->B")
            setContent {
                SampleTheme(ReaderThemeMode.LIGHT) {
                    MarkdownView(markdown = reply, isStreaming = true, selectable = true)
                }
            }
            onNodeWithText("行内公式 \$x^2\$。").assertIsDisplayed()
            onNodeWithTag(TAG_RICH_MEDIA_FALLBACK).assertTextContains("y=x^2")
            onNodeWithTag(TAG_RICH_MEDIA_SKELETON).assertIsDisplayed()
            runOnIdle { reply += "\n~~~\n\n~~~biliscript-quiz\n考题" }
            onNodeWithTag(TAG_RICH_MEDIA_SKELETON).assertDoesNotExist()
            onNodeWithText("A-->B", substring = true).assertIsDisplayed()
            onNodeWithTag(TAG_WIDGET_STREAMING_SKELETON).assertIsDisplayed()
            runOnIdle { reply += "\n~~~" }
            onNodeWithTag(TAG_WIDGET_FALLBACK_CARD).assertIsDisplayed()
            onNodeWithText("考题").assertIsDisplayed()
            runOnIdle { reply = "重新生成的回答" }
            onNodeWithText("重新生成的回答").assertIsDisplayed()
            onNodeWithTag(TAG_WIDGET_FALLBACK_CARD).assertDoesNotExist()
            onNodeWithTag(TAG_RICH_MEDIA_FALLBACK).assertDoesNotExist()
        }
    }
}
