package com.biliscript.android

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.click
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performKeyInput
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.pressKey
import androidx.compose.ui.test.swipeRight
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.biliscript.android.model.ChatMessageRecord
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderThemeMode
import com.biliscript.android.ui.chat.ChatPanel
import com.biliscript.android.ui.chat.ChatPanelInput
import com.biliscript.android.ui.markdown.MarkdownView
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.widgets.TAG_WIDGET_FALLBACK_CARD
import com.biliscript.android.ui.widgets.TAG_WIDGET_STREAMING_SKELETON
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class DiagramWidgetsTest {
    @get:Rule
    val compose = createComposeRule()

    private fun waitForText(text: String) {
        compose.waitUntil(5_000L) { compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() }
    }

    @Test
    fun chartIsInteractiveAtFenceCloseAndRetainsSelectionThroughCompletionAndExpansion() {
        val source = mutableStateOf(
            """~~~biliscript-chart
                |{"title":"负载","unit":"次","x":["甲","乙","丙"],"timestamps":[0,60,120],
                |"series":[{"type":"line","name":"请求","values":[2,null,4]},
                |{"type":"rule","name":"基准","value":3}]}
            """.trimMargin()
        )
        val live = mutableStateOf(true)
        val theme = mutableStateOf(ReaderThemeMode.LIGHT)
        val jumps = mutableListOf<Double>()
        val haptics = compose.setContentRecordingHaptics {
            BiliScriptTheme(theme.value, ReaderPalette.EDITORIAL) {
                Column(Modifier.width(320.dp).verticalScroll(rememberScrollState())) {
                    MarkdownView(source.value, isStreaming = live.value, diagramSeekLimit = 130.0, onJumpToTime = { jumps.add(it) })
                }
            }
        }
        compose.onNodeWithTag(TAG_WIDGET_STREAMING_SKELETON).assertIsDisplayed()
        compose.runOnIdle { source.value += "\n~~~" }
        waitForText("请求")
        compose.onNodeWithTag("diagram_chart_plot").performTouchInput { click(center) }
        compose.onNodeWithText("请求").assertTextContains("缺失")
        compose.onNodeWithText("基准").performClick()
        compose.onNodeWithTag("diagram_chart_plot").performTouchInput {
            swipeRight(startX = width * 0.45f, endX = width * 0.95f)
        }
        compose.onNodeWithText("请求").assertTextContains("4 次")
        assertEquals(listOf(HapticFeedbackType.SegmentFrequentTick), haptics)
        compose.runOnIdle { source.value += "\n\n尾段" }
        compose.runOnIdle {
            live.value = false
            theme.value = ReaderThemeMode.DARK
        }
        compose.onNodeWithContentDescription("放大图解").performClick()
        compose.onNodeWithText("基准").assertTextContains("已隐藏")
        compose.onNodeWithText("请求").assertTextContains("4 次")
        compose.onNodeWithContentDescription("上一项").performClick()
        compose.onNodeWithContentDescription("关闭图解").performClick()
        compose.onNodeWithText("请求").assertTextContains("缺失")
        assertTrue(jumps.isEmpty())
        compose.onNodeWithContentDescription("跳转到 01:00").performClick()
        assertEquals(listOf(60.0), jumps)
    }

    @Test
    fun presetSliderSelectsPathAndOnlyReliableVideoContextAllowsSeeking() {
        val answer = """~~~biliscript-flow
            |{"title":"请求链","parameter":"缓存策略","nodes":["浏览器","网关","缓存"],
            |"steps":[{"label":"绕过","detail":"访问网关","path":[0,1]},
            |{"label":"命中","detail":"直接读取缓存","path":[0,2],"timestamp":125}]}
            |~~~""".trimMargin()
        val jumps = mutableListOf<Double>()
        val input = mutableStateOf(
            ChatPanelInput(
                messages = listOf(ChatMessageRecord(id = "flow", role = "assistant", content = answer)),
                isVideoContext = false,
                diagramSeekLimit = 180.0,
                onJumpToTime = { jumps.add(it) }
            )
        )
        compose.setContent {
            BiliScriptTheme(ReaderThemeMode.DARK, ReaderPalette.FLYME) { ChatPanel(input.value) }
        }
        waitForText("访问网关")
        val slider = compose.onNodeWithContentDescription("缓存策略")
        slider.performSemanticsAction(SemanticsActions.RequestFocus)
            .performKeyInput { pressKey(Key.DirectionRight) }
        compose.onNodeWithText("直接读取缓存").assertExists()
        slider.performKeyInput { pressKey(Key.DirectionLeft) }
        compose.onNodeWithText("访问网关").assertExists()
        slider.performSemanticsAction(SemanticsActions.SetProgress) { assertTrue(it(1f)) }
        compose.onNodeWithText("直接读取缓存").assertExists()
        compose.onNodeWithContentDescription("浏览器 → 缓存").assertExists()
        compose.onNodeWithContentDescription("跳转到 02:05").assertDoesNotExist()
        compose.runOnIdle { input.value = input.value.copy(isVideoContext = true, diagramSeekLimit = null) }
        compose.onNodeWithContentDescription("跳转到 02:05").assertDoesNotExist()
        compose.runOnIdle { input.value = input.value.copy(diagramSeekLimit = 90.0) }
        compose.onNodeWithContentDescription("跳转到 02:05").assertDoesNotExist()
        compose.runOnIdle { input.value = input.value.copy(diagramSeekLimit = 180.0) }
        assertTrue(jumps.isEmpty())
        compose.onNodeWithContentDescription("跳转到 02:05").performClick()
        assertEquals(listOf(125.0), jumps)
    }

    @Test
    fun hidingOneStackKeepsAnotherChartInTheSameAnswerVisible() {
        val answer = """~~~biliscript-chart
            |{"title":"收支","stacked":true,"x":["甲","乙"],"series":[
            |{"type":"bar","name":"现金","values":[10,-5]},
            |{"type":"bar","name":"转账","values":[20,-2]}]}
            |~~~
            |~~~biliscript-chart
            |{"title":"预估","sample":true,"x":["甲","乙"],"series":[
            |{"type":"area","name":"预计","values":[11,12]},
            |{"type":"point","name":"实际","values":[8,14]}]}
            |~~~""".trimMargin()
        compose.setContent {
            BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                Column(Modifier.verticalScroll(rememberScrollState())) { MarkdownView(answer) }
            }
        }
        waitForText("现金")
        waitForText("预计")
        compose.onNodeWithText("现金").performClick()
        compose.onNodeWithText("现金").assertTextContains("已隐藏")
        compose.onNodeWithText("预计").performScrollTo().assertTextContains("11")
        compose.onNodeWithText("示例数据", substring = true).assertExists()
    }

    @Test
    fun unsupportedWidgetAndInvalidFlowDoNotHideHtmlExamplesOrFollowingText() {
        val answer = """~~~widget
            |<script>legacyWidget()</script>
            |~~~
            |~~~biliscript-flow
            |{"title":"过程","nodes":["起点"],"steps":[]}
            |~~~
            |~~~html
            |<p>示例</p>
            |~~~
            |尾段""".trimMargin()
        compose.setContent {
            BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                Column(Modifier.verticalScroll(rememberScrollState())) { MarkdownView(answer) }
            }
        }
        compose.onNodeWithText("此图解需要浏览器扩展", substring = true).assertExists()
        compose.onNodeWithText("legacyWidget", substring = true).assertDoesNotExist()
        compose.waitUntil(5_000L) {
            compose.onAllNodesWithText("流程图解数据不完整", substring = true).fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithTag(TAG_WIDGET_FALLBACK_CARD).performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("<p>示例</p>").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("尾段").performScrollTo().assertIsDisplayed()
    }
}
