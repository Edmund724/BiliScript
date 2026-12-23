package com.biliscript.android

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imeAnimationTarget
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.size
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.SoftwareKeyboardController
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotDisplayed
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.biliscript.android.model.ActiveTaskItem
import com.biliscript.android.model.ChatMessageRecord
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderThemeMode
import com.biliscript.android.ui.chat.ChatPanel
import com.biliscript.android.ui.chat.ChatPanelInput
import com.biliscript.android.ui.theme.BiliScriptTheme
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ChatStreamPresentationTest {
    @get:Rule val composeRule = createComposeRule()

    @Test
    fun singleLongAnswerFollowsItsEndUnlessReaderHasScrolledAway() {
        val text = "回答开头\n\n" + "这是需要反复核对的字幕段落。\n\n".repeat(230) + "当前进度"
        val task = ActiveTaskItem("long-reply", "chat", partialText = text)
        val stream = MutableStateFlow(task)
        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.EDITORIAL) {
                Box(Modifier.size(360.dp, 640.dp)) {
                    ChatPanel(
                        ChatPanelInput(
                            messages = emptyList(),
                            activeChatTask = task,
                            chatStream = stream
                        )
                    )
                }
            }
        }

        composeRule.onNodeWithText("当前进度").assertIsDisplayed()
        composeRule.onNodeWithTag("reader_chat_messages").performScrollToIndex(0)
        composeRule.onNodeWithTag("chat_scroll_to_bottom").assertIsDisplayed()
        composeRule.runOnIdle { stream.value = task.copy(partialText = "$text\n\n后续内容") }
        composeRule.onNodeWithText("后续内容").assertIsNotDisplayed()
        composeRule.onNodeWithText("回答开头").assertIsDisplayed()

        composeRule.onNodeWithTag("chat_scroll_to_bottom").performClick()
        composeRule.onNodeWithText("后续内容").assertIsDisplayed()
        composeRule.runOnIdle { stream.value = task.copy(partialText = "$text\n\n后续内容\n\n回答结束") }
        composeRule.onNodeWithText("回答结束").assertIsDisplayed()
        composeRule.onNodeWithTag("chat_scroll_to_bottom").assertDoesNotExist()
    }

    @OptIn(ExperimentalLayoutApi::class)
    @Test
    fun keyboardKeepsBottomVisibleAndMovesQuestionsAboveComposer() {
        val questions = listOf(
            "结构强度设计问题具体是哪个环节？",
            "工程塑料踏板普及到什么程度？",
            "专项测试到底测出了什么？"
        )
        val messages = (0 until 14).flatMap { index ->
            listOf(
                ChatMessageRecord("u$index", "user", "第 $index 轮提问：请分析视频中的结构与材料。"),
                ChatMessageRecord(
                    "a$index",
                    "assistant",
                    "第 $index 轮回答：正文展开与数据对比。\n\n" + "详细论证段落。".repeat(6) +
                        if (index == 13) "末尾结论标记_ZZ" else "",
                    questions = if (index == 13) questions else emptyList()
                )
            )
        }
        lateinit var keyboard: SoftwareKeyboardController
        lateinit var ime: WindowInsets
        lateinit var imeTarget: WindowInsets
        composeRule.setContent {
            keyboard = checkNotNull(LocalSoftwareKeyboardController.current)
            ime = WindowInsets.ime
            imeTarget = WindowInsets.imeAnimationTarget
            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.FLYME) {
                ChatPanel(
                    input = ChatPanelInput(messages = messages),
                    modifier = Modifier.fillMaxSize().imePadding()
                )
            }
        }

        composeRule.onNodeWithText("末尾结论标记_ZZ", substring = true).assertIsDisplayed()
        composeRule.onNodeWithTag("reader_chat_input").performClick()
        composeRule.runOnIdle { keyboard.show() }

        val density = composeRule.density
        composeRule.waitUntil(5_000) {
            ime.getBottom(density) > 0 && ime.getBottom(density) == imeTarget.getBottom(density)
        }
        composeRule.waitForIdle()

        val rootHeightDp = with(density) {
            composeRule.onRoot().fetchSemanticsNode().size.height.toDp()
        }
        val composerBounds = composeRule.onNodeWithTag("reader_chat_input_bar").assertIsDisplayed()
            .getUnclippedBoundsInRoot()
        val imeBottomDp = with(density) { ime.getBottom(this).toDp() }
        assertTrue("输入栏应位于键盘上方: composer=$composerBounds rootH=$rootHeightDp imeBottom=$imeBottomDp", composerBounds.bottom <= rootHeightDp + 1.dp)

        val rowBounds = composeRule.onNodeWithTag("chat_quick_prompts_row").assertIsDisplayed()
            .getUnclippedBoundsInRoot()
        assertTrue("推荐问题应位于输入框上方", rowBounds.bottom <= composerBounds.top + 1.dp)
        composeRule.onNodeWithTag("chat_quick_prompts_column").assertDoesNotExist()

        val messagesBounds = composeRule.onNodeWithTag("reader_chat_messages").getUnclippedBoundsInRoot()
        val tailBounds = composeRule.onNodeWithText("末尾结论标记_ZZ", substring = true).assertIsDisplayed()
            .getUnclippedBoundsInRoot()
        assertTrue("对话末尾应位于推荐问题上方: tail=$tailBounds row=$rowBounds", tailBounds.bottom <= rowBounds.top + 1.dp)
        assertTrue("对话末尾应完整处于可视区域内: tail=$tailBounds list=$messagesBounds", tailBounds.top >= messagesBounds.top)
        assertTrue("对话末尾距离可视底部过远，未跟随键盘上滚: tail=$tailBounds row=$rowBounds", tailBounds.bottom >= rowBounds.top - 200.dp)
        composeRule.onNodeWithTag("chat_messages_top_fade").assertIsDisplayed()
        composeRule.onNodeWithTag("chat_messages_bottom_fade").assertDoesNotExist()
    }
}
