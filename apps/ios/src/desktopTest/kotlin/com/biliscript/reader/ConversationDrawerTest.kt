package com.biliscript.reader

import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import com.biliscript.mobile.chat.ConversationEntry
import com.biliscript.mobile.chat.GeneralChatWorkspace
import com.biliscript.mobile.chat.GeneralSegmentMessage
import com.biliscript.mobile.chat.generalSegmentEntries
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.theme.ReaderThemeMode
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class ConversationDrawerTest {
    private val ComposeUiTest.search get() = onNodeWithTag("unified_chat_drawer_search")
    private fun ComposeUiTest.history() = onNodeWithTag("unified_chat_drawer_button").performClick()

    @Test fun generalDrawerSearchesTheFullSegmentAndSelectsOnlyTheActiveRow() =
        runDesktopComposeUiTest(width = 390, height = 800) {
            val items = generalSegmentEntries(listOf(
                GeneralSegmentMessage("one", "user", "第一段", 1L),
                GeneralSegmentMessage("one", "assistant", "第一轮", 2L),
                GeneralSegmentMessage("one", "user", "第二轮提问", 3L),
                GeneralSegmentMessage("two", "user", "第二段", 4L)
            )) { "2027-01-01" }
            var selected: ConversationEntry? = null
            setContent {
                SampleTheme(ReaderThemeMode.LIGHT) {
                    var query by remember { mutableStateOf("") }
                    GeneralChatWorkspace(
                        title = "第二段", items = items, currentId = "two",
                        query = query, onQueryChange = { query = it }, onNew = {},
                        onOpen = { selected = it }, itemActions = {}
                    ) { Text("正文") }
                }
            }
            history()
            onNodeWithTag("unified_chat_item_two").assertIsSelected()
            search.performTextInput("第二轮")
            onNodeWithTag("unified_chat_item_two").assertDoesNotExist()
            onNodeWithTag("unified_chat_item_one").assertIsNotSelected().assertTextContains("第一段").performClick()
            runOnIdle { assertEquals("one", selected?.id) }
        }

    @Test fun leavingForANewConversationAndReopeningTheSameVideoDoesNotRestoreAnOpenDrawer() {
        DesktopSession {}.use { host ->
            val clip = runBlocking { host.reader.open() }
            val video = ConversationEntry("video", clip.title, "比较原文", videoKey = clip.clipKey)
            val ordinary = ConversationEntry(video.id, "普通记录", "另一个话题")
            runDesktopComposeUiTest(width = 390, height = 800) {
                var active by mutableStateOf<ConversationEntry?>(video)
                val row = hasTestTag("unified_chat_item_video")
                val videoRow = onNode(row and hasText(video.excerpt))
                val ordinaryRow = onNode(row and hasText(ordinary.excerpt))
                setContent {
                    SampleTheme(ReaderThemeMode.LIGHT) {
                        val pages = rememberSaveableStateHolder()
                        val reader = active?.videoKey != null
                        pages.SaveableStateProvider(if (reader) "reader" else "home") {
                            var query by rememberSaveable { mutableStateOf("") }
                            GeneralChatWorkspace(
                                title = active?.title.orEmpty(), items = listOf(video, ordinary),
                                currentId = active?.id, videoKey = active?.videoKey,
                                query = query, onQueryChange = { query = it }, itemActions = {},
                                onNew = { active = null }, onOpen = { active = it }
                            ) {
                                if (reader) ReaderApp(host.reader, prepared = clip, copy = {}, onBack = {})
                                else Text("普通对话")
                            }
                        }
                    }
                }
                history()
                onNodeWithText("最近").assertIsDisplayed()
                onNodeWithText("视频会话").assertIsDisplayed()
                videoRow.assertIsSelected()
                ordinaryRow.assertIsNotSelected()
                onNodeWithText("当前视频").performClick()
                ordinaryRow.assertDoesNotExist()
                search.performTextInput("原文")
                onNodeWithTag("drawer_new_conversation").performClick()
                onNodeWithText("普通对话").assertIsDisplayed()
                history()
                videoRow.assertIsDisplayed()
                ordinaryRow.performClick()
                onNodeWithTag("unified_chat_top_title").assertTextEquals("普通记录").assertIsDisplayed()
                history()
                ordinaryRow.assertIsSelected()
                videoRow.assertIsNotSelected().performClick()
                onNodeWithTag("reader-back").assertIsDisplayed()
                search.assertDoesNotExist()
                history()
                onNodeWithText("全部").assertIsSelected()
                ordinaryRow.assertIsDisplayed()
                videoRow.assertIsDisplayed()
            }
        }
    }
}
