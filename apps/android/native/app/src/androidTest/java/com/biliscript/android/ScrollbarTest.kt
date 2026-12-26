package com.biliscript.android

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.click
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performMouseInput
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.biliscript.android.model.HistoryItem
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderThemeMode
import com.biliscript.android.model.VideoPageItem
import com.biliscript.android.ui.home.CompanionTabContent
import com.biliscript.android.ui.markdown.CodeBlockView
import com.biliscript.android.ui.markdown.MarkdownView
import com.biliscript.android.ui.reader.MultiPagePickerDialog
import com.biliscript.android.ui.theme.BiliLazyColumn
import com.biliscript.android.ui.theme.BiliPrimaryButton
import com.biliscript.android.ui.theme.BiliScriptTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ScrollbarTest {
    @get:Rule val composeRule = createComposeRule()

    private val pages = List(100) { VideoPageItem("第 ${it + 1} 集", "", it + 1) }

    private fun showPicker(onSelect: (VideoPageItem) -> Unit) {
        val open = mutableStateOf(false)
        composeRule.setContent {
            BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                Box(Modifier.fillMaxSize()) {
                    BiliPrimaryButton("选集", onClick = { open.value = true })
                    if (open.value) MultiPagePickerDialog(pages, 1, 0, onSelect, { open.value = false })
                }
            }
        }
        composeRule.onNodeWithText("选集").performClick()
    }

    @Test
    fun mouseDragsPickerToLastPageWithoutSelectingAnItem() {
        var selected: VideoPageItem? = null
        showPicker { selected = it }
        val list = composeRule.onNode(SemanticsMatcher.keyIsDefined(SemanticsProperties.VerticalScrollAxisRange))
        list.performMouseInput {
            moveTo(Offset(right - 2.dp.toPx(), 10.dp.toPx()))
            press()
            moveTo(Offset(right - 2.dp.toPx(), bottom - 4.dp.toPx()))
            release()
        }
        composeRule.onNodeWithTag("reader_multip_item_100").assertIsDisplayed()
        composeRule.runOnIdle { assertEquals(null, selected) }
    }

    @Test
    fun bookshelfMouseDragReachesIncompleteLastRowAndReturnsToSearch() {
        val history = List(101) { HistoryItem(clipKey = it.toString(), title = "视频 $it") }
        composeRule.setContent {
            BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                CompanionTabContent(
                    videoInput = "",
                    onVideoInputChange = {},
                    openingSource = null,
                    errorMessage = null,
                    onSubmitInput = {},
                    onPasteClipboard = {},
                    history = history,
                    historyKeyword = "",
                    onHistoryKeywordChange = {},
                    onOpenHistoryItem = {},
                    onDeleteHistory = {}
                )
            }
        }
        val list = composeRule.onNodeWithTag("home_history_list")
        list.performMouseInput {
            moveTo(Offset(right - 2.dp.toPx(), 10.dp.toPx()))
            press()
            moveTo(Offset(right - 2.dp.toPx(), bottom - 4.dp.toPx()))
            release()
        }
        composeRule.onNodeWithTag("home_history_item_100").assertIsDisplayed()
        list.performMouseInput {
            moveTo(Offset(right - 2.dp.toPx(), bottom - 10.dp.toPx()))
            press()
            moveTo(Offset(right - 2.dp.toPx(), 4.dp.toPx()))
            release()
        }
        composeRule.onNodeWithTag("home_history_search_toggle").assertIsDisplayed()
    }

    @Test
    fun touchAtPickerEdgeStillSelectsTheFirstPage() {
        var selected: VideoPageItem? = null
        showPicker { selected = it }
        composeRule.onNodeWithTag("reader_multip_item_1").performTouchInput {
            click(Offset(right - 2.dp.toPx(), centerY))
        }
        composeRule.runOnIdle { assertEquals(pages.first(), selected) }
    }

    @Test
    fun clippedCodeCanBeDraggedAtTheVisibleBottomOfTheList() {
        composeRule.setContent {
            BiliScriptTheme(ReaderThemeMode.DARK, ReaderPalette.EDITORIAL) {
                BiliLazyColumn(Modifier.width(240.dp).height(168.dp).testTag("viewport")) {
                    item { CodeBlockView("text", ("long code ".repeat(30) + "\n").repeat(30)) }
                }
            }
        }
        val axis = SemanticsProperties.HorizontalScrollAxisRange
        val code = composeRule.onNode(SemanticsMatcher.keyIsDefined(axis))
        composeRule.onNodeWithTag("viewport").performMouseInput {
            moveTo(Offset(10.dp.toPx(), bottom - 3.dp.toPx()))
            press()
            moveTo(Offset(right - 2.dp.toPx(), bottom - 3.dp.toPx()))
            release()
        }
        val range = code.fetchSemanticsNode().config[axis]
        assertTrue(range.maxValue() > 0f)
        assertEquals(range.maxValue(), range.value(), 1f)
    }

    @Test
    fun wideTableTracksTheViewportAfterVerticalScrolling() {
        val markdown = "|第一列|第二列|第三列|第四列|第五列|\n|---|---|---|---|---|\n" +
            "|当前进度|参与人数|课程进度|剩余时间|统计结果|\n".repeat(16)
        composeRule.setContent {
            BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                BiliLazyColumn(Modifier.width(240.dp).height(200.dp).testTag("viewport")) {
                    item { MarkdownView(markdown) }
                }
            }
        }
        val viewport = composeRule.onNodeWithTag("viewport")
        viewport.performSemanticsAction(SemanticsActions.ScrollBy) { assertTrue(it(0f, 120f)) }
        val vertical = viewport.fetchSemanticsNode().config[SemanticsProperties.VerticalScrollAxisRange]
        assertTrue(vertical.value() > 0f)
        viewport.performMouseInput {
            moveTo(Offset(8.dp.toPx(), bottom - 3.dp.toPx()))
            press()
            moveTo(Offset(right - 3.dp.toPx(), bottom - 3.dp.toPx()))
            release()
        }
        val axis = SemanticsProperties.HorizontalScrollAxisRange
        val range = composeRule.onNode(SemanticsMatcher.keyIsDefined(axis)).fetchSemanticsNode().config[axis]
        assertTrue(range.maxValue() > 0f)
        assertEquals(range.maxValue(), range.value(), 1f)
    }

    @Test
    fun horizontalMouseDragReachesEndOfLongCode() {
        composeRule.setContent {
            BiliScriptTheme(ReaderThemeMode.DARK, ReaderPalette.EDITORIAL) {
                CodeBlockView("text", "long code ".repeat(80), modifier = Modifier.width(220.dp))
            }
        }
        val axis = SemanticsProperties.HorizontalScrollAxisRange
        val code = composeRule.onNode(SemanticsMatcher.keyIsDefined(axis))
        code.performMouseInput {
            moveTo(Offset(8.dp.toPx(), bottom - 2.dp.toPx()))
            press()
            moveTo(Offset(right - 4.dp.toPx(), bottom - 2.dp.toPx()))
            release()
        }
        val range = code.fetchSemanticsNode().config[axis]
        assertTrue(range.maxValue() > 0f)
        assertEquals(range.maxValue(), range.value(), 1f)
    }
}
