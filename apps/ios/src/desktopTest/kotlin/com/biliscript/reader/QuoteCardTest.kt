package com.biliscript.reader

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.graphics.toAwtImage
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.DpRect
import com.biliscript.mobile.reader.*
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.theme.ReaderThemeMode
import com.biliscript.mobile.theme.resolveBiliScriptColors
import com.biliscript.mobile.theme.ReaderPalette
import java.io.File
import javax.imageio.ImageIO
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class QuoteCardTest {
    private val cues = listOf(
        Cue(12.25, 21.8, "  第一条  "),
        Cue(22.0, 25.0, " "),
        Cue(120.0, 132.4, "第三条")
    )

    private fun card(vararg indices: Int) = buildQuoteCard(
        "测试视频", "作者", ReaderPalette.FLYME, false, indices.toList(), cues, Cue::end
    )

    @Test fun selectionPreviewUsesVisibleCuesAndSingleCardsOnlyShowTheStartTime() {
        val single = checkNotNull(card(0))
        assertEquals("0:12", single.spec.timestampLabel)
        assertEquals(12.25, single.startSec, 0.0)
        val selected = checkNotNull(card(2, 2, 1, 0, 5))
        assertEquals("0:12 - 2:12", selected.spec.timestampLabel)
        assertEquals(listOf("第一条", "第三条"), selected.spec.lines)
        assertNull(card())
        assertNull(card(1))
        assertNull(card(-1, 9))
        val translated = Transcript("zh", cues).translated("en", listOf("first", "", "third"))
        val quote = buildQuoteCard(
            "测试视频", "作者", ReaderPalette.EDITORIAL, true, listOf(2, 0), translated.cues, Cue::end
        )
        assertEquals(listOf("first", "third"), checkNotNull(quote).spec.lines)
    }

    @Test fun exportNamesPreserveDatesExtensionsAndUnicodeUnderBothLimits() {
        val name = quoteCardFileName("标题 / 示例", "2026-03-18", 12.25, true, "2026-12-25")
        assertEquals("2026-03-18-标题 _ 示例-quote-0-12.png", name)
        assertEquals("2026-12-25-标题-quote.png", quoteCardFileName("标题", "", null, true, "2026-12-25"))
        assertEquals("标题-quote.png", quoteCardFileName("标题", "2026-03-01", null, false, "2026-12-25"))
        val title = "长标题🧭".repeat(75)
        val png = quoteCardFileName(title, "", 12.25, true, "2026-12-25")
        assertTrue(png.endsWith(".png"))
        assertTrue(png.length <= 120)
        assertTrue(png.encodeToByteArray(throwOnInvalidSequence = true).size <= 240)
        val srt = sanitizeExportFileName("../$title.zh-CN.srt", "subtitle.srt")
        assertFalse('/' in srt)
        assertTrue(srt.endsWith(".zh-CN.srt"))
        assertTrue(srt.length <= 120)
        assertTrue(srt.encodeToByteArray(throwOnInvalidSequence = true).size <= 240)
    }

    @Test fun longBodyGrowsWithoutLettingTheTitleTakeMoreThanTwoLines() {
        runDesktopComposeUiTest {
            lateinit var renderer: AppleQuoteText
            setContent { renderer = AppleQuoteText(rememberTextMeasurer(cacheSize = 0)) }
            val spec = QuoteCardSpec(
                videoTitle = "字幕伴读", lines = listOf("支持中英双语字幕。".repeat(50)), author = "作者"
            )
            val short = renderQuoteCard(spec, renderer)
            val long = renderQuoteCard(spec.copy(videoTitle = "标题".repeat(60)), renderer)
            val longer = renderQuoteCard(spec.copy(videoTitle = "标题".repeat(120)), renderer)
            val extraLine = renderQuoteCard(spec.copy(lines = spec.lines + "最后一句"), renderer)
            assertTrue(short.height > 675)
            assertTrue(long.height > short.height)
            assertEquals(long.height, longer.height)
            assertTrue(extraLine.height > short.height)
        }
    }

    private class Export(val name: String, val bytes: ByteArray, val action: QuoteCardAction)

    private fun exportedCard(
        width: Int, height: Int, scale: Int, palette: ReaderPalette, mode: ReaderThemeMode,
        actionTag: String, action: QuoteCardAction, suffix: String = "",
        checkPlacement: (DpRect, DpRect) -> Unit = { image, share ->
            assertTrue("预览覆盖分享按钮", image.bottom <= share.top)
        }
    ) = runDesktopComposeUiTest(width = width, height = height) {
        val track = Transcript("zh", listOf(
            Cue(12.25, 21.8, "清晰的模块边界让移动端与桌面端共享一套确定性契约。"),
            Cue(55.0, 71.75, "单手触控热区与实时预览减少阅读打断。")
        ))
        val video = Video(
            "test", "深入浅出：跨端架构与字幕伴读", "架构实验室",
            "https://www.bilibili.com/video/BV1test00001/", listOf(track), 80.0
        )
        val draft = checkNotNull(buildSubtitleQuoteDraft(video.clipKey, listOf(1, 0), track.cues, Cue::end))
        var saved: Export? = null
        val sink: suspend (String, ByteArray, QuoteCardAction) -> Unit = { name, bytes, requested ->
            saved = Export(name, bytes, requested)
        }
        setContent {
            SampleTheme(mode, palette, scale) {
                CompositionLocalProvider(LocalQuoteCardExport provides sink) {
                    SubtitleSelectionCapsule(
                        selectedCount = 2,
                        multiSelectMode = true,
                        allHighlighted = false,
                        onQuoteToChat = {},
                        onCopySubtitle = {},
                        onOpenQuoteCard = rememberQuoteCardAction(video, track, draft, "2026-03-18"),
                        onShare = {},
                        onClearSelection = {}
                    )
                }
            }
        }
        onNodeWithTag("subtitle_action_share").assertExists()
        onNodeWithTag("subtitle_action_quote_card").performClick()
        waitUntil(timeoutMillis = 15_000L) {
            onAllNodesWithTag("quote_card_preview_image").fetchSemanticsNodes().size == 1
        }
        onNodeWithTag("quote_card_save_gallery_button").assertDoesNotExist()
        val title = onNodeWithText("字幕金句卡").getUnclippedBoundsInRoot()
        val imageBounds = onNodeWithTag("quote_card_preview_image").getUnclippedBoundsInRoot()
        val share = onNodeWithTag("quote_card_share_button").getUnclippedBoundsInRoot()
        assertTrue("预览覆盖标题", imageBounds.top >= title.bottom)
        assertTrue("预览未获得显示空间", imageBounds.bottom > imageBounds.top && imageBounds.right > imageBounds.left)
        checkPlacement(imageBounds, share)
        val dir = File("build/reports/reader-screenshots").apply { mkdirs() }
        val prefix = "quote-${palette.name.lowercase()}-${mode.name.lowercase()}$suffix"
        val preview = onNodeWithTag("quote_card_preview_dialog").captureToImage().toAwtImage()
        assertTrue(ImageIO.write(preview, "png", File(dir, "$prefix-preview.png")))
        onNodeWithTag(actionTag).assertIsDisplayed().performClick()
        waitUntil(timeoutMillis = 15_000L) { saved != null }
        onNodeWithTag("quote_card_preview_dialog").assertDoesNotExist()
        val file = checkNotNull(saved)
        assertEquals(action, file.action)
        assertEquals("2026-03-18-深入浅出：跨端架构与字幕伴读-quote-0-12.png", file.name)
        val image = ImageIO.read(file.bytes.inputStream())
        assertEquals(1200, image.width)
        assertTrue(image.height >= 675)
        val colors = resolveBiliScriptColors(darkTheme = mode == ReaderThemeMode.DARK, palette = palette)
        assertEquals(colors.canvas.toArgb(), image.getRGB(4, 4))
        assertEquals(colors.accent.toArgb(), image.getRGB(122, 236))
        File(dir, "$prefix.png").writeBytes(file.bytes)
    }

    @Test fun savingAfterShareFailsKeepsTheSelectedTrackAndPreview() = runDesktopComposeUiTest(width = 360, height = 740) {
        val track = Transcript("zh", cues).translated("en", listOf("first", "", "third"))
        val video = Video("clip", "测试视频", "作者", "https://example.org/", listOf(track), 150.0)
        val draft = checkNotNull(buildSubtitleQuoteDraft(video.clipKey, listOf(0, 2), track.cues, Cue::end))
        var saved: Export? = null
        var sink by mutableStateOf<suspend (String, ByteArray, QuoteCardAction) -> Unit>(
            { _, _, _ -> error("系统分享面板已被占用") }
        )
        setContent {
            SampleTheme(ReaderThemeMode.LIGHT) {
                CompositionLocalProvider(LocalQuoteCardExport provides sink) {
                    SubtitleSelectionCapsule(
                        selectedCount = 2, multiSelectMode = true, allHighlighted = false,
                        onQuoteToChat = {}, onCopySubtitle = {}, onClearSelection = {},
                        onOpenQuoteCard = rememberQuoteCardAction(video, track, draft, "")
                    )
                }
            }
        }
        onNodeWithTag("subtitle_action_quote_card").performClick()
        waitUntil(timeoutMillis = 15_000L) {
            onAllNodesWithTag("quote_card_preview_image").fetchSemanticsNodes().size == 1
        }
        onNodeWithTag("quote_card_share_button").performClick()
        waitUntil(timeoutMillis = 15_000L) {
            onAllNodesWithText("无法调起系统分享，请稍后重试。").fetchSemanticsNodes().size == 1
        }
        onNodeWithTag("quote_card_preview_image").assertIsDisplayed()
        runOnIdle { sink = { name, bytes, action -> saved = Export(name, bytes, action) } }
        onNodeWithTag("quote_card_save_as_button").assertIsEnabled().performClick()
        waitUntil(timeoutMillis = 15_000L) { saved != null }
        onNodeWithTag("quote_card_preview_dialog").assertDoesNotExist()
        assertEquals(QuoteCardAction.SAVE_AS, checkNotNull(saved).action)
        assertTrue(checkNotNull(saved).name.endsWith("-测试视频-quote-0-12.png"))
    }

    @Test fun narrowFlymeLightSharesTheSelectedLines() = exportedCard(
        320, 720, 130, ReaderPalette.FLYME, ReaderThemeMode.LIGHT, "quote_card_share_button", QuoteCardAction.SHARE
    )

    @Test fun landscapeFlymeDarkKeepsSaveAsVisible() = exportedCard(
        599, 360, 100, ReaderPalette.FLYME, ReaderThemeMode.DARK, "quote_card_save_as_button", QuoteCardAction.SAVE_AS
    )

    @Test fun shortWideWindowKeepsPreviewBesideShareButton() = exportedCard(
        809, 338, 100, ReaderPalette.FLYME, ReaderThemeMode.LIGHT, "quote_card_share_button", QuoteCardAction.SHARE, "-wide"
    ) { image, share ->
        assertTrue("横屏预览应在分享按钮左侧", image.right <= share.left)
    }

    @Test fun editorialLightKeepsFullExportSizeAtTheTwoPaneThreshold() = exportedCard(
        600, 800, 70, ReaderPalette.EDITORIAL, ReaderThemeMode.LIGHT, "quote_card_share_button", QuoteCardAction.SHARE
    )

    @Test fun tabletEditorialDarkKeepsFullExportSize() = exportedCard(
        1024, 768, 100, ReaderPalette.EDITORIAL, ReaderThemeMode.DARK, "quote_card_save_as_button", QuoteCardAction.SAVE_AS
    )
}
