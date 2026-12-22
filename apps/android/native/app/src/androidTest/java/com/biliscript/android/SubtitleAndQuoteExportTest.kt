package com.biliscript.android

import android.content.ActivityNotFoundException
import android.content.Intent
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Build
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContract
import androidx.core.app.ActivityOptionsCompat
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.test.DeviceConfigurationOverride
import androidx.compose.ui.test.ForcedSize
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.assertWidthIsAtLeast
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.onAllNodesWithTag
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
import com.biliscript.android.export.QuoteCardRenderer
import com.biliscript.android.export.QuoteCardSpec
import com.biliscript.android.export.SubtitleExportFormat
import com.biliscript.android.export.SubtitleExporter
import com.biliscript.android.export.SubtitleExportPayload
import com.biliscript.android.model.ChatQuoteAttachment
import com.biliscript.android.model.HighlightItem
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderSnapshotModel
import com.biliscript.android.model.ReaderThemeMode
import com.biliscript.android.model.ReaderUiEvent
import com.biliscript.android.model.SubtitleCue
import com.biliscript.android.model.Choice
import com.biliscript.android.model.TranslationLanguageView
import com.biliscript.android.model.SubtitleTrack
import com.biliscript.android.model.VideoClip
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.chat.ChatComposerDraft
import com.biliscript.android.ui.chat.ChatPanel
import com.biliscript.android.ui.chat.ChatPanelInput
import com.biliscript.android.ui.navigation.ReaderRoute
import com.biliscript.android.ui.reader.READER_TAB_CHAT
import com.biliscript.android.ui.reader.READER_TAB_SUBTITLES
import com.biliscript.android.ui.reader.ReaderWorkspaceContent
import com.biliscript.android.ui.reader.ReaderWorkspaceScreen
import com.biliscript.android.ui.reader.SubtitlePanel
import com.biliscript.android.ui.reader.SubtitleQuoteDraft
import com.biliscript.android.ui.reader.buildTimestampedBilibiliUrl
import com.biliscript.android.ui.reader.indexSubtitleHighlights
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.EditorialDarkColors
import com.biliscript.android.ui.theme.EditorialLightColors
import com.biliscript.android.ui.theme.FlymeDarkColors
import com.biliscript.android.ui.theme.FlymeLightColors
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.Call
import okhttp3.EventListener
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
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.OutputStream
import java.io.IOException
import java.net.Proxy
import java.security.KeyStore
import java.util.TimeZone
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

@RunWith(AndroidJUnit4::class)
class SubtitleAndQuoteExportTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val exporter by lazy {
        SubtitleExporter((context.applicationContext as ReaderApplication).reader, includeDateInFilename = true, includeTimestampInBody = true)
    }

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
        title = "深入浅出：Compose / 字幕阅读",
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
        SubtitleCue(from = 0.0, to = 4.5, content = "欢迎回到字幕阅读"),
        SubtitleCue(from = 12.25, to = 17.8, content = "先拆解单手触控热区设计"),
        SubtitleCue(from = 65.5, to = 71.0, content = "再演示关键词高亮与定位"),
        SubtitleCue(from = 125.0, to = 132.4, content = "最后导出金句卡与字幕文件")
    )

    private suspend fun SubtitleExportPayload.text(): String {
        val bytes = ByteArrayOutputStream()
        writeTo(bytes)
        return bytes.toString("UTF-8")
    }

    @Test
    fun streamingExportPreservesHeadersSeparatorsAndWholeTrackClockAcrossEmptyBatches() = runBlocking {
        val empty = List(1100) { SubtitleCue(0.0, 0.1, "  ") }
        val main = empty + SubtitleCue(1.0, 2.0, "🙂") + empty + SubtitleCue(3601.0, 3602.0, "结束")
        val clip = sampleClip()
        assertEquals(
            "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n🙂\n\n01:00:01.000 --> 01:00:02.000\n结束",
            exporter.prepare(clip, main, SubtitleExportFormat.VTT).text()
        )
        assertEquals(
            "0:00:01 🙂\n1:00:01 结束",
            exporter.prepare(clip, main, SubtitleExportFormat.TXT).text()
        )
    }

    @Test
    fun cancellingDuringSubtitleShareStopsWritingAndPreservesPreviousFile() = runBlocking {
        val cues = List(2500) { SubtitleCue(it.toDouble(), it + 0.5, "字幕 $it") }
        val file = exporter.prepare(sampleClip().copy(title = UUID.randomUUID().toString()), cues, SubtitleExportFormat.SRT)
        val previous = ArtifactExporter.writeTempExportFile(context, file.fileName, "原文件")
        val writes = AtomicInteger()
        try {
            val export = launch {
                ArtifactExporter.shareStream(context, file.fileName, file.mimeType, "分享字幕", onDispatchIntent = { _, _ ->
                    error("取消后仍调起分享")
                }) { output ->
                    file.writeTo(object : OutputStream() {
                        override fun write(b: Int) = output.write(b)
                        override fun write(b: ByteArray, off: Int, len: Int) {
                            output.write(b, off, len)
                            writes.incrementAndGet()
                            this@launch.cancel()
                        }
                    })
                }
            }
            export.join()
            assertTrue(export.isCancelled)
            assertEquals(1, writes.get())
            assertEquals("原文件", previous.readText())
        } finally {
            previous.delete()
        }
    }

    @Test
    fun failedSubtitleGenerationLeavesSelectedDocumentIntactAndAllowsRetry() = runBlocking {
        val document = File.createTempFile("subtitle-", ".vtt", context.cacheDir)
        try {
            val uri = Uri.fromFile(document)
            document.writeText("保留原稿")
            val failed = ArtifactExporter.writeSafStream(context, uri) { output ->
                output.write("WEBVTT".toByteArray())
                throw IOException("字幕不可用")
            }
            assertTrue(failed.isFailure)
            assertEquals("保留原稿", document.readText())
            val payload = exporter.prepare(sampleClip(), sampleCues(), SubtitleExportFormat.VTT)
            ArtifactExporter.writeSafStream(context, uri, payload.writeTo).getOrThrow()
            assertEquals(payload.text(), document.readText())
        } finally {
            document.delete()
        }
    }

    @Test
    fun downloadContainsTheCompleteStreamedSubtitleTrack() = runBlocking {
        val clip = sampleClip().copy(title = UUID.randomUUID().toString())
        val file = exporter.prepare(clip, sampleCues(), SubtitleExportFormat.TXT)
        val uri = ArtifactExporter.saveToDownloads(context, file.fileName, file.mimeType, file.writeTo).getOrThrow()
        try {
            val actual = context.contentResolver.openInputStream(uri)?.bufferedReader()?.use { it.readText() }
            assertEquals(file.text(), actual)
        } finally {
            context.contentResolver.delete(uri, null, null)
        }
    }

    @Test
    fun subtitleExporterFormatsSrtVttTxtAndUsesExportedLanguage() = runBlocking {
        val clip = sampleClip()
        val main = listOf(
            SubtitleCue(from = 1.234, to = 5.678, content = "第一句字幕"),
            SubtitleCue(from = 3661.5, to = 3665.0, content = "跨越一小时的字幕")
        )
        val secondary = listOf(
            SubtitleCue(from = 1.234, to = 5.678, content = "First subtitle line"),
            SubtitleCue(from = 3661.5, to = 3665.0, content = "Subtitle past one hour")
        )

        assertEquals(
            "1\n00:00:01,234 --> 00:00:05,678\n第一句字幕\n\n" +
                "2\n01:01:01,500 --> 01:01:05,000\n跨越一小时的字幕",
            exporter.prepare(clip, main, SubtitleExportFormat.SRT).text()
        )
        assertEquals(
            "WEBVTT\n\n00:00:01.234 --> 00:00:05.678\nFirst subtitle line\n\n" +
                "01:01:01.500 --> 01:01:05.000\nSubtitle past one hour",
            exporter.prepare(clip, secondary, SubtitleExportFormat.VTT).text()
        )
        assertEquals(
            "0:00:01 第一句字幕\n1:01:01 跨越一小时的字幕",
            exporter.prepare(clip, main, SubtitleExportFormat.TXT).text()
        )

        val plain = SubtitleExporter(
            (context.applicationContext as ReaderApplication).reader,
            includeDateInFilename = false,
            includeTimestampInBody = false
        ).prepare(clip, main, SubtitleExportFormat.TXT)
        assertEquals("深入浅出：Compose _ 字幕阅读.zh-CN.txt", plain.fileName)
        assertEquals("第一句字幕\n跨越一小时的字幕", plain.text())

        val payload = exporter.prepare(
            clip = clip,
            cues = secondary,
            format = SubtitleExportFormat.SRT,
            language = "en"
        )
        assertEquals("2026-03-18-深入浅出：Compose _ 字幕阅读.en.srt", payload.fileName)
        val exportedText = payload.text()
        assertTrue(exportedText.contains("First subtitle line"))
        assertFalse(exportedText.contains("第一句字幕"))

        // 150+ char video title truncates only the stem and never cuts off compound or single extensions
        val longTitle = "超长视频标题测试用于验证字幕导出文件名截断边界".repeat(7)
        assertTrue(longTitle.length >= 150)
        val longTitleClip = clip.copy(title = longTitle)
        val longSrtPayload = exporter.prepare(
            clip = longTitleClip,
            cues = main,
            format = SubtitleExportFormat.SRT
        )
        assertTrue("Filename length must be <= 120, got ${longSrtPayload.fileName.length}", longSrtPayload.fileName.length <= 120)
        assertTrue("Filename UTF-8 bytes must be <= 240", longSrtPayload.fileName.toByteArray(Charsets.UTF_8).size <= 240)
        assertTrue("Expected .zh-CN.srt preserved, got ${longSrtPayload.fileName}", longSrtPayload.fileName.endsWith(".zh-CN.srt"))

        val rawLongExportName = "$longTitle.srt"
        val sanitizedRawSrt = ArtifactExporter.sanitizeExportFileName(rawLongExportName, fallback = "subtitle.srt")
        assertTrue(sanitizedRawSrt.length <= 120)
        assertTrue(sanitizedRawSrt.toByteArray(Charsets.UTF_8).size <= 240)
        assertTrue("Expected .srt preserved, got $sanitizedRawSrt", sanitizedRawSrt.endsWith(".srt"))

        val longQuoteName = QuoteCardRenderer.buildFileName(
            clip = longTitleClip,
            startSec = 65.0,
            includeDateInFilename = true,
            timeZone = TimeZone.getTimeZone("UTC")
        )
        assertTrue(longQuoteName.length <= 120)
        assertTrue(longQuoteName.toByteArray(Charsets.UTF_8).size <= 240)
        assertTrue("Expected .png preserved, got $longQuoteName", longQuoteName.endsWith(".png"))

        val writtenLongFile = ArtifactExporter.writeTempExportFile(
            context = context,
            fileName = rawLongExportName,
            text = longSrtPayload.text()
        )
        try {
            assertTrue(writtenLongFile.exists())
            assertTrue(writtenLongFile.name.length <= 120)
            assertTrue(writtenLongFile.name.toByteArray(Charsets.UTF_8).size <= 240)
            assertTrue("Temp export file must keep .srt, got ${writtenLongFile.name}", writtenLongFile.name.endsWith(".srt"))
        } finally {
            writtenLongFile.delete()
        }

        // Re-segmentation highlight matching must not highlight a mismatched cue at the old index
        val savedHighlight = HighlightItem(
            id = "h-seg-1",
            text = "核心架构原理\nCore architecture",
            from = 12.0,
            source = "subtitle",
            subtitleIndex = 1,
            createdAt = 1L
        )
        val mismatchedCueAtOldIndex = SubtitleCue(from = 48.0, to = 52.0, content = "完全不同的新句子")
        val movedCueAtNewIndex = SubtitleCue(from = 12.4, to = 16.0, content = "核心架构原理")
        val matches = indexSubtitleHighlights(
            listOf(savedHighlight, savedHighlight.copy(id = "later", subtitleIndex = 3)),
            listOf(main.first(), mismatchedCueAtOldIndex, main.last(), movedCueAtNewIndex)
        )
        assertNull(matches[1])
        assertEquals(savedHighlight, matches[3])
    }

    @Test
    fun artifactExporterHandlesLargeSubtitleViaFileProviderAndCleansExpiredFiles() {
        val clip = sampleClip()
        val largeMain = List(2500) { idx ->
            SubtitleCue(
                from = idx * 2.5,
                to = idx * 2.5 + 2.2,
                content = "第 $idx 条长字幕正文，用于测试大体积字幕导出不会触发 Binder 截断或内存异常。"
            )
        }
        val payload = runBlocking {
            exporter.prepare(clip, largeMain, SubtitleExportFormat.SRT)
        }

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

        var dispatchedFile: File? = null
        var dispatchedIntent: Intent? = null
        val exportedFile = runBlocking {
            ArtifactExporter.shareStream(
                context = context,
                fileName = payload.fileName,
                mimeType = payload.mimeType,
                chooserTitle = "分享字幕文件",
                write = payload.writeTo,
                nowMillis = now,
                onDispatchIntent = { file, intent ->
                    dispatchedFile = file
                    dispatchedIntent = intent
                }
            )
        }.getOrThrow()
        try {
            assertFalse("Stale file should be cleaned on export", staleFile.exists())
            assertTrue("Fresh file should remain intact", freshFile.exists())
            assertTrue(exportedFile.exists())
            assertEquals(exportedFile, dispatchedFile)
            val contents = exportedFile.readText(Charsets.UTF_8)
            assertTrue(contents.length > 100_000)
            assertEquals(2500, contents.split("\n\n").size)
            assertTrue(contents.contains("\n\n501\n00:20:50,000 --> "))
            assertTrue(contents.contains("\n\n2500\n01:44:07,500 --> "))

            val chooserIntent = dispatchedIntent!!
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

        val safIntent = ArtifactExporter.CreateDocumentWithMimeContract.createIntent(
            context,
            payload.fileName to payload.mimeType
        )
        assertEquals(Intent.ACTION_CREATE_DOCUMENT, safIntent.action)
        assertTrue(safIntent.categories?.contains(Intent.CATEGORY_OPENABLE) == true)
        assertEquals(payload.mimeType, safIntent.type)
        assertEquals(payload.fileName, safIntent.getStringExtra(Intent.EXTRA_TITLE))

        val failingLauncher = object : ActivityResultLauncher<Pair<String, String>>() {
            override fun launch(input: Pair<String, String>, options: ActivityOptionsCompat?) {
                throw ActivityNotFoundException("No document picker")
            }

            override fun unregister() = Unit

            override val contract: ActivityResultContract<Pair<String, String>, *>
                get() = ArtifactExporter.CreateDocumentWithMimeContract
        }
        val safFailure = ArtifactExporter.launchSafCreateDocument(
            launcher = failingLauncher,
            fileName = payload.fileName,
            mimeType = payload.mimeType
        )
        assertTrue(safFailure.isFailure)
        assertTrue(safFailure.exceptionOrNull() is IllegalStateException)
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
            "清晰的模块边界让移动端与桌面端共享一套确定性契约。",
            "单手触控热区与实时预览减少阅读打断。"
        )

        quadrants.forEach { (palette, isDark, expectedCanvasArgb) ->
            val pngBytes = QuoteCardRenderer.renderPngBytes(
                QuoteCardSpec(
                    videoTitle = "深入浅出：跨端架构与字幕伴读",
                    author = "架构实验室",
                    timestampLabel = "0:12 - 1:11",
                    lines = lines,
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
    fun subtitlePanelSwitchesLanguageAndSearchesAndExportsVisibleTrack() {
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
        var showTranslation by mutableStateOf(false)
        var scale by mutableIntStateOf(100)
        var query by mutableStateOf("")

        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.EDITORIAL, fontSizeScale = scale) {
                Box(modifier = Modifier.size(width = 400.dp, height = 720.dp)) {
                    SubtitlePanel(
                        exporter = exporter,
                        clip = clip,
                        cues = main,
                        secondaryCues = secondary,
                        subtitleLoading = false,
                        activeSubtitleTask = null,
                        subtitleProgress = "",
                        searchQuery = query,
                        onSearchQueryChange = { query = it },
                        onSelectTrack = {},
                        onCancelTask = {},
                        onJumpToBilibili = {},
                        onOpenAuthLogin = {},
                        onRequestFullSheet = {},
                        secondaryLang = "en",
                        languageView = TranslationLanguageView(listOf(Choice("en", "English")), "en"),
                        exportFormats = listOf(Choice("srt", "SRT"), Choice("vtt", "VTT")),
                        showTranslatedSubtitles = showTranslation,
                        onToggleTranslation = { showTranslation = !showTranslation }
                    )
                }
            }
        }

        composeRule.onNodeWithText("开场介绍核心架构").assertIsDisplayed()
        composeRule.onNodeWithText("Opening intro to core architecture").assertDoesNotExist()
        composeRule.onNodeWithTag("subtitle_translation_toggle").performClick()
        composeRule.runOnUiThread { scale = 125 }
        composeRule.onNodeWithText("Opening intro to core architecture").assertIsDisplayed()
        composeRule.onNodeWithText("开场介绍核心架构").assertDoesNotExist()

        // Search keyword appearing at cue 0 and cue 28 -> verify count 1/2 -> next jumps to 2/2 and scrolls cue 28 into view
        composeRule.onNodeWithTag("reader_subtitle_search").performClick()
        composeRule.onNodeWithTag("reader_subtitle_search").performTextInput("core architecture")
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

        // Clear query so compact toolbar actions reappear, then open Subtitle Export dialog
        composeRule.runOnUiThread { query = "" }
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("subtitle_export_button").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("subtitle_export_dialog").assertIsDisplayed()
        composeRule.waitUntil(5_000) {
            runCatching { composeRule.onNodeWithTag("subtitle_export_filename").fetchSemanticsNode() }.isSuccess
        }
        composeRule.onNodeWithTag("subtitle_export_filename").assertTextContains(".en.srt", substring = true)
        composeRule.onNodeWithText("VTT").performClick()
        composeRule.waitForIdle()
        composeRule.waitUntil(5_000) {
            runCatching { composeRule.onNodeWithTag("subtitle_export_filename").fetchSemanticsNode() }.isSuccess
        }
        composeRule.onNodeWithTag("subtitle_export_filename").assertTextContains(".en.vtt", substring = true)
        composeRule.onNodeWithText("双语对照").assertDoesNotExist()
        composeRule.onNodeWithTag("subtitle_export_share_button").assertIsDisplayed()
        composeRule.onNodeWithTag("subtitle_export_downloads_button").assertIsDisplayed()
        composeRule.onNodeWithTag("subtitle_export_save_as_button").assertIsDisplayed()
        composeRule.onNodeWithText("取消").performClick()
    }

    @Test
    fun missingVideoTrackRetriesOnlyOcrWithoutAnAsrProvider() {
        val server = AsrServer()
        val database = "ocr-workspace-${UUID.randomUUID()}.db"
        val host = ReaderHost(context, NativeStorage(context, database), NativeHttp(server.client))
        val store = ReaderStore(context, host, UiBootstrapPrefs(context))
        try {
            val video = "BV1mAam6tEL8"
            val clip = runBlocking {
                store.refreshSettings().getOrThrow()
                store.openVideo(video).getOrThrow()
            }
            composeRule.setContent {
                BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                    ReaderWorkspaceScreen(
                        route = ReaderRoute(input = video, clipKey = clip.clipKey, initialTab = READER_TAB_SUBTITLES),
                        store = store,
                        onExitVideo = {},
                        onOpenSettings = {},
                        onOpenAuthLogin = {}
                    )
                }
            }
            composeRule.waitUntil(10_000L) {
                composeRule.onAllNodesWithTag("subtitle_ocr_start_button").fetchSemanticsNodes().isNotEmpty()
            }
            composeRule.onNodeWithTag("subtitle_asr_start_button").assertDoesNotExist()
            assertEquals(0, server.playRequests.get())
            composeRule.onNodeWithTag("subtitle_ocr_start_button").performScrollTo().performClick()
            composeRule.waitUntil(10_000L) {
                composeRule.onAllNodesWithTag("subtitle_ocr_retry_button").fetchSemanticsNodes().isNotEmpty()
            }
            composeRule.onNodeWithTag("subtitle_asr_retry_button").assertDoesNotExist()
            composeRule.onNodeWithTag("subtitle_ocr_retry_button").performClick()
            composeRule.waitUntil(10_000L) {
                server.playRequests.get() == 2 &&
                    composeRule.onAllNodesWithTag("subtitle_ocr_error_banner").fetchSemanticsNodes().isNotEmpty()
            }
            composeRule.onNodeWithText("DASH 视频轨", substring = true).assertIsDisplayed()
            assertTrue(server.downloads.isEmpty())
            assertTrue(server.uploads.isEmpty())
        } finally {
            store.close()
            runBlocking { host.close() }
            context.deleteDatabase(database)
            KeyStore.getInstance("AndroidKeyStore").apply {
                load(null)
                deleteEntry(database)
            }
        }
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
        val clipKey = "bilibili|BV1mAam6tEL8|101"
        val parsedEvent = ReaderUiEvent.fromReaderEvent(
            ReaderEvent(
                JSONObject()
                    .put("type", "progress")
                    .put("clipKey", clipKey)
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

        val baseServer = AsrServer()
        val callLatches = ConcurrentHashMap<Call, CountDownLatch>()
        val uploadAttempt = AtomicInteger(0)
        val attempt1Started = CompletableDeferred<Unit>()
        val attempt2Started = CompletableDeferred<Unit>()

        val client = baseServer.client.newBuilder()
            .proxy(Proxy.NO_PROXY)
            .eventListener(object : EventListener() {
                override fun canceled(call: Call) {
                    callLatches[call]?.countDown()
                }
            })
            .apply {
                interceptors().add(0) { chain ->
                    val request = chain.request()
                    if (request.url.encodedPath == "/x/player/playurl") {
                        val latch = CountDownLatch(1)
                        callLatches[chain.call()] = latch
                        val n = uploadAttempt.incrementAndGet()
                        if (n == 1) attempt1Started.complete(Unit)
                        if (n == 2) attempt2Started.complete(Unit)
                        latch.await(60, TimeUnit.SECONDS)
                        throw IOException("测试转写请求已中断")
                    }
                    chain.proceed(request)
                }
            }
            .build()

        val dbName = "asr-workspace-${UUID.randomUUID()}.db"
        val storage = NativeStorage(context, dbName)
        val host = ReaderHost(context, storage = storage, http = NativeHttp(client))
        val store = ReaderStore(context, host, UiBootstrapPrefs(context))
        try {
            runBlocking {
                host.configureAi()
                host.configureAsr()
                store.updateSettings(JSONObject().put("autoGenerateOverview", true)).getOrThrow()
                store.refreshSettings().getOrThrow()
                val opened = store.openVideo("BV1mAam6tEL8").getOrThrow()
                assertEquals(clipKey, opened.clipKey)
                assertTrue(opened.asrEligible)
            }

            composeRule.setContent {
                BiliScriptTheme(mode = ReaderThemeMode.DARK, palette = ReaderPalette.FLYME) {
                    Box(modifier = Modifier.size(width = 400.dp, height = 740.dp)) {
                        ReaderWorkspaceScreen(
                            route = ReaderRoute(
                                input = "BV1mAam6tEL8",
                                clipKey = clipKey,
                                initialTab = READER_TAB_CHAT
                            ),
                            store = store,
                            onExitVideo = {},
                            onOpenSettings = {},
                            onOpenAuthLogin = {},
                            applySystemInsets = false
                        )
                    }
                }
            }

            fun publishEvent(event: ReaderEvent) {
                val done = AtomicBoolean(false)
                val publishError = AtomicReference<Throwable?>(null)
                val thread = Thread {
                    try {
                        runBlocking { host.publish(event) }
                    } catch (t: Throwable) {
                        publishError.set(t)
                    } finally {
                        done.set(true)
                    }
                }
                thread.start()
                composeRule.waitUntil(10_000L) {
                    composeRule.mainClock.advanceTimeByFrame()
                    done.get()
                }
                thread.join(2_000L)
                publishError.get()?.let { throw it }
                assertTrue("Timed out publishing event to ReaderHost", done.get())
                composeRule.mainClock.advanceTimeBy(100L)
            }

            composeRule.waitUntil(10_000L) {
                runCatching {
                    composeRule.onNodeWithTag("reader_overview_generate").assertIsDisplayed()
                    true
                }.getOrDefault(false)
            }
            assertEquals(0, uploadAttempt.get())
            composeRule.onNodeWithText("字幕").performClick()
            composeRule.waitUntil(10_000L) {
                runCatching {
                    composeRule.onNodeWithTag("subtitle_asr_start_button").assertIsDisplayed()
                    true
                }.getOrDefault(false)
            }
            assertEquals(0, uploadAttempt.get())
            // Indeterminate LinearProgressIndicator runs an infinite animation until first fraction arrives;
            // pause autoAdvance across the click and pump frames while publishing so SharedFlow drains cleanly.
            composeRule.mainClock.autoAdvance = false
            composeRule.onNodeWithTag("subtitle_asr_start_button").performClick()
            composeRule.mainClock.advanceTimeByFrame()

            val firstAsrReqId = runBlocking {
                withTimeout(30_000L) { attempt1Started.await() }
                val snap = JSONObject(checkNotNull(host.state.value).json).getJSONObject("snapshot")
                val active = snap.getJSONArray("activeTasks")
                assertTrue(active.length() > 0)
                active.getJSONObject(0).getString("requestId")
            }
            publishEvent(
                ReaderEvent(
                    JSONObject()
                        .put("type", "progress")
                        .put("clipKey", clipKey)
                        .put("requestId", firstAsrReqId)
                        .put("message", "已转写 2 个音频片段")
                        .put("fraction", 0.5)
                        .put("preview", previewJson)
                )
            )
            composeRule.mainClock.autoAdvance = true

            // Real ReaderWorkspaceScreen renders streaming preview cues & progress bar
            composeRule.waitUntil(5_000L) {
                runCatching {
                    composeRule.onNodeWithTag("subtitle_asr_preview_cue_0").assertIsDisplayed()
                    true
                }.getOrDefault(false)
            }
            composeRule.onNodeWithTag("subtitle_asr_progress_bar").assertIsDisplayed()
            composeRule.onNodeWithText("流式转写预览第一段").assertIsDisplayed()
            composeRule.onNodeWithText("流式转写预览第二段").assertIsDisplayed()

            // Cancel active ASR task through production cancel button
            composeRule.onNodeWithTag("subtitle_asr_cancel_button").performClick()
            composeRule.waitUntil(10_000L) {
                runCatching {
                    composeRule.onNodeWithTag("subtitle_asr_progress_bar").assertDoesNotExist()
                    true
                }.getOrDefault(false)
            }

            // Emit an overview failure AND an ASR failure on firstAsrReqId into real ReaderHost
            publishEvent(
                ReaderEvent(
                    JSONObject()
                        .put("type", "failed")
                        .put("clipKey", clipKey)
                        .put("requestId", "overview-isolation-1")
                        .put("error", "概览错误应保留")
                )
            )
            publishEvent(
                ReaderEvent(
                    JSONObject()
                        .put("type", "failed")
                        .put("clipKey", clipKey)
                        .put("requestId", firstAsrReqId)
                        .put("error", "音频解码失败，请重试。")
                )
            )

            composeRule.waitUntil(5_000L) {
                runCatching {
                    composeRule.onNodeWithTag("subtitle_asr_error_banner").assertIsDisplayed()
                    true
                }.getOrDefault(false)
            }

            composeRule.mainClock.autoAdvance = false
            composeRule.onNodeWithTag("subtitle_asr_retry_button").performClick()
            composeRule.mainClock.advanceTimeByFrame()
            val secondAsrReqId = runBlocking {
                withTimeout(30_000L) { attempt2Started.await() }
                val snap = JSONObject(checkNotNull(host.state.value).json).getJSONObject("snapshot")
                snap.getJSONArray("activeTasks").getJSONObject(0).getString("requestId")
            }
            publishEvent(
                ReaderEvent(
                    JSONObject()
                        .put("type", "progress")
                        .put("clipKey", clipKey)
                        .put("requestId", secondAsrReqId)
                        .put("message", "重试转写中")
                        .put("fraction", 0.25)
                )
            )
            composeRule.mainClock.autoAdvance = true
            assertFalse("Retry must advance requestId", firstAsrReqId == secondAsrReqId)
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("subtitle_asr_error_banner").assertDoesNotExist()

            // Late stale failure from firstAsrReqId must be ignored by production ReaderWorkspaceScreen
            publishEvent(
                ReaderEvent(
                    JSONObject()
                        .put("type", "failed")
                        .put("clipKey", clipKey)
                        .put("requestId", firstAsrReqId)
                        .put("error", "旧请求延迟失败")
                )
            )
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("subtitle_asr_error_banner").assertDoesNotExist()
            composeRule.onNodeWithText("旧请求延迟失败").assertDoesNotExist()

            composeRule.onNodeWithText("对话").performClick()
            composeRule.waitUntil(5_000L) {
                runCatching {
                    composeRule.onNodeWithTag("reader_overview_error").assertIsDisplayed()
                    true
                }.getOrDefault(false)
            }
            composeRule.onNodeWithText("概览错误应保留").assertIsDisplayed()
        } finally {
            composeRule.mainClock.autoAdvance = true
            callLatches.values.forEach { it.countDown() }
            store.close()
            runBlocking { host.close() }
            context.deleteDatabase(dbName)
        }
    }

    @Test
    fun oneHandTouchSplitMultiSelectCapsuleHighlightCopyQuoteCardAndChatHandoff() {
        val clip = sampleClip(pageIndex = 2)
        val cues = sampleCues()
        val jumpedTimes = mutableListOf<Double>()
        val copiedPayloads = mutableListOf<String>()
        var savedHighlights by mutableStateOf<List<HighlightItem>>(emptyList())
        var handedOffQuote by mutableStateOf<SubtitleQuoteDraft?>(null)
        var activeTab by mutableStateOf(READER_TAB_SUBTITLES)

        val snapshot = ReaderSnapshotModel(
            clipKey = clip.clipKey,
            clip = clip.copy(subtitleBody = cues)
        )

        val haptics = composeRule.setContentRecordingHaptics {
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
                            onExitVideo = {},
                            onOpenMultiPagePicker = {},
                            onJumpToBilibili = {},
                            onOpenConversationHistory = {},
                            applySystemInsets = false,
                            subtitlesContent = {
                                SubtitlePanel(
                                    exporter = exporter,
                                    clip = clip,
                                    cues = cues,
                                    secondaryCues = emptyList(),
                                    subtitleLoading = false,
                                    activeSubtitleTask = null,
                                    subtitleProgress = "",
                                    searchQuery = "",
                                    onSearchQueryChange = {},
                                    onSelectTrack = {},
                                    onCancelTask = {},
                                    onJumpToBilibili = { sec -> jumpedTimes += sec },
                                    onOpenAuthLogin = {},
                                    onRequestFullSheet = {},
                                    highlights = savedHighlights,
                                    onSaveHighlights = { savedHighlights = it },
                                    onQuoteToChat = { draft ->
                                        handedOffQuote = draft
                                        activeTab = READER_TAB_CHAT
                                    },
                                    onCopyText = { copiedPayloads += it }
                                )
                            },
                            chatContent = {
                                ChatPanel(
                                    input = ChatPanelInput(
                                        messages = emptyList(),
                                        draft = ChatComposerDraft(
                                            quote = handedOffQuote?.let(ChatQuoteAttachment::fromSubtitleQuote)
                                        ),
                                        onDraftChange = { next ->
                                            if (next.quote == null && handedOffQuote != null) {
                                                handedOffQuote = null
                                            }
                                        }
                                    )
                                )
                            }
                        )
                    }
                }
            }
        }

        composeRule.onNodeWithTag("reader_subtitles_panel").assertIsDisplayed()
        composeRule.onNodeWithTag("reader_chat_messages").assertIsDisplayed()
        composeRule.onNodeWithTag("reader_chat_quote_banner").assertDoesNotExist()

        // Left timestamp pill >= 44dp x 44dp jumps directly without opening selection capsule
        composeRule.onNodeWithTag("subtitle_cue_timestamp_1")
            .assertIsDisplayed()
            .assertWidthIsAtLeast(44.dp)
            .assertHeightIsAtLeast(44.dp)
            .performClick()
        composeRule.waitForIdle()
        assertEquals(listOf(12.25), jumpedTimes)
        composeRule.onNodeWithTag("subtitle_selection_capsule").assertDoesNotExist()
        val beforeSelection = haptics.size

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
        assertEquals(1, haptics.count { it == HapticFeedbackType.LongPress })
        composeRule.onNodeWithTag("subtitle_cue_body_3").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("subtitle_selection_count").assertTextContains("已选 3 条", substring = true)
        composeRule.onNodeWithTag("subtitle_cue_body_2").performClick()
        composeRule.onNodeWithTag("subtitle_selection_count").assertTextContains("已选 2 条", substring = true)
        composeRule.onNodeWithTag("subtitle_cue_body_2").performClick()
        composeRule.onNodeWithTag("subtitle_selection_count").assertTextContains("已选 3 条", substring = true)
        val tick = HapticFeedbackType.SegmentTick
        assertEquals(listOf(tick, tick, HapticFeedbackType.LongPress, tick, tick, tick), haptics.drop(beforeSelection))

        // Highlight persists and displays accent vertical bar on cues 1, 2, 3
        composeRule.onNodeWithTag("subtitle_action_highlight").performClick()
        composeRule.waitForIdle()
        assertEquals(3, savedHighlights.size)
        composeRule.onNodeWithTag("subtitle_cue_highlight_bar_1").assertIsDisplayed()
        composeRule.onNodeWithTag("subtitle_cue_highlight_bar_2").assertIsDisplayed()
        composeRule.onNodeWithTag("subtitle_cue_highlight_bar_3").assertIsDisplayed()
        assertEquals(HapticFeedbackType.ToggleOn, haptics.last())
        composeRule.onNodeWithTag("subtitle_action_highlight").performClick()
        composeRule.onNodeWithTag("subtitle_cue_highlight_bar_1").assertDoesNotExist()
        assertEquals(HapticFeedbackType.ToggleOff, haptics.last())

        // Copy subtitle text & copy timestamped BiliBili URL
        composeRule.onNodeWithTag("subtitle_action_copy").performClick()
        composeRule.onNodeWithTag("subtitle_action_copy_url").performClick()
        composeRule.waitForIdle()
        assertTrue(copiedPayloads[0].contains("先拆解单手触控热区设计"))
        assertTrue(copiedPayloads[0].contains("最后导出金句卡与字幕文件"))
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
        assertEquals(READER_TAB_CHAT, activeTab)
        assertNotNull(handedOffQuote)
        assertEquals(12.25, handedOffQuote!!.startSec, 0.001)
        assertEquals(132.4, handedOffQuote!!.endSec, 0.001)
        assertEquals(listOf(1, 2, 3), handedOffQuote!!.cueIndices)
        composeRule.onNodeWithTag("reader_chat_quote_banner").assertIsDisplayed()
        composeRule.onNodeWithText("引用字幕 · 0:12 - 2:12").assertIsDisplayed()
    }
}
