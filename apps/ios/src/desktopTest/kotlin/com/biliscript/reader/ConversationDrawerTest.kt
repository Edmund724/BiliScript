package com.biliscript.reader

import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import com.biliscript.mobile.chat.ConversationEntry
import com.biliscript.mobile.chat.GeneralChatWorkspace
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.theme.ReaderThemeMode
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class ConversationDrawerTest {
    private val ComposeUiTest.search get() = onNodeWithTag("unified_chat_drawer_search")
    private fun ComposeUiTest.history() = onNodeWithTag("unified_chat_drawer_button").performClick()

    @Test fun aRepeatedConversationIdStaysDistinctAcrossOrdinaryAndVideoHistories() =
        runDesktopComposeUiTest(width = 390, height = 800) {
            val ordinary = ConversationEntry("same", "普通对话", "一般提问")
            val video = ConversationEntry("same", "片中原文", "笔记", videoKey = "part:1")
            var selected: ConversationEntry? = null
            setContent {
                SampleTheme(ReaderThemeMode.LIGHT) {
                    GeneralChatWorkspace(
                        title = ordinary.title, items = listOf(ordinary, video), currentId = ordinary.id,
                        query = "", onQueryChange = {}, onNew = {}, onOpen = { selected = it }, itemActions = {}
                    ) { Text("正文") }
                }
            }
            history()
            val rows = onAllNodesWithTag("unified_chat_item_same")
            rows.assertCountEquals(2)
            rows[0].assertIsSelected().assertTextContains(ordinary.title)
            rows[1].assertIsNotSelected().assertTextContains(video.title).performClick()
            runOnIdle { assertEquals(video, selected) }
        }

    @Test fun leavingForANewConversationAndReopeningTheSameVideoDoesNotRestoreAnOpenDrawer() {
        DesktopSession {}.use { host ->
            val clip = runBlocking { host.reader.open() }
            val video = ConversationEntry("video", clip.title, "比较原文", videoKey = clip.clipKey)
            val ordinary = ConversationEntry("chat", "普通记录", "另一个话题")
            runDesktopComposeUiTest(width = 390, height = 800) {
                var active by mutableStateOf<ConversationEntry?>(video)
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
                onNodeWithText("当前视频").performClick()
                search.performTextInput("原文")
                onNodeWithTag("drawer_new_conversation").performClick()
                onNodeWithText("普通对话").assertIsDisplayed()
                history()
                search.performTextInput("比较")
                onNodeWithTag("unified_chat_item_video").performClick()
                onNodeWithTag("reader-back").assertIsDisplayed()
                search.assertIsNotDisplayed()
                history()
                onNodeWithText("全部").assertIsSelected()
                onNodeWithTag("unified_chat_item_chat").assertIsDisplayed().performClick()
                onNodeWithTag("unified_chat_top_title").assertTextEquals("普通记录").assertIsDisplayed()
                search.assertIsNotDisplayed()
                history()
                onNodeWithTag("unified_chat_item_chat").assertIsDisplayed()
                onNodeWithTag("unified_chat_item_video").assertIsDisplayed()
            }
        }
    }
}
