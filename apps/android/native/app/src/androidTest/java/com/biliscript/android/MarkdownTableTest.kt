package com.biliscript.android

import androidx.compose.foundation.layout.width
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performFirstLinkClick
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderThemeMode
import com.biliscript.android.ui.markdown.MarkdownView
import com.biliscript.android.ui.markdown.TAG_MARKDOWN_TABLE
import com.biliscript.android.ui.theme.BiliScriptTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class MarkdownTableTest {
    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun narrowTableShowsLabelsAndPreservesInlineLinks() {
        val description = "按照视频里的顺序回看笔记，把自己还没有理解的概念圈出来，再回到对应片段听一遍讲解。"
        val markdown = """
            | 方法 | 做法 | 适用场景 |
            | --- | --- | --- |
            | **重读** | $description | 第一次学习 |
            | 自测 | 对照 A\|B |
            | [原文](https://example.org) | 复盘 | 回看 |
        """.trimIndent()
        val opened = mutableListOf<String>()
        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.EDITORIAL) {
                MarkdownView(
                    markdown = markdown,
                    modifier = Modifier.width(312.dp),
                    onOpenUrl = { opened.add(it) },
                    selectable = true
                )
            }
        }

        composeRule.onAllNodesWithText("适用场景").assertCountEquals(3)
        val table = composeRule.onNodeWithTag(TAG_MARKDOWN_TABLE).getUnclippedBoundsInRoot()
        val lastField = composeRule.onNodeWithText("第一次学习").assertIsDisplayed().getUnclippedBoundsInRoot()
        assertTrue(lastField.right <= table.right)
        composeRule.onNodeWithText("对照 A|B").assertIsDisplayed()
        composeRule.onNodeWithText("原文").performFirstLinkClick()
        assertEquals(listOf("https://example.org"), opened)
    }

    @Test
    fun streamingShortTableKeepsEarlierColumnsInPlaceAsValuesArrive() {
        val markdown = mutableStateOf("| 项目 | 耗时 | 得分 |\n| --- | :---: | ---: |\n| 重读 | 8 分钟 | 68 |")
        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.DARK, palette = ReaderPalette.FLYME) {
                MarkdownView(markdown.value, modifier = Modifier.width(312.dp), isStreaming = true)
            }
        }
        val first = composeRule.onNodeWithText("68").assertIsDisplayed().getUnclippedBoundsInRoot()
        composeRule.runOnIdle { markdown.value += "\n| 对照原文进行第二轮复习 | 10 分钟 | 92 |" }
        val next = composeRule.onNodeWithText("92").assertIsDisplayed().getUnclippedBoundsInRoot()
        assertEquals(first, composeRule.onNodeWithText("68").getUnclippedBoundsInRoot())
        assertEquals(first.left, next.left)
        assertTrue(next.top >= first.bottom)
    }
}
