package com.biliscript.android

import android.graphics.Bitmap
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertWidthIsAtLeast
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.biliscript.android.ui.chat.ChatPanel
import com.biliscript.android.ui.chat.ChatPanelInput
import java.io.File
import com.biliscript.android.model.ActiveTaskItem
import com.biliscript.android.model.MobileSettings
import com.biliscript.android.model.OverviewAnalysisModel
import com.biliscript.android.model.OverviewChapter
import com.biliscript.android.model.ProviderItem
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderThemeMode
import com.biliscript.android.ui.reader.DanmakuOriginals
import com.biliscript.android.ui.reader.OverviewPanel
import com.biliscript.android.ui.reader.isAiConfigMissingError
import com.biliscript.android.model.isAiProviderConfigured
import com.biliscript.android.ui.richmedia.TAG_MATH_INLINE
import com.biliscript.android.ui.richmedia.TAG_RICH_MEDIA_SKELETON
import com.biliscript.android.ui.theme.BiliScriptTheme
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class OverviewPanelTest {
    @get:Rule
    val composeRule = createComposeRule()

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
        communitySupplement = listOf(
            "热评补充：结合 3Blue1Brown 几何视角理解更直观。",
            "弹幕聚焦：01:05 处的推导步骤值得反复回看。"
        )
    )

    @Test
    fun mergedDanmakuShowsDistinctOriginalsOnDemandAndDropsThemWhenDigestChanges() {
        var digest by mutableStateOf(JSONObject("""
            {"featuredItems":[{"timeSec":12,"content":"这个公式少了负号","count":8,"likes":36,
              "variants":[{"timeSec":15,"content":"这里的公式少了负号！"}]}]}
        """))
        var jumpedSeconds: Double? = null
        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.EDITORIAL) {
                DanmakuOriginals(digest, onJumpToBilibili = { jumpedSeconds = it })
            }
        }
        composeRule.onNodeWithText("这里的公式少了负号！").assertDoesNotExist()
        composeRule.onNodeWithText("合并弹幕原文").performClick()
        composeRule.onNodeWithText("合并 8 条 · 合计 36 赞").assertIsDisplayed()
        composeRule.onNodeWithText("这个公式少了负号").assertIsDisplayed()
        composeRule.onNodeWithText("这里的公式少了负号！").assertIsDisplayed()
        composeRule.onNodeWithText("0:15").performClick()
        assertEquals(15.0, jumpedSeconds ?: -1.0, 0.01)
        composeRule.runOnIdle {
            digest = JSONObject("""{"featuredItems":[{"timeSec":5,"content":"旧弹幕","count":2}]}""")
        }
        composeRule.onNodeWithText("合并弹幕原文").assertDoesNotExist()
        composeRule.onNodeWithText("这里的公式少了负号！").assertDoesNotExist()
    }

    @Test
    fun overviewPanelRendersStructuredSectionsInlineMathJumpAndRefresh() {
        var jumpedSeconds: Double? = null
        var refreshCount by mutableIntStateOf(0)
        var deepCount by mutableIntStateOf(0)
        val overview = sampleOverview()

        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.EDITORIAL) {
                Box(modifier = Modifier.size(width = 400.dp, height = 820.dp)) {
                    OverviewPanel(
                        overview = overview,
                        activeOverviewTask = null,
                        errorMessage = null,
                        onGenerateOverview = {},
                        onForceRefresh = { refreshCount++ },
                        onDeepGenerate = { deepCount++ },
                        onCancelTask = {},
                        onJumpToBilibili = { jumpedSeconds = it },
                        modifier = Modifier.verticalScroll(rememberScrollState())
                    )
                }
            }
        }

        composeRule.onNodeWithTag("reader_overview_summary_section").assertIsDisplayed()
        composeRule.onNode(
            hasTestTag(TAG_MATH_INLINE) and hasAnyAncestor(hasTestTag("reader_overview_summary_section")),
            useUnmergedTree = true
        ).assertIsDisplayed()
        // Let async Mermaid summary block settle before scrolling so list heights remain stable
        composeRule.waitUntil(10_000) {
            composeRule.onAllNodesWithTag(TAG_RICH_MEDIA_SKELETON).fetchSemanticsNodes().isEmpty()
        }

        composeRule.onNodeWithTag("reader_overview_chapter_jump_0").performScrollTo()
            .assertIsDisplayed()
            .assertHeightIsAtLeast(44.dp)
            .assertWidthIsAtLeast(44.dp)
            .performClick()
        assertEquals(12.0, jumpedSeconds ?: -1.0, 0.01)

        // Community supplement renders
        composeRule.onNodeWithTag("reader_overview_community_section").performScrollTo().assertIsDisplayed()

        // Force refresh and one-shot deep summary trigger callbacks
        composeRule.onNodeWithTag("reader_overview_deep_generate").performScrollTo().performClick()
        assertEquals(1, deepCount)
        composeRule.onNodeWithTag("reader_overview_refresh").performScrollTo().performClick()
        assertEquals(1, refreshCount)
    }

    private fun captureOverview(name: String) {
        if (InstrumentationRegistry.getArguments().getString("layoutScreenshots") != "true") return
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val bitmap = composeRule.onNodeWithTag("reader_chat_panel").captureToImage().asAndroidBitmap()
        File(context.cacheDir, "layout-$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    @Test
    fun sourceChaptersStayStableDuringStreamingAndSpaceFinishedParagraphsEvenly() {
        val chapters = listOf(
            OverviewChapter("日落时的颜色", 35.0),
            OverviewChapter("光在大气中的路径", 112.0),
            OverviewChapter("为什么云会变红", 190.0)
        )
        var task by mutableStateOf<ActiveTaskItem?>(ActiveTaskItem(requestId = "overview", kind = "overview"))
        var result by mutableStateOf<OverviewAnalysisModel?>(null)
        var jumped: Double? = null
        composeRule.setContent {
            BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                ChatPanel(
                    ChatPanelInput(messages = emptyList(), overview = {
                        OverviewPanel(
                            overview = result, activeOverviewTask = task, sourceChapters = chapters,
                            onGenerateOverview = {}, onCancelTask = {}, onJumpToBilibili = { jumped = it },
                            errorMessage = null, aiProviderConfigured = task != null || result != null
                        )
                    }),
                    modifier = Modifier.background(BiliScriptTheme.colors.canvas)
                )
            }
        }
        val jump = composeRule.onNodeWithTag("reader_overview_chapter_jump_0")
        val second = composeRule.onNodeWithTag("reader_overview_chapter_jump_1")
        val last = composeRule.onNodeWithTag("reader_overview_chapter_jump_2")
        val initialTop = jump.fetchSemanticsNode().boundsInRoot.top
        val secondTop = second.fetchSemanticsNode().boundsInRoot.top
        val lastTop = last.fetchSemanticsNode().boundsInRoot.top
        captureOverview("chapters-loading")
        composeRule.runOnIdle { task = task!!.copy(partialText = "开始生成摘要") }
        composeRule.onNodeWithText("开始生成摘要").assertIsDisplayed()
        assertEquals(initialTop, jump.fetchSemanticsNode().boundsInRoot.top, 1f)
        assertEquals(secondTop, second.fetchSemanticsNode().boundsInRoot.top, 1f)
        assertEquals(lastTop, last.fetchSemanticsNode().boundsInRoot.top, 1f)
        composeRule.runOnIdle {
            task = null
            result = OverviewAnalysisModel(
                "太阳接近地平线时，阳光穿过的大气层更厚。蓝光在途中被大量散射，直射光里红光和橙光的比例随之增加。",
                listOf(
                    chapters[0].copy(summary = "太阳位置越低，直射光的颜色往往越暖。"),
                    chapters[1].copy(summary = "蓝光比红光更容易被空气分子散射。光程越长，这种差异就越明显。"),
                    chapters[2].copy(summary = "高处的云仍能被落日照亮，反射出偏红的阳光。\n\n低处的云可能已经落入阴影。")
                )
            )
        }
        composeRule.onNodeWithText("日落时的颜色").assertIsDisplayed()
        composeRule.onNodeWithText("核心结论").assertDoesNotExist()
        composeRule.onNodeWithText("太阳位置越低，直射光的颜色往往越暖。").assertIsDisplayed()
        val summary = composeRule.onNodeWithTag("reader_overview_summary_text_0").fetchSemanticsNode().boundsInRoot
        val short = composeRule.onNodeWithTag("reader_overview_chapter_0_text_0").fetchSemanticsNode().boundsInRoot
        val long = composeRule.onNodeWithTag("reader_overview_chapter_1_text_0").fetchSemanticsNode().boundsInRoot
        val paragraph = composeRule.onNodeWithText("高处的云仍能被落日照亮，反射出偏红的阳光。").fetchSemanticsNode().boundsInRoot
        val next = composeRule.onNodeWithText("低处的云可能已经落入阴影。").fetchSemanticsNode().boundsInRoot
        val chapterGap = second.fetchSemanticsNode().boundsInRoot.top - short.bottom
        assertTrue(long.height > short.height)
        assertEquals(chapterGap, jump.fetchSemanticsNode().boundsInRoot.top - summary.bottom, 1f)
        assertEquals(chapterGap, last.fetchSemanticsNode().boundsInRoot.top - long.bottom, 1f)
        assertTrue(next.top > paragraph.bottom && next.top - paragraph.bottom < chapterGap)
        captureOverview("chapters-ready")
        composeRule.runOnIdle {
            result = null
            task = ActiveTaskItem(requestId = "refresh", kind = "overview")
        }
        jump.performClick()
        assertEquals(35.0, jumped)
        composeRule.runOnIdle { task = null }
        composeRule.onNodeWithTag("reader_overview_open_ai_settings").assertIsDisplayed()
        composeRule.onNodeWithText("日落时的颜色").assertIsDisplayed()
    }

    @Test
    fun conclusionTimelineAndVerifiedExcerptStayReadableAcrossRefresh() {
        val result = OverviewAnalysisModel.fromJson(JSONObject("""
            {
              "hasConclusion":true,
              "summary":"拍到清晰的星空，关键在于控制曝光时间。快门开得太久，星点会被拉成长线，多拍几张再叠加可以保留更多细节。",
              "chapters":[
                {"from":0,"title":"让星星保持点状","summary":"脚架只能固定相机。随着地球自转，**星星在画面中的位置**仍然会变。镜头焦距越长，留给单次曝光的时间越短。\n\n> [0:53] 相机停下来了，地球还在转。"},
                {"from":75,"title":"三次拍摄，逐步改善画质","summary":"- 2024-01 第一次试拍：长时间曝光让星点拖出了尾巴。\n- 2024-03 缩短快门：星点清晰了，暗处却多了噪点。\n- 2024-05 多张叠加：先对齐星点，再用多张照片降低噪点。"},
                {"from":186,"title":"现场检查","summary":"- 放大画面，检查**星点边缘**。\n- 观察直方图，避免暗部细节丢失。\n\n> [6:00] 越界原话降级\n\n> [0:61] 非法时间降级\n\n> 缺少时间戳降级"}
              ]
            }
        """))
        var ready by mutableStateOf<OverviewAnalysisModel?>(null)
        var task by mutableStateOf<ActiveTaskItem?>(ActiveTaskItem(
            "first", "overview", partialText = result.summary, hasConclusion = true,
            partialChapters = result.chapters.take(1)
        ))
        var dark by mutableStateOf(false)
        var error by mutableStateOf<String?>(null)
        var jumped: Double? = null
        composeRule.setContent {
            BiliScriptTheme(if (dark) ReaderThemeMode.DARK else ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                ChatPanel(
                    ChatPanelInput(messages = emptyList(), overview = {
                        OverviewPanel(
                            overview = ready, activeOverviewTask = task,
                            sourceChapters = result.chapters.map { it.copy(summary = "") },
                            videoDurationSec = 300.0,
                            onGenerateOverview = {}, onCancelTask = {}, onJumpToBilibili = { jumped = it },
                            errorMessage = error
                        )
                    }),
                    modifier = Modifier.background(BiliScriptTheme.colors.canvas)
                )
            }
        }
        composeRule.onNodeWithText("核心结论").assertIsDisplayed()
        composeRule.onNodeWithText("星星在画面中的位置", substring = true).assertIsDisplayed()
        composeRule.onNodeWithText("**", substring = true).assertDoesNotExist()
        val firstHeading = composeRule.onNodeWithTag("reader_overview_chapter_jump_0")
        val previewTop = firstHeading.fetchSemanticsNode().boundsInRoot.top
        captureOverview("article-stream")
        composeRule.runOnIdle { ready = result; task = null }
        composeRule.onNodeWithText("第一次试拍").assertIsDisplayed()
        assertEquals(previewTop, firstHeading.fetchSemanticsNode().boundsInRoot.top, 1f)
        composeRule.onAllNodesWithTag("reader_overview_quote").assertCountEquals(1)
        composeRule.onNodeWithText("相机停下来了，地球还在转。", substring = true).assertExists()
        composeRule.onNodeWithText("越界原话降级", substring = true).assertExists()
        composeRule.onNodeWithText("非法时间降级", substring = true).assertExists()
        composeRule.onNodeWithText("缺少时间戳降级", substring = true).assertExists()
        composeRule.onNodeWithText("6:00").assertDoesNotExist()
        composeRule.onNodeWithText("0:61").assertDoesNotExist()
        captureOverview("article")
        composeRule.runOnIdle { dark = true }
        captureOverview("article-dark")
        composeRule.runOnIdle { dark = false }
        val time = composeRule.onNodeWithText("0:53")
        time.performTouchInput { down(center) }
        composeRule.mainClock.advanceTimeBy(android.view.ViewConfiguration.getTapTimeout().toLong())
        captureOverview("article-pressed")
        time.performTouchInput { up() }
        assertEquals(53.0, jumped)
        composeRule.runOnIdle { task = ActiveTaskItem("refresh", "overview", partialText = "未完成的新稿") }
        composeRule.onNodeWithText(result.summary).assertIsDisplayed()
        composeRule.onNodeWithText("未完成的新稿").assertDoesNotExist()
        composeRule.runOnIdle { task = null; error = "生成失败，请重试" }
        composeRule.onNodeWithText(result.summary).assertIsDisplayed()
        composeRule.onNodeWithText("生成失败，请重试").assertIsDisplayed()
        composeRule.runOnIdle {
            ready = result.copy(chapters = listOf(result.chapters[1].copy(
                summary = "- 2024-01 试拍：画面拖影。\n- 2024-02 调整：缩短快门。"
            )))
        }
        composeRule.onNodeWithTag("reader_overview_timeline").assertDoesNotExist()
        composeRule.onNodeWithText("2024-01 试拍：画面拖影。").assertIsDisplayed()
    }

    @Test
    fun chapterMarkdownRendersNestedListsEmphasisCodeAndDegradesOutOfRangeQuotes() {
        var jumped: Double? = null
        val overview = OverviewAnalysisModel(
            summary = "章节排版验证",
            chapters = listOf(
                OverviewChapter(
                    title = "排版章节",
                    timeSec = 0.0,
                    summary = "- 一级 *斜体* 与 `inline_code`\n  - 二级 **加粗**\n    - 三级条目\n\n> [0:10] 合法原话\n\n> [2:00] 越界原话降级\n\n> [0:75] 非法时间降级"
                )
            )
        )
        composeRule.setContent {
            BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.EDITORIAL) {
                Box(modifier = Modifier.size(width = 400.dp, height = 820.dp)) {
                    OverviewPanel(
                        overview = overview,
                        activeOverviewTask = null,
                        errorMessage = null,
                        onGenerateOverview = {},
                        onCancelTask = {},
                        onJumpToBilibili = { jumped = it },
                        videoDurationSec = 60.0,
                        modifier = Modifier.verticalScroll(rememberScrollState())
                    )
                }
            }
        }
        composeRule.onNodeWithText("一级 斜体 与 inline_code", substring = true).assertIsDisplayed()
        composeRule.onNodeWithText("二级 加粗", substring = true).assertIsDisplayed()
        composeRule.onNodeWithText("三级条目", substring = true).assertIsDisplayed()
        composeRule.onNodeWithText("*", substring = true).assertDoesNotExist()
        composeRule.onNodeWithText("`", substring = true).assertDoesNotExist()
        composeRule.onAllNodesWithText("•", substring = true).assertCountEquals(1)
        composeRule.onAllNodesWithText("◦", substring = true).assertCountEquals(2)
        composeRule.onAllNodesWithTag("reader_overview_quote").assertCountEquals(1)
        composeRule.onNodeWithText("合法原话", substring = true).assertExists()
        composeRule.onNodeWithText("越界原话降级", substring = true).assertExists()
        composeRule.onNodeWithText("非法时间降级", substring = true).assertExists()
        composeRule.onNodeWithText("2:00").assertDoesNotExist()
        composeRule.onNodeWithText("0:75").assertDoesNotExist()
        composeRule.onNodeWithText("0:10").performClick()
        assertEquals(10.0, jumped)
    }

    @Test
    fun overviewPanelHandlesStreamingCancelCostGuardMissingAiKey() {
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
                listOf(ProviderItem(id = "openai", name = "OpenAI", baseUrl = "https://api.openai.com", model = "gpt-4o", enabled = true, requiresKey = true, hasSavedKey = true, chatAvailable = true)),
                MobileSettings(defaultModel = "openai")
            )
        )
        assertTrue(isAiConfigMissingError("请在设置中填写 AI 平台密钥。"))

        var activeTask by mutableStateOf<ActiveTaskItem?>(
            ActiveTaskItem(
                requestId = "ov-stream-1",
                kind = "overview",
                progress = "正在流式提炼章节...",
                partialText = "初步结论：\$a^2 + b^2 = c^2\$\n\n```mermaid\ngraph LR\n  A --> B"
            )
        )
        var activeSubtitleTask by mutableStateOf<ActiveTaskItem?>(null)
        var chainingAsr by mutableStateOf(false)
        var costGuard by mutableStateOf<String?>(null)
        var aiConfigured by mutableStateOf(true)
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
                        activeSubtitleTask = activeSubtitleTask,
                        chainingAsrForOverview = chainingAsr,
                        subtitleProgress = "正在语音转写第 1/3 段...",
                        subtitleFraction = 0.34,
                        errorMessage = null,
                        costGuardMessage = costGuard,
                        aiProviderConfigured = aiConfigured,
                        modifier = Modifier.verticalScroll(rememberScrollState()),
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
                            activeSubtitleTask = null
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
            activeSubtitleTask = ActiveTaskItem(requestId = "asr-chain-1", kind = "asr", progress = "正在语音转写...")
            chainingAsr = true
        }
        composeRule.waitForIdle()
        composeRule.onNodeWithText("正在语音转写第 1/3 段...").assertIsDisplayed()
        composeRule.onNodeWithTag("overview_asr_progress_bar").assertIsDisplayed()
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
    }
}
