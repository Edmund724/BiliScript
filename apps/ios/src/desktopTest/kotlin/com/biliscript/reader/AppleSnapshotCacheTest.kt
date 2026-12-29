package com.biliscript.reader

import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asSkiaBitmap
import androidx.compose.ui.graphics.toAwtImage
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import com.biliscript.mobile.chat.ChatComposerDraft
import com.biliscript.mobile.chat.MobileChat
import com.biliscript.mobile.chat.MobileChatTurn
import com.biliscript.mobile.richmedia.*
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.theme.ReaderPalette
import com.biliscript.mobile.theme.ReaderThemeMode
import java.io.File
import javax.imageio.ImageIO
import kotlinx.coroutines.CompletableDeferred
import org.jetbrains.skia.Canvas
import org.jetbrains.skia.Data
import org.jetbrains.skia.svg.SVGDOM
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class AppleSnapshotCacheTest {
    private val diagram = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 160">
        <path d="M24 130 L94 68 L154 95 L224 28 L296 52" fill="none" stroke="#237aca" stroke-width="8"/>
        <circle cx="224" cy="28" r="13" fill="#Aa3366"/>
        </svg>""".trimIndent()

    // 桌面用 Skia 绘制本地 SVG，可在不依赖 WebKit 速度的情况下检查滚回时的首帧。
    private class Graphics(budget: Long = 4L * 1024 * 1024) : RichMediaRenderer {
        val started = CompletableDeferred<Unit>()
        var release = CompletableDeferred<Unit>()
        val cache = AppleSnapshotCache(budget) { spec, width, _, _ ->
            started.complete(Unit)
            release.await()
            val bitmap = ImageBitmap(width, 160)
            Data.makeFromBytes(spec.source.encodeToByteArray()).use { data ->
                SVGDOM(data).use { svg ->
                    svg.setContainerSize(width.toFloat(), 160f)
                    Canvas(bitmap.asSkiaBitmap()).use { canvas -> svg.render(canvas) }
                }
            }
            bitmap
        }

        override val fullscreenProperties = DialogProperties()

        @Composable
        override fun formulaMeasurer(
            fontSize: TextUnit, color: Color, inline: Boolean, maxWidthPx: Int?
        ): @Composable (String) -> InlineTextContent? = error("样本仅包含 SVG")

        @Composable
        override fun snapshot(spec: RichMediaBlockSpec, widthPx: Int, theme: RichMediaThemeSnapshot) =
            cache.snapshot(spec, widthPx, theme)
    }

    private class Page(original: String, initial: Graphics = Graphics()) {
        var graphics by mutableStateOf(initial)
        var source by mutableStateOf(original)
        var width by mutableIntStateOf(320)
        var density by mutableFloatStateOf(1f)
        var fontScale by mutableFloatStateOf(1f)
        var size by mutableIntStateOf(100)
        var mode by mutableStateOf(ReaderThemeMode.LIGHT)
        var palette by mutableStateOf(ReaderPalette.FLYME)

        @Composable
        fun Show() {
            SampleTheme(mode, palette, size) {
                CompositionLocalProvider(LocalDensity provides Density(density, fontScale)) {
                    val state = graphics.cache.snapshot(
                        RichMediaBlockSpec(RichMediaKind.SVG, source, closed = true),
                        width, rememberRichMediaThemeSnapshot()
                    )
                    when (state) {
                        RichMediaRenderState.Loading -> Box(Modifier.size(24.dp).testTag(TAG_RICH_MEDIA_SKELETON))
                        is RichMediaRenderState.Ready -> Image(state.bitmap, null, Modifier.testTag(TAG_RICH_MEDIA_IMAGE))
                        RichMediaRenderState.Failed -> error("未能绘制本地 SVG")
                    }
                }
            }
        }
    }

    private val ComposeUiTest.image get() = onNodeWithTag(TAG_RICH_MEDIA_IMAGE, useUnmergedTree = true)
    private val ComposeUiTest.loading get() = onNodeWithTag(TAG_RICH_MEDIA_SKELETON, useUnmergedTree = true)

    private fun ComposeUiTest.finishCapture(graphics: Graphics) {
        graphics.release.complete(Unit)
        waitUntil(timeoutMillis = 10_000) {
            onAllNodesWithTag(TAG_RICH_MEDIA_IMAGE, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
        }
        image.assertIsDisplayed()
        graphics.release = CompletableDeferred()
    }

    private fun SemanticsNodeInteraction.picture(name: String): IntArray {
        val image = captureToImage().toAwtImage()
        val file = File("build/reports/graphic-screenshots/$name.png")
        file.parentFile.mkdirs()
        check(ImageIO.write(image, "png", file))
        return image.getRGB(0, 0, image.width, image.height, null, 0, image.width)
    }

    @Test fun returningToAStreamingAnswerShowsTheSameDiagramWithoutStartingACapture() =
        runDesktopComposeUiTest(width = 390, height = 760) {
            val graphics = Graphics()
            val turns = List(25) { MobileChatTurn("第 ${it + 1} 段", answer = "回顾之前的数据。") } +
                MobileChatTurn("画出这一周的变化", answer = "~~~svg\n$diagram\n~~~\n\n周四达到峰值。")
            setContent {
                SampleTheme(ReaderThemeMode.LIGHT) {
                    CompositionLocalProvider(LocalRichMediaRenderer provides graphics) {
                        MobileChat(
                            turns = turns, busy = true, draft = ChatComposerDraft(), error = null, conversationKey = "走势",
                            onDraft = {}, onSubmit = {}, onEdit = { _, _ -> },
                            onStop = {}, onRetry = {}
                        )
                    }
                }
            }
            val messages = onNodeWithTag("reader_chat_messages")
            messages.performScrollToIndex(turns.lastIndex * 2)
            loading.assertDoesNotExist()
            assertFalse(graphics.started.isCompleted)
            val initial = image.assertIsDisplayed().picture("first-image")
            messages.performScrollToIndex(0)
            image.assertDoesNotExist()
            messages.performScrollToIndex(turns.lastIndex * 2)
            messages.picture("return")
            loading.assertDoesNotExist()
            assertArrayEquals(initial, image.assertIsDisplayed().picture("return-image"))
            assertFalse(graphics.started.isCompleted)
        }

    @Test fun changedSourceLayoutAndReadingAppearanceNeverShowAStaleImage() =
        runDesktopComposeUiTest(width = 390, height = 480) {
            val page = Page(diagram)
            setContent { page.Show() }
            finishCapture(page.graphics)
            val alternate = diagram.replace("#Aa3366", "#BB3366")
            assertEquals(diagram.hashCode(), alternate.hashCode())
            runOnIdle { page.source = alternate }
            loading.assertIsDisplayed()
            runOnIdle { page.source = diagram }
            image.assertIsDisplayed()
            runOnIdle { page.width++ }
            loading.assertIsDisplayed()
            runOnIdle { page.width--; page.density = 2f }
            loading.assertIsDisplayed()
            runOnIdle { page.density = 1f; page.fontScale = 1.25f }
            loading.assertIsDisplayed()
            runOnIdle { page.fontScale = 1f; page.size = 130 }
            loading.assertIsDisplayed()
            runOnIdle { page.size = 100; page.mode = ReaderThemeMode.DARK }
            loading.assertIsDisplayed()
            runOnIdle { page.mode = ReaderThemeMode.LIGHT; page.palette = ReaderPalette.EDITORIAL }
            loading.assertIsDisplayed()
            runOnIdle { page.palette = ReaderPalette.FLYME }
            image.assertIsDisplayed()
        }

    @Test fun aMemoryWarningClearsIdleAndInFlightEntriesWithoutBlankingVisibleContent() =
        runDesktopComposeUiTest(width = 390, height = 480) {
            val page = Page(diagram)
            setContent { page.Show() }
            waitUntil(timeoutMillis = 10_000) { page.graphics.started.isCompleted }
            runOnIdle { page.graphics.cache.clear() }
            finishCapture(page.graphics)
            runOnIdle { page.width++ }
            loading.assertIsDisplayed()
            runOnIdle { page.width-- }
            loading.assertIsDisplayed()
            finishCapture(page.graphics)
            runOnIdle { page.graphics.cache.clear() }
            image.assertIsDisplayed()
            runOnIdle { page.width++ }
            loading.assertIsDisplayed()
            runOnIdle { page.width-- }
            loading.assertIsDisplayed()
        }

    @Test fun pixelBudgetEvictsTheLeastRecentlyUsedAndBypassesOversizedImages() =
        runDesktopComposeUiTest(width = 700, height = 480) {
            // 可容纳两张约 320 × 160 的四通道图像，不能容纳 680 × 160。
            val page = Page(diagram, Graphics(410L * 1024))
            setContent { page.Show() }
            finishCapture(page.graphics)
            runOnIdle { page.width = 321 }
            loading.assertIsDisplayed()
            finishCapture(page.graphics)
            runOnIdle { page.width = 320 }
            image.assertIsDisplayed()
            runOnIdle { page.width = 322 }
            loading.assertIsDisplayed()
            finishCapture(page.graphics)
            runOnIdle { page.width = 320 }
            image.assertIsDisplayed()
            runOnIdle { page.width = 321 }
            loading.assertIsDisplayed()
            runOnIdle { page.width = 680 }
            loading.assertIsDisplayed()
            finishCapture(page.graphics)
            runOnIdle { page.width = 320 }
            image.assertIsDisplayed()
            runOnIdle { page.width = 680 }
            loading.assertIsDisplayed()
            runOnIdle { page.width = 320; page.graphics = Graphics() }
            loading.assertIsDisplayed()
        }
}
