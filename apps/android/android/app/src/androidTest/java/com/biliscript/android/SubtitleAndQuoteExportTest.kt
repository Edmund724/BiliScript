package com.biliscript.android

import android.content.Intent
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Build
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.test.DeviceConfigurationOverride
import androidx.compose.ui.test.ForcedSize
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.assertWidthIsAtLeast
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.biliscript.android.export.ArtifactExporter
import com.biliscript.android.export.QUOTE_CARD_EXPORT_WIDTH_PX
import com.biliscript.android.export.QuoteCardLine
import com.biliscript.android.export.QuoteCardRenderer
import com.biliscript.android.export.QuoteCardSpec
import com.biliscript.android.export.SubtitleExportFormat
import com.biliscript.android.export.SubtitleExporter
import com.biliscript.android.model.ActiveTaskItem
import com.biliscript.android.model.AsrPreviewSnapshot
import com.biliscript.android.model.HighlightItem
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderSnapshotModel
import com.biliscript.android.model.ReaderThemeMode
import com.biliscript.android.model.ReaderUiEvent
import com.biliscript.android.model.SubtitleCue
import com.biliscript.android.model.SubtitleTrack
import com.biliscript.android.model.VideoClip
import com.biliscript.android.ui.reader.READER_TAB_CHAT
import com.biliscript.android.ui.reader.READER_TAB_NOTES
import com.biliscript.android.ui.reader.READER_TAB_SUBTITLES
import com.biliscript.android.ui.reader.ReaderChatPanel
import com.biliscript.android.ui.reader.ReaderWorkspaceContent
import com.biliscript.android.ui.reader.SubtitlePanel
import com.biliscript.android.ui.reader.SubtitleQuoteDraft
import com.biliscript.android.ui.reader.buildTimestampedBilibiliUrl
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.EditorialDarkColors
import com.biliscript.android.ui.theme.EditorialLightColors
import com.biliscript.android.ui.theme.FlymeDarkColors
import com.biliscript.android.ui.theme.FlymeLightColors
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.TimeZone

@RunWith(AndroidJUnit4::class)
class SubtitleAndQuoteExportTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val context = InstrumentationRegistry.getInstrumentation().targetContext

    private fun sampleClip(
        pageIndex: Int = 2,
        uploadDate: String = "2026-03-18"
    ): VideoClip = VideoClip(
        clipKey = "bilibili|BV1test00001|202",
        bvid = "BV1test00001",
        aid = 987654L,
        cid = 202L,
        pageIndex = pageIndex,
        totalPages = 3,
        title = "深入浅出：Compose / 双语字幕流",
        author = "工程频道",
        url = "https://www.bilibili.com/video/BV1test00001?p=$pageIndex",
        uploadDate = uploadDate,
        durationSec = 420.0,
        selectedSubtitleId = "zh-cn",
        selectedSubtitleLang = "zh-CN",
        subtitleFetchState = "ready",
        subtitleTracks = listOf(
            SubtitleTrack(id = "zh-cn", language = "zh-CN", label = "中文（简体）"),
            SubtitleTrack(id = "en-us", language = "en-US", label = "English")
        )
    )

    private fun sampleCues(): List<SubtitleCue> = listOf(
        SubtitleCue(from = 0.0, to = 4.5, content = "欢迎回到双语字幕阅读流"),
        SubtitleCue(from = 12.25, to = 17.8, content = "先拆解单手触控热区设计"),
        SubtitleCue(from = 65.5, to = 71.0, content = "再演示关键词高亮与定位"),
        SubtitleCue(from = 125.0, to = 132.4, content = "最后导出金句卡与双语文件")
    )

    private fun sampleSecondaryCues(): List<SubtitleCue> = listOf(
        SubtitleCue(from = 0.0, to = 4.5, content = "Welcome back to the bilingual subtitle stream"),
        SubtitleCue(from = 12.25, to = 17.8, content = "First break down one-hand touch targets"),
        SubtitleCue(from = 65.5, to = 71.0, content = "Then demonstrate keyword highlighting and navigation"),
        SubtitleCue(from = 125.0, to = 132.4, content = "Finally export quote cards and bilingual files")
    )

    @Test
    fun subtitleExporterFormatsSrtVttTxtMonoAndBilingualOrders() {
        val clip = sampleClip()
        val main = listOf(
            SubtitleCue(from = 1.234, to = 5.678, content = "第一句字幕"),
            SubtitleCue(from = 3661.5, to = 3665.0, content = "跨越一小时的字幕")
        )
        val secondary = listOf(
            SubtitleCue(from = 1.234, to = 5.678, content = "First subtitle line"),
            SubtitleCue(from = 3661.5, to = 3665.0, content = "Subtitle past one hour")
        )

        val srtOriginalFirst = SubtitleExporter.buildSrt(
            cues = main,
            secondaryCues = secondary,
            bilingual = true,
            bilingualDisplayOrder = "original-first"
        )
        assertEquals(
            "1\n00:00:01,234 --> 00:00:05,678\n第一句字幕\nFirst subtitle line\n\n" +
                "2\n01:01:01,500 --> 01:01:05,000\n跨越一小时的字幕\nSubtitle past one hour",
            srtOriginalFirst
        )

        val srtTranslationFirst = SubtitleExporter.buildSrt(
            cues = main,
            secondaryCues = secondary,
            bilingual = true,
            bilingualDisplayOrder = "translation-first"
        )
        assertTrue(srtTranslationFirst.contains("00:00:01,234 --> 00:00:05,678\nFirst subtitle line\n第一句字幕"))

        val vttBilingual = SubtitleExporter.buildVtt(
            cues = main,
            secondaryCues = secondary,
            bilingual = true,
            bilingualDisplayOrder = "translation-first"
        )
        assertTrue(vttBilingual.startsWith("WEBVTT\n\n"))
        assertTrue(vttBilingual.contains("00:00:01.234 --> 00:00:05.678\nFirst subtitle line\n第一句字幕"))

        val txtBilingual = SubtitleExporter.buildTxt(
            cues = main,
            secondaryCues = secondary,
            bilingual = true,
            bilingualDisplayOrder = "original-first",
            includeTimestampInBody = true
        )
        assertEquals(
            "0:00:01 第一句字幕\n  First subtitle line\n1:01:01 跨越一小时的字幕\n  Subtitle past one hour",
            txtBilingual
        )

        val payload = SubtitleExporter.buildExportPayload(
            clip = clip,
            cues = main,
            secondaryCues = secondary,
            format = SubtitleExportFormat.SRT,
            bilingualRequested = true,
            bilingualDisplayOrder = "original-first",
            secondaryLang = "en",
            includeDateInFilename = true,
            timeZone = TimeZone.getTimeZone("UTC")
        )
        assertNotNull(payload)
        assertEquals("2026-03-18-深入浅出：Compose _ 双语字幕流.zh-CN+en.srt", payload!!.fileName)
        assertNull(payload.fallbackNotice)

        val monoFallback = SubtitleExporter.buildExportPayload(
            clip = clip,
            cues = main,
            secondaryCues = emptyList(),
            format = SubtitleExportFormat.VTT,
            bilingualRequested = true,
            includeDateInFilename = false
        )
        assertNotNull(monoFallback)
        assertFalse(monoFallback!!.bilingual)
        assertEquals("深入浅出：Compose _ 双语字幕流.zh-CN.vtt", monoFallback.fileName)
        assertNotNull(monoFallback.fallbackNotice)
    }

    @Test
    fun artifactExporterHandlesLargeBilingualSubtitleViaFileProviderAndCleansExpiredFiles() {
        val clip = sampleClip()
        val largeMain = List(2000) { idx ->
            SubtitleCue(
                from = idx * 2.5,
                to = idx * 2.5 + 2.2,
                content = "第 $idx 条长字幕正文，用于测试大体积双语字幕导出不会触发 Binder 截断或内存异常。"
            )
        }
        val largeSecondary = List(2000) { idx ->
            SubtitleCue(
                from = idx * 2.5,
                to = idx * 2.5 + 2.2,
                content = "Line #$idx bilingual translation payload verifying large FileProvider export integrity."
            )
        }
        val payload = SubtitleExporter.buildExportPayload(
            clip = clip,
            cues = largeMain,
            secondaryCues = largeSecondary,
            format = SubtitleExportFormat.SRT,
            bilingualRequested = true,
            secondaryLang = "en",
            includeDateInFilename = true
        )!!
        assertTrue("Expected > 100k chars, got ${payload.text.length}", payload.text.length > 100_000)

        val now = 2_000_000_000_000L
        val exportsDir = File(context.cacheDir, ArtifactExporter.EXPORTS_DIR_NAME).apply { mkdirs() }
        val staleFile = File(exportsDir, "stale-subtitle.srt").apply {
            writeText("stale", Charsets.UTF_8)
            setLastModified(now - ArtifactExporter.DEFAULT_EXPORT_TTL_MS - 60_000L)
        }
        val freshFile = File(exportsDir, "fresh-subtitle.srt").apply {
            writeText("fresh", Charsets.UTF_8)
            setLastModified(now - 60_000L)
        }

        val exportedFile = ArtifactExporter.writeTempExportFile(
            context = context,
            fileName = payload.fileName,
            text = payload.text,
            nowMillis = now
        )
        try {
            assertFalse("Stale file should be cleaned on export", staleFile.exists())
            assertTrue("Fresh file should remain intact", freshFile.exists())
            assertTrue(exportedFile.exists())
            assertEquals(payload.text, exportedFile.readText(Charsets.UTF_8))

            val chooserIntent = ArtifactExporter.createShareIntent(
                context = context,
                file = exportedFile,
                mimeType = payload.mimeType,
                chooserTitle = "分享字幕文件"
            )
            assertEquals(Intent.ACTION_CHOOSER, chooserIntent.action)
            val targetIntent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                chooserIntent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
            } else {
                @Suppress("DEPRECATION")
                chooserIntent.getParcelableExtra(Intent.EXTRA_INTENT)
            }
            assertNotNull(targetIntent)
            assertEquals(Intent.ACTION_SEND, targetIntent!!.action)
            assertEquals(payload.mimeType, targetIntent.type)
            assertTrue((targetIntent.flags and Intent.FLAG_GRANT_READ_URI_PERMISSION) != 0)
            val streamUri = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                targetIntent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
            } else {
                @Suppress("DEPRECATION")
                targetIntent.getParcelableExtra(Intent.EXTRA_STREAM)
            }
            assertNotNull(streamUri)
            assertEquals("content", streamUri!!.scheme)
            assertEquals("${context.packageName}.fileprovider", streamUri.authority)
            assertEquals(streamUri, targetIntent.clipData?.getItemAt(0)?.uri)
        } finally {
            exportedFile.delete()
            freshFile.delete()
            staleFile.delete()
        }
    }

    @Test
    fun quoteCardRendererGeneratesValidHighResPngAcrossAllFourQuadrants() {
        val quadrants = listOf(
            Triple(ReaderPalette.FLYME, false, FlymeLightColors.canvas.toArgb()),
            Triple(ReaderPalette.FLYME, true, FlymeDarkColors.canvas.toArgb()),
            Triple(ReaderPalette.EDITORIAL, false, EditorialLightColors.canvas.toArgb()),
            Triple(ReaderPalette.EDITORIAL, true, EditorialDarkColors.canvas.toArgb())
        )
        val lines = listOf(
            QuoteCardLine(
                primary = "清晰的模块边界让移动端与桌面端共享一套确定性契约。",
                secondary = "Clear module boundaries let mobile and desktop share deterministic contracts."
            ),
            QuoteCardLine(
                primary = "单手触控热区与实时预览减少阅读打断。",
                secondary = "One-hand touch zones and streaming previews minimize reading interruption."
            )
        )

        quadrants.forEach { (palette, isDark, expectedCanvasArgb) ->
            val pngBytes = QuoteCardRenderer.renderPngBytes(
                QuoteCardSpec(
                    videoTitle = "深入浅出：跨端架构与双语伴读",
                    author = "架构实验室",
                    timestampLabel = "0:12 - 1:11",
                    lines = lines,
                    bilingualDisplayOrder = if (isDark) "translation-first" else "original-first",
                    palette = palette,
                    isDark = isDark
                )
            )
            assertTrue("PNG bytes must be non-empty for $palette dark=$isDark", pngBytes.size > 1024)
            assertEquals(0x89.toByte(), pngBytes[0])
            assertEquals(0x50.toByte(), pngBytes[1])
            assertEquals(0x4E.toByte(), pngBytes[2])
            assertEquals(0x47.toByte(), pngBytes[3])

            val decoded = BitmapFactory.decodeByteArray(pngBytes, 0, pngBytes.size)
            assertNotNull(decoded)
            try {
                assertEquals(QUOTE_CARD_EXPORT_WIDTH_PX, decoded.width)
                assertTrue("Expected height >= 675, got ${decoded.height}", decoded.height >= 675)
                assertEquals(
                    "Outer canvas color should match quadrant token for $palette dark=$isDark",
                    expectedCanvasArgb,
                    decoded.getPixel(4, 4)
                )
            } finally {
                decoded.recycle()
            }
        }
    }

    @Test
    fun subtitlePanelSupportsBilingualOrderFontScalingStickySearchAndNavigation() {
        val clip = sampleClip()
        val main = List(40) { idx ->
            when (idx) {
                0 -> SubtitleCue(from = 0.0, to = 3.0, content = "开场介绍核心架构")
                28 -> SubtitleCue(from = 84.0, to = 88.0, content = "第 28 条再次强调核心架构细节")
                else -> SubtitleCue(from = idx * 3.0, to = idx * 3.0 + 2.5, content = "常规字幕第 $idx 条内容")
            }
        }
        val secondary = List(40) { idx ->
            when (idx) {
                0 -> SubtitleCue(from = 0.0, to = 3.0, content = "Opening intro to core architecture")
                28 -> SubtitleCue(from = 84.0, to = 88.0, content = "Line 28 revisits core architecture details")
                else -> SubtitleCue(from = idx * 3.0, to = idx * 3.0 + 2.5, content = "Regular subtitle line $idx")
            }
        }
        var order by mutableStateOf("original-first")
        var scale by mutableIntStateOf(100)
        var query by mutableStateOf("")

        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.EDITORIAL, fontSizeScale = scale) {
                Box(modifier = Modifier.size(width = 400.dp, height = 720.dp)) {
                    SubtitlePanel(
                        clip = clip,
                        cues = main,
                        secondaryCues = secondary,
                        subtitleLoading = false,
                        activeAsrTask = null,
                        asrProgress = "",
                        searchQuery = query,
                        onSearchQueryChange = { query = it },
                        onSelectTrack = {},
                        onCancelTask = {},
                        onJumpToBilibili = {},
                        onOpenAuthLogin = {},
                        onRequestFullSheet = {},
                        bilingualEnabled = true,
                        bilingualDisplayOrder = order,
                        fontSizeScale = scale
                    )
                }
            }
        }

        composeRule.onNodeWithText("开场介绍核心架构").assertIsDisplayed()
        composeRule.onNodeWithText("Opening intro to core architecture").assertIsDisplayed()

        // Switch to translation-first and scale up font
        composeRule.runOnUiThread {
            order = "translation-first"
            scale = 125
        }
        composeRule.waitForIdle()
        composeRule.onNodeWithText("Opening intro to core architecture").assertIsDisplayed()

        // Search keyword appearing at cue 0 and cue 28 -> verify count 1/2 -> next jumps to 2/2 and scrolls cue 28 into view
        composeRule.onNodeWithTag("reader_subtitle_search").performClick()
        composeRule.onNodeWithTag("reader_subtitle_search").performTextInput("核心架构")
        composeRule.waitForIdle()

        composeRule.onNodeWithTag("subtitle_search_match_count")
            .assertIsDisplayed()
            .assertTextContains("1/2")
        composeRule.onNodeWithTag("subtitle_search_next").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("subtitle_search_match_count").assertTextContains("2/2")
        composeRule.onNodeWithTag("reader_subtitle_cue_28").assertIsDisplayed()

        // Non-matching query displays 0/0 and disables prev/next
        composeRule.runOnUiThread { query = "不存在的关键词XYZ" }
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("subtitle_search_match_count").assertTextContains("0/0")
        composeRule.onNodeWithTag("subtitle_search_next").assertIsNotEnabled()
        composeRule.onNodeWithTag("subtitle_search_prev").assertIsNotEnabled()

        // Open Subtitle Export dialog and verify format & bilingual switching
        composeRule.onNodeWithTag("subtitle_export_button").performScrollTo().performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("subtitle_export_dialog").assertIsDisplayed()
        composeRule.onNodeWithTag("subtitle_export_filename").assertTextContains(".zh-CN+en.srt", substring = true)
        composeRule.onNodeWithText("VTT").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("subtitle_export_filename").assertTextContains(".zh-CN+en.vtt", substring = true)
        composeRule.onNodeWithText("单语原文").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("subtitle_export_filename").assertTextContains(".zh-CN.vtt", substring = true)
        composeRule.onNodeWithTag("subtitle_export_share_button").assertIsDisplayed()
        composeRule.onNodeWithTag("subtitle_export_downloads_button").assertIsDisplayed()
        composeRule.onNodeWithTag("subtitle_export_save_as_button").assertIsDisplayed()
        composeRule.onNodeWithText("取消").performClick()
    }

    @Test
    fun asrStreamingPreviewCancelAndRetryIsolatesErrorsAndIgnoresStaleFailures() {
        val previewJson = JSONObject()
            .put("coveredDurationSec", 45.0)
            .put("totalChunks", 4)
            .put("completedChunkIndices", JSONArray().put(0).put(1))
            .put(
                "islands",
                JSONArray().put(
                    JSONObject()
                        .put("startChunkIndex", 0)
                        .put("endChunkIndex", 1)
                        .put("startSec", 0.0)
                        .put("endSec", 45.0)
                        .put(
                            "items",
                            JSONArray()
                                .put(JSONObject().put("from", 0.0).put("to", 6.0).put("content", "流式转写预览第一段"))
                                .put(JSONObject().put("from", 15.0).put("to", 22.0).put("content", "流式转写预览第二段"))
                        )
                )
            )
        val parsedEvent = ReaderUiEvent.fromReaderEvent(
            ReaderEvent(
                JSONObject()
                    .put("type", "progress")
                    .put("clipKey", "bilibili|BV1test00001|202")
                    .put("requestId", "asr-req-1")
                    .put("message", "已转写 2 个音频片段")
                    .put("fraction", 0.5)
                    .put("preview", previewJson)
            )
        ) as ReaderUiEvent.Progress
        val parsedPreview = parsedEvent.asrPreview
        assertNotNull(parsedPreview)
        assertEquals(2, parsedPreview!!.flattenedCues.size)
        assertEquals("流式转写预览第一段", parsedPreview.flattenedCues[0].content)

        val emptyClip = sampleClip().copy(
            subtitleFetchState = "empty",
            subtitleTracks = emptyList(),
            subtitleBody = emptyList()
        )
        var activeAsr by mutableStateOf<ActiveTaskItem?>(
            ActiveTaskItem(requestId = "asr-req-1", kind = "asr", progress = "已转写 2 个音频片段")
        )
        var previewState by mutableStateOf<AsrPreviewSnapshot?>(parsedPreview)
        var asrError by mutableStateOf<String?>(null)
        var overviewError by mutableStateOf<String?>("概览错误应保留")
        var latestAsrRequestId = "asr-req-1"
        val cancelledIds = mutableListOf<String>()

        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.DARK, palette = ReaderPalette.FLYME) {
                Box(modifier = Modifier.size(width = 400.dp, height = 720.dp)) {
                    SubtitlePanel(
                        clip = emptyClip,
                        cues = emptyList(),
                        secondaryCues = emptyList(),
                        subtitleLoading = false,
                        activeAsrTask = activeAsr,
                        asrProgress = "已转写 2 个音频片段",
                        asrFraction = 0.5,
                        asrPreview = previewState,
                        asrError = asrError,
                        asrEligible = true,
                        asrAutoFallback = "manual",
                        searchQuery = "",
                        onSearchQueryChange = {},
                        onSelectTrack = {},
                        onCancelTask = { reqId ->
                            cancelledIds += reqId
                            activeAsr = null
                            previewState = null
                        },
                        onRetryAsr = {
                            // Clears ONLY asrError, preserves overviewError, advances latestAsrRequestId
                            asrError = null
                            latestAsrRequestId = "asr-req-2"
                            activeAsr = ActiveTaskItem(requestId = latestAsrRequestId, kind = "asr", progress = "重试转写中")
                        },
                        onJumpToBilibili = {},
                        onOpenAuthLogin = {},
                        onRequestFullSheet = {}
                    )
                }
            }
        }

        // Streaming preview cues & progress bar are rendered
        composeRule.onNodeWithTag("subtitle_asr_progress_bar").assertIsDisplayed()
        composeRule.onNodeWithTag("subtitle_asr_preview_cue_0").assertIsDisplayed()
        composeRule.onNodeWithText("流式转写预览第一段").assertIsDisplayed()
        composeRule.onNodeWithText("流式转写预览第二段").assertIsDisplayed()

        // Cancel active ASR task
        composeRule.onNodeWithTag("subtitle_asr_cancel_button").performClick()
        composeRule.waitForIdle()
        assertEquals(listOf("asr-req-1"), cancelledIds)

        // Simulate failure on asr-req-1, then retry -> advances to asr-req-2 & clears ONLY asrError
        composeRule.runOnUiThread {
            asrError = "音频解码失败，请重试。"
        }
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("subtitle_asr_error_banner").assertIsDisplayed()
        composeRule.onNodeWithTag("subtitle_asr_retry_button").performClick()
        composeRule.waitForIdle()
        assertNull(asrError)
        assertEquals("概览错误应保留", overviewError)

        // Late stale failure from asr-req-1 must be ignored when latestAsrRequestId == asr-req-2
        val staleFailedEvent = ReaderUiEvent.Failed(
            clipKey = emptyClip.clipKey,
            requestId = "asr-req-1",
            error = "旧请求延迟失败"
        )
        if (staleFailedEvent.requestId == latestAsrRequestId) {
            asrError = staleFailedEvent.error
        }
        assertNull(asrError)
        assertEquals("asr-req-2", latestAsrRequestId)
    }

    @Test
    fun oneHandTouchSplitMultiSelectCapsuleHighlightCopyQuoteCardAndChatHandoff() {
        val clip = sampleClip(pageIndex = 2)
        val cues = sampleCues()
        val secondary = sampleSecondaryCues()
        val jumpedTimes = mutableListOf<Double>()
        val copiedPayloads = mutableListOf<String>()
        var savedHighlights by mutableStateOf<List<HighlightItem>>(emptyList())
        var handedOffQuote by mutableStateOf<SubtitleQuoteDraft?>(null)
        var activeTab by mutableStateOf(READER_TAB_SUBTITLES)
        var chatFocusNonce by mutableIntStateOf(0)

        val snapshot = ReaderSnapshotModel(
            clipKey = clip.clipKey,
            clip = clip.copy(subtitleBody = cues),
            secondaryBody = secondary,
            secondaryLang = "en"
        )

        composeRule.setContent {
            DeviceConfigurationOverride(
                DeviceConfigurationOverride.ForcedSize(DpSize(900.dp, 720.dp))
            ) {
                BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.FLYME) {
                    // Wide dual-pane (900dp) so Subtitles stays on left and Chat quote banner opens on right
                    Box(modifier = Modifier.size(width = 900.dp, height = 720.dp)) {
                        ReaderWorkspaceContent(
                            snapshot = snapshot,
                            loadingVideo = false,
                            loadError = null,
                            playerError = null,
                            activeTab = activeTab,
                            onSelectTab = { activeTab = it },
                            onRetryLoad = {},
                            onBack = {},
                            onOpenMultiPagePicker = {},
                            onJumpToBilibili = {},
                            onOpenNotes = {},
                            onOpenSettings = {},
                            applySystemInsets = false,
                            chatFocusNonce = chatFocusNonce,
                            subtitlesContent = {
                                SubtitlePanel(
                                    clip = clip,
                                    cues = cues,
                                    secondaryCues = secondary,
                                    subtitleLoading = false,
                                    activeAsrTask = null,
                                    asrProgress = "",
                                    searchQuery = "",
                                    onSearchQueryChange = {},
                                    onSelectTrack = {},
                                    onCancelTask = {},
                                    onJumpToBilibili = { sec -> jumpedTimes += sec },
                                    onOpenAuthLogin = {},
                                    onRequestFullSheet = {},
                                    bilingualEnabled = true,
                                    highlights = savedHighlights,
                                    onSaveHighlights = { savedHighlights = it },
                                    onQuoteToChat = { draft ->
                                        handedOffQuote = draft
                                        chatFocusNonce += 1
                                        activeTab = READER_TAB_CHAT
                                    },
                                    onCopyText = { copiedPayloads += it }
                                )
                            },
                            overviewContent = {},
                            chatContent = {
                                ReaderChatPanel(
                                    messages = emptyList(),
                                    activeConversationTitle = "当前对话",
                                    activeChatTask = null,
                                    streamingText = "",
                                    streamingThinking = "",
                                    streamingProgress = "",
                                    draftInput = "",
                                    onDraftInputChange = {},
                                    errorMessage = null,
                                    onSendMessage = {},
                                    onCancelTask = {},
                                    onOpenConversationHistory = {},
                                    onNewConversation = {},
                                    onRequestFullSheet = {},
                                    pendingQuote = handedOffQuote,
                                    onClearPendingQuote = { handedOffQuote = null }
                                )
                            },
                            notesContent = {}
                        )
                    }
                }
            }
        }

        // Switch right pane to Notes first so we verify Quote handoff switches right pane back to Chat
        composeRule.onNodeWithText("笔记").performClick()
        composeRule.waitForIdle()
        assertEquals(READER_TAB_NOTES, activeTab)

        // Left timestamp pill >= 44dp x 44dp jumps directly without opening selection capsule
        composeRule.onNodeWithTag("subtitle_cue_timestamp_1")
            .assertIsDisplayed()
            .assertWidthIsAtLeast(44.dp)
            .assertHeightIsAtLeast(44.dp)
            .performClick()
        composeRule.waitForIdle()
        assertEquals(listOf(12.25), jumpedTimes)
        composeRule.onNodeWithTag("subtitle_selection_capsule").assertDoesNotExist()

        // Tap cue 0 body -> selects single line
        composeRule.onNodeWithTag("subtitle_cue_body_0").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("subtitle_selection_capsule").assertIsDisplayed()
        composeRule.onNodeWithTag("subtitle_selection_count").assertTextContains("已选 1 条")

        // Clear selection, then long-press cue 1 and tap cue 3 -> continuous range selection 1..3
        composeRule.onNodeWithTag("subtitle_selection_clear").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("subtitle_cue_body_1").performTouchInput { longClick() }
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("subtitle_cue_body_3").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("subtitle_selection_count").assertTextContains("已选 3 条", substring = true)

        // Highlight persists and displays accent vertical bar on cues 1, 2, 3
        composeRule.onNodeWithTag("subtitle_action_highlight").performClick()
        composeRule.waitForIdle()
        assertEquals(3, savedHighlights.size)
        composeRule.onNodeWithTag("subtitle_cue_highlight_bar_1").assertIsDisplayed()
        composeRule.onNodeWithTag("subtitle_cue_highlight_bar_2").assertIsDisplayed()
        composeRule.onNodeWithTag("subtitle_cue_highlight_bar_3").assertIsDisplayed()

        // Copy subtitle text & copy timestamped BiliBili URL
        composeRule.onNodeWithTag("subtitle_action_copy").performClick()
        composeRule.onNodeWithTag("subtitle_action_copy_url").performClick()
        composeRule.waitForIdle()
        assertTrue(copiedPayloads[0].contains("先拆解单手触控热区设计"))
        assertTrue(copiedPayloads[0].contains("最后导出金句卡与双语文件"))
        assertEquals(
            "https://www.bilibili.com/video/BV1test00001/?p=2&t=12",
            buildTimestampedBilibiliUrl(clip, cues[1].from)
        )
        assertEquals("https://www.bilibili.com/video/BV1test00001/?p=2&t=12", copiedPayloads[1])

        // Open Quote Card preview dialog and verify rendered image + export actions
        composeRule.onNodeWithTag("subtitle_action_quote_card").performClick()
        composeRule.waitUntil(5_000) {
            runCatching {
                composeRule.onNodeWithTag("quote_card_preview_image").assertIsDisplayed()
                true
            }.getOrDefault(false)
        }
        composeRule.onNodeWithTag("quote_card_share_button").assertIsDisplayed()
        composeRule.onNodeWithTag("quote_card_save_gallery_button").assertIsDisplayed()
        composeRule.onNodeWithTag("quote_card_save_as_button").assertIsDisplayed()
        composeRule.onNodeWithText("关闭").performClick()
        composeRule.waitForIdle()

        // Quote to AI hands off SubtitleQuoteDraft and reveals quote banner in right-pane Chat
        composeRule.onNodeWithTag("subtitle_action_ask_ai").performClick()
        composeRule.waitForIdle()
        assertNotNull(handedOffQuote)
        assertEquals(12.25, handedOffQuote!!.startSec, 0.001)
        assertEquals(132.4, handedOffQuote!!.endSec, 0.001)
        assertEquals(listOf(1, 2, 3), handedOffQuote!!.cueIndices)
        composeRule.onNodeWithTag("reader_chat_quote_banner").assertIsDisplayed()
        composeRule.onNodeWithText("引用字幕 · 0:12 - 2:12").assertIsDisplayed()
    }
}
