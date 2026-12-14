package com.biliscript.android

import android.content.Intent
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
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertWidthIsAtLeast
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextInputSelection
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.biliscript.android.export.ArtifactExporter
import com.biliscript.android.export.DEFAULT_OBSIDIAN_MAX_URI_LENGTH
import com.biliscript.android.export.NoteTemplateRenderer
import com.biliscript.android.export.ObsidianUriResult
import com.biliscript.android.model.ActiveTaskItem
import com.biliscript.android.model.HighlightItem
import com.biliscript.android.model.MobileSettings
import com.biliscript.android.model.OverviewAnalysisModel
import com.biliscript.android.model.OverviewChapter
import com.biliscript.android.model.OverviewQuote
import com.biliscript.android.model.ProviderItem
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderThemeMode
import com.biliscript.android.model.SubtitleCue
import com.biliscript.android.model.VideoClip
import com.biliscript.android.ui.reader.NotesPanel
import com.biliscript.android.ui.reader.OverviewPanel
import com.biliscript.android.ui.reader.isAiConfigMissingError
import com.biliscript.android.ui.reader.isAiProviderConfigured
import com.biliscript.android.ui.richmedia.TAG_RICH_MEDIA_SKELETON
import com.biliscript.android.ui.theme.BiliScriptTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.TimeZone

@RunWith(AndroidJUnit4::class)
class OverviewAndNotesExportTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val context = InstrumentationRegistry.getInstrumentation().targetContext

    private fun sampleClip(
        pageIndex: Int = 2,
        uploadDate: String = "2026-04-12",
        url: String = "https://www.bilibili.com/video/BV1test23901?p=$pageIndex&biliscript_reader=1"
    ): VideoClip = VideoClip(
        clipKey = "bilibili|BV1test23901|302",
        site = "bilibili",
        bvid = "BV1test23901",
        aid = 654321L,
        cid = 302L,
        pageIndex = pageIndex,
        totalPages = 3,
        title = "线性代数 / 特征值与矩阵分解",
        author = "数学频道",
        url = url,
        uploadDate = uploadDate,
        durationSec = 900.0,
        subtitleBody = listOf(
            SubtitleCue(from = 12.0, to = 18.0, content = "首先引入特征方程概念"),
            SubtitleCue(from = 65.0, to = 72.0, content = "接着推导正交对角化过程")
        )
    )

    private fun sampleOverview(): OverviewAnalysisModel = OverviewAnalysisModel(
        summary = "本节通过 \$E = mc^2\$ 引入能量与矩阵谱分解的直觉。\n\n```mermaid\ngraph TD\n  A[输入] --> B[分解]\n```",
        chapters = listOf(
            OverviewChapter(
                title = "特征值定义",
                timeSec = 12.0,
                summary = "说明 \$A v = \\lambda v\$ 的几何意义"
            ),
            OverviewChapter(
                title = "正交对角化",
                timeSec = 65.0,
                summary = "对称矩阵存在正交特征基"
            )
        ),
        quotes = listOf(
            OverviewQuote(
                content = "特征向量指明了线性变换中保持方向不变的轴线。",
                timeSec = 65.0
            )
        ),
        communitySupplement = listOf(
            "热评补充：结合 3Blue1Brown 几何视角理解更直观。",
            "弹幕聚焦：01:05 处的推导步骤值得反复回看。"
        )
    )

    @Test
    fun noteTemplateRendererHandlesIfBlocksVariablesLinkifyAndDateFileName() {
        val clip = sampleClip()
        val overview = sampleOverview()
        val highlights = listOf(
            HighlightItem(id = "h1", text = "对称矩阵必可正交对角化", from = 65.0, source = "subtitle", createdAt = 1L),
            HighlightItem(id = "h2", text = "保持方向不变的轴线", from = 12.0, source = "overview", createdAt = 2L)
        )
        val settings = MobileSettings(
            noteExportTemplate = "",
            noteIncludeDateInFilename = true,
            bilingualDisplayOrder = "original-first"
        )

        val rendered = NoteTemplateRenderer.renderVideoNote(
            clip = clip,
            overview = overview,
            noteDraft = "我的复习记录：回看 [1:05] 的推导。\n\n```kotlin\n// 代码块里的 [0:12] 和 `0:12` 不应被替换\n```",
            highlights = highlights,
            cues = clip.subtitleBody,
            secondaryCues = listOf(
                SubtitleCue(from = 12.0, to = 18.0, content = "Introduce characteristic equation"),
                SubtitleCue(from = 65.0, to = 72.0, content = "Derive orthogonal diagonalization")
            ),
            settings = settings,
            nowMillis = 1_760_000_000_000L,
            timeZone = TimeZone.getTimeZone("UTC")
        )

        assertEquals("2026-04-12-线性代数 _ 特征值与矩阵分解.md", rendered.fileName)
        assertEquals(
            "线性代数 _ 特征值与矩阵分解.md",
            NoteTemplateRenderer.buildNoteFileName(clip, includeDate = false)
        )

        // 150+ char video title trims only the base stem and preserves .md extension
        val longTitle = "超长线性代数与矩阵特征值正交对角化笔记标题测试".repeat(7)
        assertTrue(longTitle.length >= 150)
        val longClip = clip.copy(title = longTitle)
        val longNoteNameWithDate = NoteTemplateRenderer.buildNoteFileName(
            clip = longClip,
            includeDate = true,
            nowMillis = 1_760_000_000_000L,
            timeZone = TimeZone.getTimeZone("UTC")
        )
        assertTrue("Expected <= 120 chars, got ${longNoteNameWithDate.length}", longNoteNameWithDate.length <= 120)
        assertTrue("Expected <= 240 UTF-8 bytes", longNoteNameWithDate.toByteArray(Charsets.UTF_8).size <= 240)
        assertTrue("Expected .md preserved, got $longNoteNameWithDate", longNoteNameWithDate.endsWith(".md"))

        val longRendered = NoteTemplateRenderer.renderVideoNote(
            clip = longClip,
            overview = overview,
            noteDraft = "长标题导出验证",
            settings = settings,
            nowMillis = 1_760_000_000_000L,
            timeZone = TimeZone.getTimeZone("UTC")
        )
        assertTrue(longRendered.fileName.length <= 120)
        assertTrue(longRendered.fileName.toByteArray(Charsets.UTF_8).size <= 240)
        assertTrue("Expected .md preserved, got ${longRendered.fileName}", longRendered.fileName.endsWith(".md"))

        val writtenLongNote = ArtifactExporter.writeTempExportFile(
            context = context,
            fileName = "$longTitle.md",
            text = longRendered.markdown
        )
        try {
            assertTrue(writtenLongNote.exists())
            assertTrue(writtenLongNote.name.length <= 120)
            assertTrue(writtenLongNote.name.toByteArray(Charsets.UTF_8).size <= 240)
            assertTrue("Temp note file must keep .md, got ${writtenLongNote.name}", writtenLongNote.name.endsWith(".md"))
        } finally {
            writtenLongNote.delete()
        }

        // Default template frontmatter & conditional sections
        assertTrue(rendered.markdown.startsWith("---\ntitle: \"线性代数 / 特征值与矩阵分解\""))
        assertTrue(rendered.markdown.contains("site: \"bilibili\""))
        assertTrue(rendered.markdown.contains("bvid: \"BV1test23901\""))
        assertTrue(rendered.markdown.contains("source: \"https://www.bilibili.com/video/BV1test23901?p=2\""))
        assertFalse("biliscript_reader query should be stripped", rendered.markdown.contains("biliscript_reader"))
        assertTrue(rendered.markdown.contains("## 摘要"))
        assertTrue(rendered.markdown.contains("## 章节"))
        assertTrue(rendered.markdown.contains("## 金句"))
        assertTrue(rendered.markdown.contains("## 划词笔记"))
        assertFalse("Empty ai_note conditional section should be omitted", rendered.markdown.contains("## 视频笔记"))

        // Linkified timestamps preserve p=2 & convert `0:12` and [1:05] outside code fences
        assertTrue(rendered.markdown.contains("[0:12](https://www.bilibili.com/video/BV1test23901/?p=2&t=12)"))
        assertTrue(rendered.markdown.contains("[1:05](https://www.bilibili.com/video/BV1test23901/?p=2&t=65)"))
        assertTrue(
            "Code fence timestamps must remain untouched",
            rendered.markdown.contains("// 代码块里的 [0:12] 和 `0:12` 不应被替换")
        )
        assertTrue(rendered.markdown.contains("对称矩阵必可正交对角化"))
        assertTrue(rendered.markdown.contains("保持方向不变的轴线"))

        // Custom template supports all variables including ai_note and subtitles
        val customVars = NoteTemplateRenderer.buildVariables(
            clip = clip,
            overview = overview,
            noteDraft = "草稿正文",
            highlights = highlights,
            cues = clip.subtitleBody,
            aiNote = "<think>内部思考</think>整理后的精炼结论"
        )
        val customOutput = NoteTemplateRenderer.renderTemplate(
            template = "# {{title}} ({{videoId}}/{{site}})\n{{#if ai_note}}AI: {{ai_note}}{{/if}}\n{{#if subtitles}}\nSUB:\n{{subtitles}}\n{{/if}}",
            variables = customVars
        )
        assertTrue(customOutput.contains("# 线性代数 / 特征值与矩阵分解 (BV1test23901/bilibili)"))
        assertTrue(customOutput.contains("AI: 整理后的精炼结论"))
        assertFalse(customOutput.contains("内部思考"))
        assertTrue(customOutput.contains("`0:12` 首先引入特征方程概念"))

        // Bangumi episode timestamp deep-link
        val bangumiClip = VideoClip(
            clipKey = "bilibili|bangumi:ep12345|1",
            bvid = "bangumi:ep12345",
            url = "https://www.bilibili.com/bangumi/play/ep12345"
        )
        val bangumiLinkified = NoteTemplateRenderer.linkifyNoteTimestamps("- `1:30` 关键台词", bangumiClip)
        assertEquals("- [1:30](https://www.bilibili.com/bangumi/play/ep12345?t=90) 关键台词", bangumiLinkified)

        // Helper API for appending AI replies and deduplicating overview quotes
        val appended = NoteTemplateRenderer.appendMarkdownToNoteDraft("已有内容", "<think>x</think>新增 AI 回答", "AI 解答")
        assertEquals("已有内容\n\n### AI 解答\n\n新增 AI 回答", appended)
        val (afterFirst, addedFirst) = NoteTemplateRenderer.appendOverviewQuoteToHighlights(
            emptyList(),
            OverviewQuote("金句一", 10.0),
            nowMillis = 1000L
        )
        assertTrue(addedFirst)
        assertEquals(1, afterFirst.size)
        assertEquals("overview", afterFirst[0].source)
        val (afterDup, addedDup) = NoteTemplateRenderer.appendOverviewQuoteToHighlights(
            afterFirst,
            OverviewQuote("金句一", 10.0),
            nowMillis = 2000L
        )
        assertFalse(addedDup)
        assertEquals(1, afterDup.size)
    }

    @Test
    fun obsidianUriNormalAndLongClipboardFallbackAndLongFileProviderExport() {
        // Normal URI with vault & folder
        val withFolder = NoteTemplateRenderer.buildObsidianUri(
            vault = "My Vault",
            folder = "/Videos/BiliScript/",
            fileName = "2026-04-12-测试 笔记.md",
            content = "# Hello World"
        )
        assertFalse(withFolder.usedClipboardFallback)
        assertTrue(withFolder.uri.startsWith("obsidian://new?"))
        assertTrue(withFolder.uri.contains("vault=My%20Vault"))
        assertTrue(withFolder.uri.contains("file=Videos%2FBiliScript%2F2026-04-12-"))
        assertTrue(withFolder.uri.contains("content=%23%20Hello%20World"))
        assertFalse("Must use %20 instead of + for spaces", withFolder.uri.contains("Hello+World"))

        // Without folder -> uses name=<base>
        val withoutFolder = NoteTemplateRenderer.buildObsidianUri(
            vault = "",
            folder = "",
            fileName = "SimpleNote.md",
            content = "Body"
        )
        assertFalse(withoutFolder.usedClipboardFallback)
        assertTrue(withoutFolder.uri.contains("name=SimpleNote"))
        assertFalse(withoutFolder.uri.contains("file="))
        assertFalse(withoutFolder.uri.contains("vault="))

        // Long content exceeds maxUriLength -> switches to clipboard=true
        val longContent = buildString {
            repeat(500) { idx ->
                append("- [0:12](https://www.bilibili.com/video/BV1test23901/?t=12) 长笔记条目 #$idx 用于验证超长笔记降级剪贴板策略与无截断文件导出。\n")
            }
        }
        assertTrue(longContent.length > DEFAULT_OBSIDIAN_MAX_URI_LENGTH)
        val fallback = NoteTemplateRenderer.buildObsidianUri(
            vault = "Study",
            folder = "Bili",
            fileName = "LongNote.md",
            content = longContent,
            maxUriLength = DEFAULT_OBSIDIAN_MAX_URI_LENGTH
        )
        assertTrue(fallback.usedClipboardFallback)
        assertTrue(fallback.uri.contains("clipboard=true"))
        assertFalse(fallback.uri.contains("content="))
        assertTrue(fallback.uri.length < 300)

        // Long note FileProvider export writes full text without Binder TransactionTooLargeException risk
        val veryLongNote = longContent.repeat(3)
        assertTrue("Expected > 100k chars, got ${veryLongNote.length}", veryLongNote.length > 100_000)
        val exportedFile = ArtifactExporter.writeTempExportFile(
            context = context,
            fileName = "2026-04-12-超长笔记.md",
            text = veryLongNote
        )
        try {
            assertTrue(exportedFile.exists())
            assertEquals(veryLongNote, exportedFile.readText(Charsets.UTF_8))
            val shareIntent = ArtifactExporter.createShareIntent(
                context = context,
                file = exportedFile,
                mimeType = "text/markdown",
                chooserTitle = "分享 Markdown 笔记"
            )
            assertEquals(Intent.ACTION_CHOOSER, shareIntent.action)
            val inner = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                shareIntent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
            } else {
                @Suppress("DEPRECATION")
                shareIntent.getParcelableExtra(Intent.EXTRA_INTENT)
            }
            assertNotNull(inner)
            assertEquals("text/markdown", inner!!.type)
            assertTrue((inner.flags and Intent.FLAG_GRANT_READ_URI_PERMISSION) != 0)
            val streamUri = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                inner.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
            } else {
                @Suppress("DEPRECATION")
                inner.getParcelableExtra(Intent.EXTRA_STREAM)
            }
            assertNotNull(streamUri)
            assertEquals("content", streamUri!!.scheme)
            assertEquals("${context.packageName}.fileprovider", streamUri.authority)
        } finally {
            exportedFile.delete()
        }
    }

    @Test
    fun overviewPanelRendersStructuredSectionsInlineMathQuoteSaveJumpAndRefresh() {
        var jumpedSeconds: Double? = null
        var refreshCount by mutableIntStateOf(0)
        var savedHighlights by mutableStateOf<List<HighlightItem>>(emptyList())
        val overview = sampleOverview()

        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.EDITORIAL) {
                Box(modifier = Modifier.size(width = 400.dp, height = 820.dp)) {
                    OverviewPanel(
                        overview = overview,
                        activeOverviewTask = null,
                        streamingOverviewText = "",
                        streamingProgress = "",
                        errorMessage = null,
                        onGenerateOverview = {},
                        onForceRefresh = { refreshCount++ },
                        onCancelTask = {},
                        onJumpToBilibili = { jumpedSeconds = it },
                        highlights = savedHighlights,
                        onSaveQuoteToNotes = { quote ->
                            val (next, added) = NoteTemplateRenderer.appendOverviewQuoteToHighlights(savedHighlights, quote)
                            savedHighlights = next
                            added
                        }
                    )
                }
            }
        }

        // Core summary renders inline math without raw $ delimiters
        composeRule.onNodeWithTag("reader_overview_summary_section").assertIsDisplayed()
        composeRule.onNodeWithText("E = mc", substring = true).assertIsDisplayed()
        // Let async Mermaid summary block settle before scrolling so list heights remain stable
        composeRule.waitUntil(10_000) {
            composeRule.onAllNodesWithTag(TAG_RICH_MEDIA_SKELETON).fetchSemanticsNodes().isEmpty()
        }

        // Chapter 44dp+ timestamp pill triggers jump
        composeRule.onNodeWithTag("reader_overview_panel")
            .performScrollToNode(hasTestTag("reader_overview_chapter_jump_0"))
        composeRule.onNodeWithTag("reader_overview_chapter_jump_0")
            .assertIsDisplayed()
            .assertHeightIsAtLeast(44.dp)
            .assertWidthIsAtLeast(44.dp)
            .performClick()
        assertEquals(12.0, jumpedSeconds ?: -1.0, 0.01)

        // Quote save-to-notes saves overview highlight and updates label
        composeRule.onNodeWithTag("reader_overview_panel")
            .performScrollToNode(hasTestTag("reader_overview_quote_save_0"))
        composeRule.onNodeWithTag("reader_overview_quote_save_0")
            .assertIsDisplayed()
            .assertHeightIsAtLeast(44.dp)
            .performClick()
        composeRule.waitForIdle()
        assertEquals(1, savedHighlights.size)
        assertEquals("overview", savedHighlights[0].source)
        assertEquals(65.0, savedHighlights[0].from ?: -1.0, 0.01)
        composeRule.onNodeWithText("已存入笔记").assertIsDisplayed()

        // Community supplement renders
        composeRule.onNodeWithTag("reader_overview_panel")
            .performScrollToNode(hasTestTag("reader_overview_community_section"))
        composeRule.onNodeWithTag("reader_overview_community_section").assertIsDisplayed()

        // Force refresh triggers callback
        composeRule.onNodeWithTag("reader_overview_panel")
            .performScrollToNode(hasTestTag("reader_overview_refresh"))
        composeRule.onNodeWithTag("reader_overview_refresh").performClick()
        assertEquals(1, refreshCount)
    }

    @Test
    fun overviewPanelHandlesStreamingCancelCostGuardMissingAiKeyAndSubmoduleToggles() {
        // Provider configuration helpers
        assertFalse(isAiProviderConfigured(emptyList(), MobileSettings(defaultModel = "openai")))
        assertFalse(
            isAiProviderConfigured(
                listOf(ProviderItem(id = "openai", name = "OpenAI", baseUrl = "https://api.openai.com", model = "gpt-4o", enabled = true, requiresKey = true, hasSavedKey = false)),
                MobileSettings(defaultModel = "openai")
            )
        )
        assertTrue(
            isAiProviderConfigured(
                listOf(ProviderItem(id = "openai", name = "OpenAI", baseUrl = "https://api.openai.com", model = "gpt-4o", enabled = true, requiresKey = true, hasSavedKey = true)),
                MobileSettings(defaultModel = "openai")
            )
        )
        assertTrue(isAiConfigMissingError("请在设置中填写 AI 平台密钥。"))

        var activeTask by mutableStateOf<ActiveTaskItem?>(
            ActiveTaskItem(requestId = "ov-stream-1", kind = "overview", progress = "正在流式提炼章节...")
        )
        var streamText by mutableStateOf("初步结论：\$a^2 + b^2 = c^2\$\n\n```mermaid\ngraph LR\n  A --> B")
        var activeAsrTask by mutableStateOf<ActiveTaskItem?>(null)
        var chainingAsr by mutableStateOf(false)
        var costGuard by mutableStateOf<String?>(null)
        var aiConfigured by mutableStateOf(true)
        var summaryEnabled by mutableStateOf(true)
        var chaptersEnabled by mutableStateOf(true)
        var quotesEnabled by mutableStateOf(true)
        var cancelledId: String? = null
        var cancelledAsrChainCount = 0
        var confirmedCostCount = 0
        var openAiSettingsCount = 0

        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.DARK, palette = ReaderPalette.FLYME) {
                Box(modifier = Modifier.size(width = 400.dp, height = 780.dp)) {
                    OverviewPanel(
                        overview = null,
                        activeOverviewTask = activeTask,
                        activeAsrTask = activeAsrTask,
                        chainingAsrForOverview = chainingAsr,
                        asrProgress = "正在语音转写第 1/3 段...",
                        streamingOverviewText = streamText,
                        streamingProgress = "正在流式提炼章节...",
                        errorMessage = null,
                        costGuardMessage = costGuard,
                        aiProviderConfigured = aiConfigured,
                        overviewAiSummary = summaryEnabled,
                        overviewAiChapters = chaptersEnabled,
                        overviewAiQuotes = quotesEnabled,
                        onGenerateOverview = {},
                        onConfirmCostGuard = {
                            confirmedCostCount++
                            costGuard = null
                        },
                        onDismissCostGuard = { costGuard = null },
                        onCancelTask = { cancelledId = it },
                        onCancelAsrChain = {
                            cancelledAsrChainCount++
                            chainingAsr = false
                            activeAsrTask = null
                        },
                        onJumpToBilibili = {},
                        onOpenAiSettings = { openAiSettingsCount++ }
                    )
                }
            }
        }

        // Streaming shows unclosed rich-media skeleton & cancel action
        composeRule.onNodeWithTag("reader_overview_progress").assertIsDisplayed()
        composeRule.onNodeWithTag(TAG_RICH_MEDIA_SKELETON).assertIsDisplayed()
        composeRule.onNodeWithTag("reader_overview_cancel").performClick()
        assertEquals("ov-stream-1", cancelledId)

        // On-demand ASR chaining displays ASR progress and cancels chain cleanly
        composeRule.runOnUiThread {
            activeTask = null
            streamText = ""
            activeAsrTask = ActiveTaskItem(requestId = "asr-chain-1", kind = "asr", progress = "正在语音转写...")
            chainingAsr = true
        }
        composeRule.waitForIdle()
        composeRule.onNodeWithText("正在语音转写第 1/3 段...").assertIsDisplayed()
        composeRule.onNodeWithTag("reader_overview_cancel").performClick()
        composeRule.waitForIdle()
        assertEquals(1, cancelledAsrChainCount)

        // Cost Guard dialog renders and confirms
        composeRule.runOnUiThread {
            costGuard = "费用确认：本次长视频预计消耗 42,000 tokens，是否继续？"
        }
        composeRule.waitForIdle()
        composeRule.onNodeWithText("长视频费用确认").assertIsDisplayed()
        composeRule.onNodeWithText("确认本次生成").performClick()
        composeRule.waitForIdle()
        assertEquals(1, confirmedCostCount)
        composeRule.onNodeWithText("长视频费用确认").assertDoesNotExist()

        // Missing AI key shows explicit CTA button
        composeRule.runOnUiThread {
            aiConfigured = false
        }
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("reader_overview_missing_ai_config").assertIsDisplayed()
        composeRule.onNodeWithTag("reader_overview_open_ai_settings")
            .assertIsDisplayed()
            .assertHeightIsAtLeast(44.dp)
            .performClick()
        assertEquals(1, openAiSettingsCount)

        // All submodules disabled shows explicit guidance
        composeRule.runOnUiThread {
            aiConfigured = true
            summaryEnabled = false
            chaptersEnabled = false
            quotesEnabled = false
        }
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("reader_overview_submodules_disabled").assertIsDisplayed()
    }

    @Test
    fun notesPanelSupportsLiveEditPreviewHighlightsExportAndConditionalObsidian() {
        val clip = sampleClip()
        val overview = sampleOverview()
        var draft by mutableStateOf("初始笔记：理解 \$\\alpha + \\beta\$")
        var highlights by mutableStateOf(
            listOf(
                HighlightItem(id = "sub-1", text = "字幕关键摘录", from = 12.0, source = "subtitle", createdAt = 1L),
                HighlightItem(id = "ov-1", text = "概览精选金句", from = 65.0, source = "overview", createdAt = 2L)
            )
        )
        var obsidianInstalled by mutableStateOf(false)
        var showNotes by mutableStateOf(true)
        var fullSheetRequested = 0
        var saveCount = 0
        var flushCount = 0
        var jumpedSeconds: Double? = null
        var copiedMarkdown: String? = null
        var sharedFile: File? = null
        var sharedIntent: Intent? = null
        var openedObsidian: ObsidianUriResult? = null

        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.EDITORIAL) {
                Box(modifier = Modifier.size(width = 400.dp, height = 840.dp)) {
                    if (showNotes) {
                        NotesPanel(
                            clip = clip,
                            overview = overview,
                            cues = clip.subtitleBody,
                            settings = MobileSettings(
                                obsidianVaultName = "Knowledge",
                                obsidianFolder = "Videos",
                                noteIncludeDateInFilename = true
                            ),
                            noteDraft = draft,
                            onNoteDraftChange = { draft = it },
                            saving = false,
                            savedNotice = null,
                            highlights = highlights,
                            onSaveNow = { saveCount++ },
                            onFlushDraft = { flushCount++ },
                            onDeleteHighlight = { id -> highlights = highlights.filterNot { it.id == id } },
                            onJumpToBilibili = { jumpedSeconds = it },
                            onRequestFullSheet = { fullSheetRequested++ },
                            obsidianInstalledOverride = obsidianInstalled,
                            onCopyMarkdownOverride = { copiedMarkdown = it },
                            onShareExportOverride = { intent, file, _ ->
                                sharedIntent = intent
                                sharedFile = file
                            },
                            onOpenObsidianOverride = { uriResult, _ ->
                                openedObsidian = uriResult
                            }
                        )
                    }
                }
            }
        }

        // Live draft edit & full-sheet request on focus
        composeRule.onNodeWithTag("reader_notes_input").performClick()
        composeRule.onNodeWithTag("reader_notes_input").performTextInputSelection(TextRange(draft.length))
        composeRule.onNodeWithTag("reader_notes_input").performTextInput("\n补充 [1:05] 推导")
        composeRule.waitForIdle()
        assertTrue(draft.contains("补充 [1:05] 推导"))
        assertTrue(fullSheetRequested > 0)

        // Toggle Preview mode renders inline math cleanly
        composeRule.onNodeWithText("预览").performClick()
        composeRule.onNodeWithTag("reader_notes_preview").assertIsDisplayed()
        composeRule.onNodeWithText("α + β", substring = true).assertIsDisplayed()

        // Obsidian hidden when not installed
        composeRule.onNodeWithTag("reader_notes_panel")
            .performScrollToNode(hasTestTag("reader_notes_export_bar"))
        composeRule.onNodeWithTag("reader_notes_export_copy").assertIsDisplayed().assertHeightIsAtLeast(44.dp)
        composeRule.onNodeWithTag("reader_notes_export_share").assertIsDisplayed()
        composeRule.onNodeWithTag("reader_notes_export_downloads").assertIsDisplayed()
        composeRule.onNodeWithTag("reader_notes_export_save_as").assertIsDisplayed()
        composeRule.onNodeWithTag("reader_notes_export_obsidian").assertDoesNotExist()

        // Copy action renders full Markdown template with linkified timestamps
        composeRule.onNodeWithTag("reader_notes_export_copy").performClick()
        composeRule.waitForIdle()
        assertNotNull(copiedMarkdown)
        assertTrue(copiedMarkdown!!.contains("title: \"线性代数 / 特征值与矩阵分解\""))
        assertTrue(copiedMarkdown!!.contains("[1:05](https://www.bilibili.com/video/BV1test23901/?p=2&t=65)"))
        assertTrue(saveCount > 0)

        // Share action creates temp .md file via FileProvider
        composeRule.onNodeWithTag("reader_notes_export_share").performClick()
        composeRule.waitUntil(5_000) { sharedFile != null && sharedIntent != null }
        try {
            assertTrue(sharedFile!!.exists())
            assertTrue(sharedFile!!.readText(Charsets.UTF_8).contains("字幕关键摘录"))
        } finally {
            sharedFile?.delete()
        }

        // Enable Obsidian -> button appears & triggers URI builder (and long-note clipboard fallback)
        composeRule.runOnUiThread { obsidianInstalled = true }
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("reader_notes_export_obsidian")
            .assertIsDisplayed()
            .assertHeightIsAtLeast(44.dp)
            .performClick()
        composeRule.waitForIdle()
        assertNotNull(openedObsidian)
        assertFalse(openedObsidian!!.usedClipboardFallback)
        assertTrue(openedObsidian!!.uri.startsWith("obsidian://new?vault=Knowledge&file=Videos%2F"))

        // Long draft exceeds Obsidian URI limit -> copies full Markdown to clipboard and passes clipboard=true
        composeRule.runOnUiThread {
            copiedMarkdown = null
            openedObsidian = null
            draft = "超长复习笔记段落。".repeat(700)
        }
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("reader_notes_panel")
            .performScrollToNode(hasTestTag("reader_notes_export_obsidian"))
        composeRule.onNodeWithTag("reader_notes_export_obsidian").performClick()
        composeRule.waitForIdle()
        assertNotNull(openedObsidian)
        assertTrue(openedObsidian!!.usedClipboardFallback)
        assertTrue(openedObsidian!!.uri.contains("clipboard=true"))
        assertNotNull("Long note fallback must copy full Markdown to clipboard first", copiedMarkdown)
        assertTrue(copiedMarkdown!!.length > 6000)

        // Highlights manager: jump pill (44dp+) and single-tap delete
        composeRule.onNodeWithTag("reader_notes_panel")
            .performScrollToNode(hasTestTag("reader_notes_highlight_jump_ov-1"))
        composeRule.onNodeWithTag("reader_notes_highlight_jump_ov-1")
            .assertIsDisplayed()
            .assertHeightIsAtLeast(44.dp)
            .performClick()
        assertEquals(65.0, jumpedSeconds ?: -1.0, 0.01)

        composeRule.onNodeWithTag("reader_notes_highlight_delete_sub-1").performClick()
        composeRule.waitForIdle()
        assertEquals(1, highlights.size)
        assertEquals("ov-1", highlights[0].id)

        // Disposing NotesPanel flushes unsaved draft immediately
        composeRule.runOnUiThread { showNotes = false }
        composeRule.waitForIdle()
        assertEquals(1, flushCount)
    }
}
