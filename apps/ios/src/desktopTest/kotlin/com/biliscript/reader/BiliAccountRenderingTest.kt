package com.biliscript.reader

import androidx.compose.foundation.layout.width
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toAwtImage
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.me.*
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.theme.ReaderPalette
import com.biliscript.mobile.theme.ReaderThemeMode
import java.io.File
import javax.imageio.ImageIO
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class BiliAccountRenderingTest {
    private val reader = AuthAccountState.Authenticated(42, "春日读者")

    @Test fun loginAndLogoutKeepTheProfileActionsIndependent() {
        runDesktopComposeUiTest(width = 320, height = 780) {
            var user by mutableStateOf<AuthAccountState>(AuthAccountState.Anonymous)
            var action = ""
            setContent {
                SampleTheme(ReaderThemeMode.DARK, ReaderPalette.EDITORIAL, 130) {
                    MeTabContent(
                        accountState = user,
                        onRefreshAccount = { action = "refresh" },
                        onOpenAuthLogin = { user = reader },
                        onOpenWatchHistory = { action = "history" },
                        onOpenFavorites = { action = "favorites" },
                        onOpenWatchLater = { action = "later" },
                        onOpenSettings = { action = "settings" },
                        onOpenModels = { action = "models" },
                        onRequestLogout = { user = AuthAccountState.Anonymous }
                    )
                }
            }
            onNodeWithTag("me_item_logout").assertDoesNotExist()
            onNodeWithTag("me_account_login_row").performClick()
            onNodeWithText(reader.uname, useUnmergedTree = true).assertIsDisplayed()
            onNodeWithTag("me_account_card").performClick()
            runOnIdle { assertEquals("refresh", action) }
            onNodeWithTag("me_item_history").performClick()
            runOnIdle { assertEquals("history", action) }
            onNodeWithTag("me_item_favorites").performClick()
            runOnIdle { assertEquals("favorites", action) }
            onNodeWithTag("me_item_watchlater").performClick()
            runOnIdle { assertEquals("later", action) }
            onNodeWithTag("me_item_models").performClick()
            runOnIdle { assertEquals("models", action) }
            assertTrue(ImageIO.write(onRoot().captureToImage().toAwtImage(), "png",
                File("build/bili-account-320-editorial-dark-130.png")))
            onNodeWithTag("me_item_logout").performClick()
            onNodeWithText(reader.uname, useUnmergedTree = true).assertDoesNotExist()
            onNodeWithTag("me_account_login_row").assertIsDisplayed()
        }
    }

    @Test fun historyCursorAndSearchSurviveResizeAndOpenTheSelectedEpisode() {
        val pages = ArrayDeque(listOf(
            """{"items":[{"bvid":"BV1aA1111111","title":"雪山","durationSec":45}],
                "hasMore":true,"cursor":{"max":"12","view_at":"34","business":"archive"}}""",
            """{"items":[{"bvid":"BV1aA1111111","title":"雪山"},
                {"business":"pgc","epid":"78","title":"海边","partTitle":"第一集","durationSec":30,"progressSec":"7"}]}"""
        ))
        runDesktopComposeUiTest(width = 840, height = 720) {
            var width by mutableStateOf(599.dp)
            var latest: WatchHistoryCursor? = null
            var selected = ""
            setContent {
                SampleTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME, 115) {
                    WatchHistoryList(
                        accountState = reader,
                        loadPage = { cursor, _ ->
                            latest = cursor
                            Result.success(parseWatchHistoryPage(pages.removeFirst()))
                        },
                        officialError = null, onBack = {}, onOpenVideo = { selected = it },
                        onOpenAuthLogin = {}, onOpenOfficialWeb = {}, modifier = Modifier.width(width)
                    )
                }
            }
            onNodeWithTag("watch_history_item_BV1aA1111111").assertIsDisplayed()
            onNodeWithTag("watch_history_load_more").performClick()
            onNodeWithTag("watch_history_item_ep78").assertIsDisplayed()
            runOnIdle {
                assertEquals(WatchHistoryCursor(12, 34, "archive"), latest)
                width = 600.dp
            }
            onNodeWithTag("watch_history_search_input").performTextInput("第一集")
            runOnIdle { width = 601.dp }
            onNodeWithTag("watch_history_item_BV1aA1111111").assertDoesNotExist()
            runOnIdle { width = 840.dp }
            onNodeWithText("0:07 / 0:30", useUnmergedTree = true).assertIsDisplayed()
            onNodeWithTag("watch_history_item_ep78").performClick()
            runOnIdle { assertEquals("https://www.bilibili.com/bangumi/play/ep78", selected) }
        }
    }
}
