package com.biliscript.android

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.biliscript.android.model.ActiveTaskItem
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderThemeMode
import com.biliscript.android.ui.chat.ChatPanel
import com.biliscript.android.ui.chat.ChatPanelInput
import com.biliscript.android.ui.theme.BiliScriptTheme
import kotlinx.coroutines.flow.MutableStateFlow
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
                            activeConversationTitle = "字幕分析",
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
}
