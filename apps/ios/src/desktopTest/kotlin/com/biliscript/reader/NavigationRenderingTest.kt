package com.biliscript.reader

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toAwtImage
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.chat.ChatComposerDraft
import com.biliscript.mobile.chat.ChatArchive
import com.biliscript.mobile.chat.ConversationEntry
import com.biliscript.mobile.chat.MobileChat
import com.biliscript.mobile.chat.VideoChatContext
import com.biliscript.mobile.me.MobileProfile
import com.biliscript.mobile.navigation.MainTab
import com.biliscript.mobile.navigation.MobileTabShell
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.theme.BiliInputField
import com.biliscript.mobile.theme.ReaderPalette
import com.biliscript.mobile.theme.ReaderThemeMode
import java.io.File
import javax.imageio.ImageIO
import kotlinx.coroutines.yield
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class NavigationRenderingTest {
    @Test fun splitAtSixHundredKeepsTheSelectedTimeReadableNextToTheContextButton() {
        DesktopSession { yield() }.use { host ->
            runDesktopComposeUiTest(width = 600, height = 740) {
                setContent { DesktopContent(host.reader, ReaderThemeMode.LIGHT, ReaderPalette.FLYME, 130) }
                waitUntil(timeoutMillis = 15_000) { onAllNodesWithTag("selected").fetchSemanticsNodes().isNotEmpty() }
                onNodeWithTag("subtitle_cue_body_1").performClick()
                onNodeWithTag("question").performTextInput("未发送")
                val picture = File("build/reports/reader-screenshots/chat-split-600-130.png")
                picture.parentFile.mkdirs()
                assertTrue(ImageIO.write(onNodeWithTag("workspace").captureToImage().toAwtImage(), "png", picture))
                val layout = mutableListOf<TextLayoutResult>()
                onNodeWithTag("selected").assertTextEquals("已选 0:09")
                    .performSemanticsAction(SemanticsActions.GetTextLayoutResult) { assertTrue(it(layout)) }
                assertFalse("选中时间被操作按钮挤掉", layout.single().hasVisualOverflow)
                onNodeWithTag("context").assertIsDisplayed().assertHasClickAction()
                onNodeWithTag("send").assertIsDisplayed().assertHasClickAction()
                onNodeWithTag("question").assertTextContains("未发送")
            }
        }
    }

    @Test fun resizingAndSwitchingTabsKeepsIndependentDrafts() {
        runDesktopComposeUiTest(width = 840, height = 780) {
            var width by mutableStateOf(320.dp)
            var selected by mutableStateOf(MainTab.COMPANION)
            var keyboard by mutableStateOf(false)
            var settingsOpened = false
            setContent {
                Box(Modifier.width(width)) {
                    SampleTheme(ReaderThemeMode.DARK, ReaderPalette.EDITORIAL, 130) {
                        MobileTabShell(selected, { selected = it }, imeVisibleOverride = keyboard) { tab ->
                            when (tab) {
                                MainTab.COMPANION -> {
                                    var link by rememberSaveable { mutableStateOf("") }
                                    BiliInputField(link, { link = it }, "视频链接", inputTestTag = "video-link")
                                }
                                MainTab.CHAT -> {
                                    var draft by rememberSaveable { mutableStateOf("") }
                                    MobileChat(
                                        turns = emptyList(), busy = false, draft = ChatComposerDraft(draft), error = null,
                                        conversationKey = "en", onDraft = { draft = it.text },
                                        onSubmit = {}, onEdit = { _, _ -> },
                                        onStop = {}, onRetry = {},
                                        video = VideoChatContext(9.0, "英文", "双语字幕", onAsk = {}, onJump = {})
                                    )
                                }
                                MainTab.ME -> MobileProfile(
                                    onOpenSettings = { settingsOpened = true },
                                    modifier = Modifier.fillMaxSize(),
                                    onOpenFavorites = { selected = MainTab.COMPANION }
                                )
                            }
                        }
                    }
                }
            }
            onNodeWithTag("video-link").performTextInput("BV1qW4y1a7fU")
            onNodeWithTag("main_tab_chat").performClick()
            onNodeWithTag("question").performTextInput("继续解释")
            onNodeWithTag("question").assertTextContains("继续解释")
            runOnIdle { keyboard = true }
            onNodeWithTag("main_bottom_nav").assertDoesNotExist()
            onNodeWithTag("selected").assertTextEquals("已选 0:09")
            runOnIdle { keyboard = false }
            onNodeWithTag("main_tab_me").performClick()
            onNodeWithTag("me_item_favorites").assertIsDisplayed()
            onNodeWithTag("me_item_logout").assertDoesNotExist()
            onNodeWithTag("me_item_watchlater").assertDoesNotExist()
            onNodeWithTag("me_item_settings").performClick()
            runOnIdle { assertTrue(settingsOpened) }
            assertTrue(ImageIO.write(onNodeWithTag("main_tab_shell").captureToImage().toAwtImage(),
                "png", File("build/profile-320-editorial-dark-130.png")))
            runOnIdle { width = 599.dp }
            onNodeWithTag("main_bottom_nav").assertIsDisplayed()
            runOnIdle { width = 600.dp }
            onNodeWithTag("main_bottom_nav").assertDoesNotExist()
            onNodeWithTag("main_nav_rail").assertIsDisplayed()
            onNodeWithTag("main_tab_me").assertIsSelected()
            onNodeWithTag("main_tab_chat").performClick()
            onNodeWithTag("question").assertTextContains("继续解释")
            runOnIdle { width = 840.dp }
            onNodeWithTag("main_tab_companion").performClick()
            onNodeWithTag("video-link").assertTextContains("BV1qW4y1a7fU")
            runOnIdle { width = 320.dp }
            onNodeWithTag("video-link").assertTextContains("BV1qW4y1a7fU")
            onNodeWithTag("main_tab_chat").performClick()
            onNodeWithTag("question").assertTextContains("继续解释")
        }
    }

    @Test fun archiveSearchOpensOnlyTheSelectedVideo() {
        runDesktopComposeUiTest(width = 390, height = 764) {
            val first = ConversationEntry("a", "视频甲", "第一段", "11-03 12:42", "作者甲", url = "https://example.test/a")
            val second = ConversationEntry("b", "视频乙", "字幕和生成", "11-08 16:14", "作者乙", url = "https://example.test/b")
            var opened: ConversationEntry? = null
            setContent {
                SampleTheme(ReaderThemeMode.LIGHT) {
                    var query by rememberSaveable { mutableStateOf("") }
                    ChatArchive(listOf(first, second), query, { query = it }, { opened = it })
                }
            }
            onNodeWithTag("unified_chat_drawer_search").performTextInput("作者甲")
            onNodeWithTag("unified_chat_item_a").assertIsDisplayed()
            onNodeWithTag("unified_chat_item_b").assertDoesNotExist()
            onNodeWithTag("unified_chat_drawer_search").performTextReplacement("不存在")
            onNodeWithText("没有找到匹配的对话。").assertIsDisplayed()
            onNodeWithTag("unified_chat_drawer_search_clear").performClick()
            onNodeWithTag("unified_chat_item_b").assertIsDisplayed()
            onNodeWithTag("unified_chat_drawer_search").performTextInput("生成")
            onNodeWithTag("unified_chat_item_b").performClick()
            runOnIdle { assertEquals(second, opened) }
        }
    }
}
