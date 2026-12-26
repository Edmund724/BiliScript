package com.biliscript.android

import android.graphics.Bitmap
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.biliscript.android.model.AuthAccountState
import com.biliscript.android.model.PersonalLibraryPage
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderThemeMode
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.chat.ChatHistorySubpage
import com.biliscript.android.ui.chat.ConversationResults
import com.biliscript.android.ui.me.FavoritesContent
import com.biliscript.android.ui.me.WatchHistoryContent
import com.biliscript.android.ui.me.WatchLaterContent
import com.biliscript.android.ui.navigation.EdgeToEdgeContent
import com.biliscript.android.ui.navigation.LocalBottomOverlayPadding
import com.biliscript.android.ui.navigation.SettingsRoute
import com.biliscript.android.ui.settings.SettingsScreen
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliSubpageScaffold
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.security.KeyStore
import java.util.UUID

@RunWith(AndroidJUnit4::class)
class CenteredEmptyStatesTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val account = AuthAccountState.Authenticated(mid = 1, uname = "测试账号")
    private val emptyPage = PersonalLibraryPage(items = emptyList(), hasMore = false, page = 1)

    @Test
    fun transferInstructionsAndButtonShareThePageCenter() {
        val database = "transfer-layout-${UUID.randomUUID()}.db"
        val host = ReaderHost(context, NativeStorage(context, database))
        val store = ReaderStore(context, host, UiBootstrapPrefs(context))
        try {
            show { SettingsScreen(SettingsRoute("transfer"), store, {}, { _, _ -> }, {}) }
            val description = composeRule.onNodeWithText("先在电脑扩展中打开「设置 → 发送密钥到手机」。")
                .assertIsDisplayed().getUnclippedBoundsInRoot()
            val button = composeRule.onNodeWithText("接收 API Key").assertIsDisplayed().getUnclippedBoundsInRoot()
            assertCentered(description.top, button.bottom, boundsBottom("settings_back_button"), boundsBottom("settings_screen"))
            capture("01-transfer")
        } finally {
            store.close()
            runBlocking { host.close() }
            context.deleteDatabase(database)
            KeyStore.getInstance("AndroidKeyStore").apply {
                load(null)
                deleteEntry(database)
            }
        }
    }

    @Test
    fun watchHistoryCentersLoginAndEmptyResultsBelowTheirControls() {
        val state = mutableStateOf<AuthAccountState>(AuthAccountState.Anonymous)
        show {
            WatchHistoryContent(
                accountState = state.value,
                items = emptyList(),
                keyword = "没有这条记录",
                hasMore = false,
                loading = false,
                loadingMore = false,
                errorMessage = null,
                officialError = null,
                onBack = {},
                onKeywordChange = {},
                onRefresh = {},
                onLoadMore = {},
                onOpenVideo = {},
                onOpenAuthLogin = {},
                onOpenOfficialWeb = {}
            )
        }
        assertLoginCentered("登录后查看 B 站观看历史", "watch_history")
        capture("02-history-login")

        composeRule.runOnIdle { state.value = account }
        assertResultsCentered("watch_history")
        capture("06-history-empty")
    }

    @Test
    fun favoritesCentersLoginAndEmptyResultsBelowSearchAndFilters() {
        val state = mutableStateOf<AuthAccountState>(AuthAccountState.Anonymous)
        show {
            FavoritesContent(
                accountState = state.value,
                loadFolders = { Result.success(emptyList()) },
                loadPreview = { Result.success(emptyList()) },
                loadVideos = { _, _, _ -> Result.success(emptyPage) },
                officialError = null,
                onBack = {},
                onOpenVideo = {},
                onOpenAuthLogin = {},
                onOpenOfficialWeb = {}
            )
        }
        assertLoginCentered("登录后浏览收藏夹与订阅合集", "favorites")
        capture("03-favorites-login")

        composeRule.runOnIdle { state.value = account }
        assertTrue(boundsBottom("favorites_tabs") <= boundsTop("favorites_search_input"))
        assertResultsCentered("favorites")
        capture("07-favorites-empty")
    }

    @Test
    fun watchLaterCentersLoginAndEmptyResultsBelowTheirControls() {
        val state = mutableStateOf<AuthAccountState>(AuthAccountState.Anonymous)
        show {
            WatchLaterContent(
                accountState = state.value,
                keyword = "",
                pageState = emptyPage,
                loading = false,
                loadingMore = false,
                errorMessage = null,
                officialError = null,
                onBack = {},
                onKeywordChange = {},
                onRefresh = {},
                onLoadMore = {},
                onOpenVideo = {},
                onOpenAuthLogin = {},
                onOpenOfficialWeb = {}
            )
        }
        assertLoginCentered("登录后查看 B 站稍后再看", "watch_later")
        capture("04-watch-later-login")

        composeRule.runOnIdle { state.value = account }
        assertResultsCentered("watch_later")
        capture("08-watch-later-empty")
    }

    @Test
    fun videoConversationHistoryCentersTheEmptyMessageAndActionTogether() {
        var topInset = 0.dp
        var bottomInset = 0.dp
        show {
            BiliSubpageScaffold(
                title = "对话历史",
                isScrolled = false,
                onBack = {},
                backButtonTestTag = "video_history_back"
            ) { topOverlayPadding ->
                val bottomOverlayPadding = LocalBottomOverlayPadding.current
                SideEffect {
                    topInset = topOverlayPadding
                    bottomInset = bottomOverlayPadding
                }
                ChatHistorySubpage(
                    results = ConversationResults(emptyList(), false, "当前视频暂无历史对话。"),
                    query = "",
                    onQueryChange = {},
                    activeConversationId = "",
                    onSelectConversation = {},
                    onNewConversation = {},
                    onDeleteConversation = {},
                    topOverlayPadding = topOverlayPadding
                )
            }
        }
        capture("05-video-history")
        val panel = composeRule.onNodeWithTag("reader_conversation_history_panel").assertIsDisplayed().getUnclippedBoundsInRoot()
        val (availableTop, availableBottom) = composeRule.runOnIdle { panel.top + topInset to panel.bottom - bottomInset }
        assertCentered(
            boundsTop("reader_history_new_button"), boundsBottom("reader_history_empty"),
            availableTop, availableBottom, tolerance = 4f
        )
    }

    private fun show(content: @Composable () -> Unit) {
        composeRule.setContent {
            BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME, fontSizeScale = 100) {
                EdgeToEdgeContent(Modifier) { content() }
            }
        }
    }

    private fun assertLoginCentered(title: String, page: String) {
        val heading = composeRule.onNodeWithText(title).assertIsDisplayed().getUnclippedBoundsInRoot()
        assertCentered(heading.top, boundsBottom("${page}_official_web_button"),
            boundsBottom("${page}_back_button"), boundsBottom("${page}_screen"))
    }

    private fun assertResultsCentered(page: String) {
        val searchBottom = boundsBottom("${page}_search_input")
        assertTrue(searchBottom < boundsTop("${page}_empty"))
        assertCentered(boundsTop("${page}_empty"), boundsBottom("${page}_empty"),
            searchBottom, boundsBottom("${page}_list"))
    }

    private fun boundsTop(tag: String): Dp =
        composeRule.onNodeWithTag(tag).assertIsDisplayed().getUnclippedBoundsInRoot().top

    private fun boundsBottom(tag: String): Dp =
        composeRule.onNodeWithTag(tag).assertIsDisplayed().getUnclippedBoundsInRoot().bottom

    private fun assertCentered(top: Dp, bottom: Dp, availableTop: Dp, availableBottom: Dp, tolerance: Float = 32f) {
        assertEquals("内容前后留白", (top - availableTop).value, (availableBottom - bottom).value, tolerance)
    }

    private fun capture(name: String) {
        if (InstrumentationRegistry.getArguments().getString("layoutScreenshots") != "true") return
        val image = composeRule.onRoot().captureToImage().asAndroidBitmap()
        File(context.cacheDir, "layout-$name.png").outputStream().use { image.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
}
