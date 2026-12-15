package com.biliscript.android

import android.content.Intent
import android.net.Uri
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.DeviceConfigurationOverride
import androidx.compose.ui.test.ForcedSize
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeLeft
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.test.espresso.Espresso
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.biliscript.android.model.AuthAccountState
import com.biliscript.android.model.HistoryItem
import com.biliscript.android.model.PersonalLibraryPage
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderThemeMode
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.home.HomeScreenContent
import com.biliscript.android.ui.home.PersonalLibraryContent
import com.biliscript.android.ui.home.PersonalLibraryTab
import com.biliscript.android.ui.navigation.AppNavHost
import com.biliscript.android.ui.theme.BiliScriptTheme
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.security.KeyStore
import java.util.UUID

@RunWith(AndroidJUnit4::class)
class OnboardingHomeAndLibraryTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val context = InstrumentationRegistry.getInstrumentation().targetContext

    private fun withIsolatedStore(block: (ReaderStore, UiBootstrapPrefs) -> Unit) {
        val database = "ui-test-${UUID.randomUUID()}.db"
        val prefs = UiBootstrapPrefs(context)
        context.applicationContext
            .getSharedPreferences(UiBootstrapPrefs.PREFS_NAME, android.content.Context.MODE_PRIVATE)
            .edit()
            .clear()
            .commit()
        val host = ReaderHost(context, NativeStorage(context, database))
        val store = ReaderStore(context, host, prefs)
        try {
            block(store, prefs)
        } finally {
            runCatching { composeRule.waitForIdle() }
            store.close()
            runBlocking { host.close() }
            context.deleteDatabase(database)
            KeyStore.getInstance("AndroidKeyStore").apply {
                load(null)
                if (containsAlias(database)) deleteEntry(database)
            }
        }
    }

    @Test
    fun onboardingStepNavigationThemeSwitchingAndFinishPersistOnboarded() {
        withIsolatedStore { store, prefs ->
            var resolvedDark = false
            var resolvedPalette = ReaderPalette.FLYME

            composeRule.setContent {
                val settings by store.settings.collectAsState()
                BiliScriptTheme(
                    mode = settings.readerTheme,
                    palette = settings.readerPalette,
                    fontSizeScale = settings.readerFontSizeScale
                ) {
                    resolvedDark = BiliScriptTheme.isDark
                    resolvedPalette = BiliScriptTheme.palette
                    AppNavHost(
                        store = store,
                        initialOnboarded = false,
                        launchRequest = null,
                        onLaunchRequestConsumed = {}
                    )
                }
            }

            // Step 1: initial state and 4-quadrant orthogonal switching
            composeRule.onNodeWithTag("onboarding_screen").assertIsDisplayed()
            composeRule.onNodeWithTag("onboarding_step_indicator").assertIsDisplayed()
            composeRule.onNodeWithText("1 / 3").assertIsDisplayed()
            composeRule.onNodeWithText("外观与排版").assertIsDisplayed()

            // Switch to Dark + Editorial orthogonally
            composeRule.onNodeWithText("深色").performClick()
            composeRule.waitUntil(5_000) { store.settings.value.readerTheme == ReaderThemeMode.DARK }
            composeRule.onNodeWithText("Editorial").performClick()
            composeRule.waitUntil(5_000) { store.settings.value.readerPalette == ReaderPalette.EDITORIAL }
            composeRule.waitForIdle()
            assertTrue(resolvedDark)
            assertEquals(ReaderPalette.EDITORIAL, resolvedPalette)

            // Switch Light while keeping Editorial orthogonal
            composeRule.onNodeWithText("浅色").performClick()
            composeRule.waitUntil(5_000) { store.settings.value.readerTheme == ReaderThemeMode.LIGHT }
            composeRule.waitForIdle()
            assertFalse(resolvedDark)
            assertEquals(ReaderPalette.EDITORIAL, resolvedPalette)

            // Switch Flyme while keeping Light orthogonal
            composeRule.onNodeWithText("Flyme").performClick()
            composeRule.waitUntil(5_000) { store.settings.value.readerPalette == ReaderPalette.FLYME }
            composeRule.waitForIdle()
            assertFalse(resolvedDark)
            assertEquals(ReaderPalette.FLYME, resolvedPalette)

            // Step 1 -> Step 2 -> Previous (Step 1) -> Step 2 -> Step 3 -> Finish
            composeRule.onNodeWithTag("onboarding_next_button").performClick()
            composeRule.onNodeWithText("2 / 3").assertIsDisplayed()
            composeRule.onNodeWithText("账号与服务").assertIsDisplayed()

            composeRule.onNodeWithTag("onboarding_prev_button").performClick()
            composeRule.onNodeWithText("1 / 3").assertIsDisplayed()

            composeRule.onNodeWithTag("onboarding_next_button").performClick()
            composeRule.onNodeWithText("2 / 3").assertIsDisplayed()
            composeRule.onNodeWithTag("onboarding_next_button").performClick()
            composeRule.onNodeWithText("3 / 3").assertIsDisplayed()
            composeRule.onNodeWithText("伴读方式").assertIsDisplayed()

            composeRule.onNodeWithTag("onboarding_finish_button").performClick()
            composeRule.waitUntil(10_000) {
                store.settingsLoaded.value &&
                    store.settings.value.onboarded &&
                    composeRule.onAllNodesWithTag("home_screen").fetchSemanticsNodes().isNotEmpty()
            }
            composeRule.onNodeWithTag("home_screen").assertIsDisplayed()

            assertTrue(prefs.read().onboarded)
            assertEquals("light", prefs.read().readerTheme)
            assertEquals("flyme", prefs.read().readerPalette)
            runBlocking {
                val persisted = store.refreshSettings().getOrThrow()
                assertTrue(persisted.onboarded)
                assertEquals(ReaderThemeMode.LIGHT, persisted.readerTheme)
                assertEquals(ReaderPalette.FLYME, persisted.readerPalette)
            }
        }
    }

    @Test
    fun onboardingSkipCompletesAndNavigatesToHome() {
        withIsolatedStore { store, prefs ->
            composeRule.setContent {
                val settings by store.settings.collectAsState()
                BiliScriptTheme(
                    mode = settings.readerTheme,
                    palette = settings.readerPalette
                ) {
                    AppNavHost(
                        store = store,
                        initialOnboarded = false,
                        launchRequest = null,
                        onLaunchRequestConsumed = {}
                    )
                }
            }

            composeRule.onNodeWithTag("onboarding_skip_button")
                .assertIsDisplayed()
                .assertHeightIsAtLeast(44.dp)
                .performClick()

            composeRule.waitUntil(10_000) {
                store.settingsLoaded.value &&
                    store.settings.value.onboarded &&
                    composeRule.onAllNodesWithTag("home_screen").fetchSemanticsNodes().isNotEmpty()
            }
            composeRule.onNodeWithTag("home_screen").assertIsDisplayed()
            assertTrue(prefs.read().onboarded)
        }
    }

    @Test
    fun homeInputHistoryFilterDeleteAndEmptyStatesWork() {
        withIsolatedStore { store, _ ->
            val sampleItems = listOf(
                HistoryItem(
                    input = "https://www.bilibili.com/video/BV1aA1111111",
                    title = "深入理解 Kotlin 协程",
                    author = "技术频道",
                    clipKey = "bilibili|BV1aA1111111|1",
                    excerpt = "结构化并发与调度器原理",
                    hasDraft = true,
                    hasOverview = true,
                    hasChat = false
                ),
                HistoryItem(
                    input = "https://www.bilibili.com/video/BV1bB2222222",
                    title = "摄影构图与光线控制",
                    author = "影像实验室",
                    clipKey = "bilibili|BV1bB2222222|2",
                    excerpt = "自然光与柔光箱对比",
                    hasDraft = false,
                    hasOverview = false,
                    hasChat = true
                )
            )
            var submittedInput: String? = null
            var openedLibraryPage: String? = null
            var openedHistoryClipKey: String? = null
            var refreshCalls = 0
            var latestKeyword = ""

            composeRule.setContent {
                var input by remember { mutableStateOf("") }
                var keyword by remember { mutableStateOf("") }
                var items by remember { mutableStateOf(sampleItems) }
                latestKeyword = keyword
                val filtered = remember(items, keyword) {
                    val q = keyword.trim().lowercase()
                    if (q.isEmpty()) items else items.filter {
                        it.title.lowercase().contains(q) ||
                            it.author.lowercase().contains(q) ||
                            it.excerpt.lowercase().contains(q)
                    }
                }

                BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.EDITORIAL) {
                    HomeScreenContent(
                        videoInput = input,
                        onVideoInputChange = { input = it },
                        openingSource = null,
                        errorMessage = null,
                        onSubmitInput = { submittedInput = input },
                        onPasteClipboard = {},
                        history = filtered,
                        historyKeyword = keyword,
                        onHistoryKeywordChange = { keyword = it },
                        onOpenHistoryItem = { openedHistoryClipKey = it.clipKey },
                        onDeleteHistory = { key -> items = items.filterNot { it.clipKey == key } },
                        onRefreshHistory = { refreshCalls++ },
                        onOpenSettings = {},
                        personalLibrarySlot = {
                            PersonalLibraryContent(
                                accountState = AuthAccountState.Anonymous,
                                selectedTab = PersonalLibraryTab.WATCH_LATER,
                                folders = emptyList(),
                                selectedFolderId = null,
                                keyword = "",
                                pageState = PersonalLibraryPage(items = emptyList(), hasMore = false, page = 1),
                                loading = false,
                                loadingMore = false,
                                errorMessage = null,
                                onSelectTab = {},
                                onSelectFolder = {},
                                onKeywordChange = {},
                                onRefresh = {},
                                onLoadMore = {},
                                onOpenVideo = {},
                                onOpenOfficialLibrary = { openedLibraryPage = it },
                                onOpenAuthLogin = {}
                            )
                        }
                    )
                }
            }

            // History drawer starts closed and history items are not shown inline on home
            composeRule.onNodeWithTag("home_history_drawer_button")
                .assertIsDisplayed()
                .assertHeightIsAtLeast(44.dp)
            composeRule.onNodeWithTag("home_history_drawer").assertIsNotDisplayed()

            // Open button disabled until input is non-blank
            composeRule.onNodeWithTag("home_open_button").assertIsNotEnabled()
            composeRule.onNodeWithTag("home_video_input").performTextInput("BV1mAam6tEL8")
            composeRule.onNodeWithTag("home_open_button").assertIsEnabled().performClick()
            assertEquals("BV1mAam6tEL8", submittedInput)

            // Official library entry buttons
            composeRule.onNodeWithTag("home_library_watchlater").assertIsDisplayed().performClick()
            assertEquals("watchlater", openedLibraryPage)
            composeRule.onNodeWithTag("home_library_space").assertIsDisplayed().performClick()
            assertEquals("space", openedLibraryPage)

            // Open top-left history drawer
            composeRule.onNodeWithTag("home_history_drawer_button").performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("home_history_drawer").assertIsDisplayed()
            assertEquals(1, refreshCalls)

            // Filter history to one item
            composeRule.onNodeWithTag("home_history_filter").performTextInput("Kotlin")
            composeRule.onNodeWithTag("home_history_item_bilibili|BV1aA1111111|1").assertIsDisplayed()
            composeRule.onNodeWithTag("home_history_item_bilibili|BV1bB2222222|2").assertDoesNotExist()

            // Selecting an item opens it, closes the drawer, and clears the filter keyword
            composeRule.onNodeWithTag("home_history_item_bilibili|BV1aA1111111|1").performClick()
            composeRule.waitForIdle()
            assertEquals("bilibili|BV1aA1111111|1", openedHistoryClipKey)
            composeRule.onNodeWithTag("home_history_drawer").assertIsNotDisplayed()
            assertEquals("", latestKeyword)

            // Re-open drawer -> filter was reset so both items are shown
            composeRule.onNodeWithTag("home_history_drawer_button").performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("home_history_drawer").assertIsDisplayed()
            assertEquals(2, refreshCalls)
            composeRule.onNodeWithTag("home_history_item_bilibili|BV1aA1111111|1").assertIsDisplayed()
            composeRule.onNodeWithTag("home_history_item_bilibili|BV1bB2222222|2").assertIsDisplayed()

            // Filter to no matches -> distinct filtered empty state
            composeRule.onNodeWithTag("home_history_filter").performTextInput("不存在的关键词")
            composeRule.onNodeWithTag("home_history_empty_filtered").assertIsDisplayed()
            composeRule.onNodeWithText("无匹配历史记录").assertIsDisplayed()

            // Clear filter via 44dp+ clear button
            composeRule.onNodeWithContentDescription("清空筛选")
                .assertHeightIsAtLeast(44.dp)
                .performClick()
            composeRule.onNodeWithTag("home_history_item_bilibili|BV1aA1111111|1").assertIsDisplayed()
            composeRule.onNodeWithTag("home_history_item_bilibili|BV1bB2222222|2").assertIsDisplayed()

            // System back closes drawer and clears active filter
            composeRule.onNodeWithTag("home_history_filter").performTextInput("影像")
            Espresso.closeSoftKeyboard()
            Espresso.pressBack()
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("home_history_drawer").assertIsNotDisplayed()
            assertEquals("", latestKeyword)

            // Swiping left on open drawer closes it without deleting items
            composeRule.onNodeWithTag("home_history_drawer_button").performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("home_history_drawer").assertIsDisplayed()
            composeRule.onNodeWithTag("home_history_drawer").performTouchInput { swipeLeft() }
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("home_history_drawer").assertIsNotDisplayed()

            // Re-open and delete both items explicitly -> distinct empty history state
            composeRule.onNodeWithTag("home_history_drawer_button").performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("home_history_item_bilibili|BV1aA1111111|1").assertIsDisplayed()
            composeRule.onNodeWithTag("home_history_delete_bilibili|BV1aA1111111|1")
                .assertHeightIsAtLeast(44.dp)
                .performClick()
            composeRule.onNodeWithTag("home_history_item_bilibili|BV1aA1111111|1").assertDoesNotExist()

            composeRule.onNodeWithTag("home_history_delete_bilibili|BV1bB2222222|2").performClick()
            composeRule.onNodeWithTag("home_history_empty").assertIsDisplayed()
            composeRule.onNodeWithText("暂无阅读历史").assertIsDisplayed()
        }
    }

    @Test
    fun homeSwitchesToTwoColumnLayoutAtWideWidth() {
        val sampleItem = HistoryItem(
            input = "https://www.bilibili.com/video/BV1aA1111111",
            title = "宽屏抽屉验证视频",
            author = "频道",
            clipKey = "bilibili|BV1aA1111111|1",
            excerpt = "",
            hasDraft = false,
            hasOverview = false,
            hasChat = true
        )
        composeRule.setContent {
            DeviceConfigurationOverride(
                DeviceConfigurationOverride.ForcedSize(DpSize(720.dp, 900.dp))
            ) {
                BiliScriptTheme(mode = ReaderThemeMode.DARK, palette = ReaderPalette.FLYME) {
                    HomeScreenContent(
                        videoInput = "",
                        onVideoInputChange = {},
                        openingSource = null,
                        errorMessage = null,
                        onSubmitInput = {},
                        onPasteClipboard = {},
                        history = listOf(sampleItem),
                        historyKeyword = "",
                        onHistoryKeywordChange = {},
                        onOpenHistoryItem = {},
                        onDeleteHistory = {},
                        onOpenSettings = {},
                        personalLibrarySlot = {
                            PersonalLibraryContent(
                                accountState = AuthAccountState.Anonymous,
                                selectedTab = PersonalLibraryTab.WATCH_LATER,
                                folders = emptyList(),
                                selectedFolderId = null,
                                keyword = "",
                                pageState = PersonalLibraryPage(items = emptyList(), hasMore = false, page = 1),
                                loading = false,
                                loadingMore = false,
                                errorMessage = null,
                                onSelectTab = {},
                                onSelectFolder = {},
                                onKeywordChange = {},
                                onRefresh = {},
                                onLoadMore = {},
                                onOpenVideo = {},
                                onOpenOfficialLibrary = {},
                                onOpenAuthLogin = {}
                            )
                        }
                    )
                }
            }
        }

        composeRule.onNodeWithTag("home_wide_layout").assertIsDisplayed()
        composeRule.onNodeWithTag("home_compact_layout").assertDoesNotExist()
        composeRule.onNodeWithTag("home_video_input").assertIsDisplayed()
        composeRule.onNodeWithTag("personal_library_anonymous").assertIsDisplayed()
        composeRule.onNodeWithTag("home_history_drawer").assertIsNotDisplayed()

        composeRule.onNodeWithTag("home_history_drawer_button").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("home_history_drawer").assertIsDisplayed()
        composeRule.onNodeWithTag("home_history_item_bilibili|BV1aA1111111|1").assertIsDisplayed()
    }

    @Test
    fun libraryIntentPropagatesThemeExtrasAndPreservesIsolationRules() {
        val watchlater = libraryIntent(
            context = context,
            page = "watchlater",
            themeMode = ReaderThemeMode.DARK,
            palette = ReaderPalette.EDITORIAL
        )
        assertEquals(libraryEntry("watchlater"), watchlater.data)
        assertEquals("dark", watchlater.getStringExtra(EXTRA_THEME_MODE))
        assertEquals("editorial", watchlater.getStringExtra(EXTRA_PALETTE))

        val (resolvedMode, resolvedPalette) = resolveLibraryTheme(watchlater)
        assertEquals(ReaderThemeMode.DARK, resolvedMode)
        assertEquals(ReaderPalette.EDITORIAL, resolvedPalette)

        // Default to system / flyme when extras are absent (never read main-process prefs across processes)
        val directIntent = Intent(context, BiliLibraryActivity::class.java)
            .setData(libraryEntry("space"))
        val (fallbackMode, fallbackPalette) = resolveLibraryTheme(directIntent)
        assertEquals(ReaderThemeMode.SYSTEM, fallbackMode)
        assertEquals(ReaderPalette.FLYME, fallbackPalette)

        // URL isolation & selection sanity
        assertTrue(libraryPage(libraryEntry("watchlater")!!))
        assertTrue(libraryPage(libraryEntry("space")!!))
        assertNull(libraryEntry("evil"))
        assertEquals(
            "BV1mAam6tEL8",
            librarySelection(Uri.parse("https://www.bilibili.com/video/BV1mAam6tEL8/"), true)
        )
        assertNull(
            librarySelection(Uri.parse("https://www.bilibili.com/video/BV1mAam6tEL8/"), false)
        )
    }

    @Test
    fun appNavHostNavigatesBetweenHomeSettingsAndAuthSlots() {
        withIsolatedStore { store, _ ->
            composeRule.setContent {
                val settings by store.settings.collectAsState()
                DeviceConfigurationOverride(
                    DeviceConfigurationOverride.ForcedSize(DpSize(412.dp, 915.dp))
                ) {
                    BiliScriptTheme(
                        mode = settings.readerTheme,
                        palette = settings.readerPalette
                    ) {
                        AppNavHost(
                            store = store,
                            initialOnboarded = true,
                            launchRequest = null,
                            onLaunchRequestConsumed = {}
                        )
                    }
                }
            }

            composeRule.onNodeWithTag("home_screen").assertIsDisplayed()
            composeRule.onNodeWithTag("home_settings_button").performClick()
            composeRule.onNodeWithTag("settings_screen").assertIsDisplayed()
            composeRule.onNodeWithTag("settings_root_view").assertIsDisplayed()

            // Navigate to Storage & Account subpage, then to auth login screen
            composeRule.onNodeWithTag("settings_entry_storage").performScrollTo().performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("settings_panel_storage").assertIsDisplayed()
            composeRule.onNodeWithTag("account_login_button").performScrollTo().performClick()
            composeRule.onNodeWithTag("auth_login_screen").assertIsDisplayed()

            // Navigate back: auth login -> storage subpage -> settings root -> home
            composeRule.onNodeWithContentDescription("返回").performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("settings_panel_storage").assertIsDisplayed()
            composeRule.onNodeWithTag("settings_back_button").performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("settings_root_view").assertIsDisplayed()
            composeRule.onNodeWithTag("settings_back_button").performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("home_screen").assertIsDisplayed()
        }
    }
}
