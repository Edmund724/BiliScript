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
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.chat.MobileChat
import com.biliscript.mobile.me.MobileProfile
import com.biliscript.mobile.navigation.MainTab
import com.biliscript.mobile.navigation.MobileTabShell
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.theme.BiliInputField
import com.biliscript.mobile.theme.ReaderPalette
import com.biliscript.mobile.theme.ReaderThemeMode
import java.io.File
import javax.imageio.ImageIO
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class NavigationRenderingTest {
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
                                        turns = emptyList(), busy = false, draft = draft, error = null,
                                        selectedSeconds = 9.0, language = "en", onDraft = { draft = it },
                                        onAsk = {}, onStop = {}, onRetry = {}, onJump = {}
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
}
