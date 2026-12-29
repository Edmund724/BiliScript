package com.biliscript.reader

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.toAwtImage
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import com.biliscript.mobile.markdown.MarkdownView
import com.biliscript.mobile.richmedia.*
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.theme.LocalCopyText
import com.biliscript.mobile.theme.ReaderPalette
import com.biliscript.mobile.theme.ReaderThemeMode
import java.io.File
import javax.imageio.ImageIO
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class NativeDiagramTest {
    @Test fun incompleteMermaidAndRejectedSvgCopyUnabridgedSource() =
        runDesktopComposeUiTest(width = 320, height = 620) {
            val partial = "flowchart LR\nA -->"
            val svg = "<svg>\n" + "  <g/>\n".repeat(12) + "  <foreignObject/>\n</svg>"
            var reply by mutableStateOf("~~~mermaid\n$partial")
            var clipboard = ""
            setContent {
                SampleTheme(ReaderThemeMode.DARK, ReaderPalette.EDITORIAL, 130) {
                    CompositionLocalProvider(LocalCopyText provides { { _, text -> clipboard = text; true } }) {
                        MarkdownView(reply, isStreaming = true)
                    }
                }
            }
            onNodeWithTag(TAG_RICH_MEDIA_SKELETON).assertIsDisplayed()
            onNodeWithContentDescription("复制 Mermaid 源码").performClick()
            runOnIdle {
                assertEquals(partial, clipboard)
                reply = "~~~svg\n$svg\n~~~"
            }
            onNodeWithTag(TAG_RICH_MEDIA_FALLBACK).assertIsDisplayed()
            onNodeWithContentDescription("复制 SVG 源码").performClick()
            runOnIdle { assertEquals(svg, clipboard) }
            onNodeWithTag(TAG_RICH_MEDIA_IMAGE).assertDoesNotExist()
            onNodeWithTag(TAG_RICH_MEDIA_EXPAND).assertDoesNotExist()
        }

    @Test fun streamedDiagramOpensInFullscreenAndTracksThemeAndSourceChanges() =
        runDesktopComposeUiTest(width = 390, height = 760) {
            var mode by mutableStateOf(ReaderThemeMode.LIGHT)
            var reply by mutableStateOf("~~~mermaid\nflowchart LR\nA[输入] --> B[结果]")
            setContent { SampleTheme(mode) { MarkdownView(reply, isStreaming = true) } }
            onNodeWithTag(TAG_RICH_MEDIA_IMAGE).assertDoesNotExist()
            runOnIdle { reply += "\n~~~\n\n结果如下" }
            val diagram = onNodeWithTag(TAG_RICH_MEDIA_IMAGE)
            val light = diagram.picture("mermaid-light")
            runOnIdle { mode = ReaderThemeMode.DARK }
            val dark = diagram.picture("mermaid-dark")
            assertFalse(light.contentEquals(dark))
            diagram.performClick()
            onNodeWithTag(TAG_FULLSCREEN_RICH_MEDIA_DIALOG).assertIsDisplayed().performTouchInput { doubleClick() }
            onNodeWithText("250%").assertIsDisplayed()
            onNodeWithTag(TAG_FULLSCREEN_RICH_MEDIA_RESET).performClick()
            onNodeWithText("100%").assertIsDisplayed()
            onNodeWithTag(TAG_FULLSCREEN_RICH_MEDIA_CLOSE).performClick()
            runOnIdle { reply = "~~~mermaid\nsequenceDiagram\n甲->>乙: 发送\n~~~" }
            onNodeWithContentDescription("时序图").assertIsDisplayed()
            onNodeWithTag(TAG_RICH_MEDIA_EXPAND).performClick()
            onNodeWithText("时序图").assertIsDisplayed()
            onNodeWithTag(TAG_FULLSCREEN_RICH_MEDIA_CLOSE).performClick()
            runOnIdle { reply = """~~~svg
                |<svg viewBox="0 0 240 120"><circle cx="120" cy="60" r="45" fill="#309ac4"/></svg>
                |~~~""".trimMargin() }
            val svg = diagram.picture("svg-dark")
            assertTrue(svg.contains(0xff309ac4.toInt()))
            onNodeWithTag(TAG_RICH_MEDIA_EXPAND).performClick()
            onNodeWithTag(TAG_FULLSCREEN_RICH_MEDIA_DIALOG).assertIsDisplayed()
            runOnIdle { reply = "~~~svg\n<svg>\n~~~" }
            onNodeWithTag(TAG_FULLSCREEN_RICH_MEDIA_DIALOG).assertDoesNotExist()
            onNodeWithTag(TAG_RICH_MEDIA_FALLBACK).assertIsDisplayed()
        }

    private fun SemanticsNodeInteraction.picture(name: String): IntArray {
        val image = assertIsDisplayed().captureToImage().toAwtImage()
        val file = File("build/reports/graphic-screenshots/$name.png")
        file.parentFile.mkdirs()
        assertTrue(ImageIO.write(image, "png", file))
        val pixels = image.getRGB(0, 0, image.width, image.height, null, 0, image.width)
        assertTrue(pixels.any { it != pixels.first() })
        return pixels
    }
}
