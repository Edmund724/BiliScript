package com.biliscript.android

import android.content.Intent
import android.net.Uri
import androidx.activity.ComponentActivity
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.DeviceConfigurationOverride
import androidx.compose.ui.test.ForcedSize
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.isEnabled
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.test.espresso.Espresso
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.biliscript.android.auth.BiliAuthManager
import com.biliscript.android.auth.BiliCredentialStore
import com.biliscript.mobile.me.AuthAccountState
import com.biliscript.android.model.HistoryItem
import com.biliscript.android.model.MobileSettings
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderThemeMode
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.home.CompanionTabContent
import com.biliscript.android.ui.navigation.AppNavHost
import com.biliscript.android.ui.theme.BiliScriptTheme
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.security.KeyStore
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean

@RunWith(AndroidJUnit4::class)
class OnboardingHomeAndLibraryTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val context = InstrumentationRegistry.getInstrumentation().targetContext

    private fun withIsolatedStore(
        http: NativeHttp = NativeHttp(),
        createAuthManager: (BiliCredentialStore) -> BiliAuthManager = { BiliAuthManager(context, it) },
        block: (ReaderStore, UiBootstrapPrefs) -> Unit
    ) {
        val database = "ui-test-${UUID.randomUUID()}.db"
        val prefs = UiBootstrapPrefs(context)
        context.applicationContext
            .getSharedPreferences(UiBootstrapPrefs.PREFS_NAME, android.content.Context.MODE_PRIVATE)
            .edit()
            .clear()
            .commit()
        val host = ReaderHost(context, NativeStorage(context, database), http)
        val store = ReaderStore(context, host, prefs, createAuthManager(BiliCredentialStore(host.storage)))
        try {
            block(store, prefs)
            composeRule.waitForIdle()
        } finally {
            store.close()
            runBlocking { host.close() }
            context.deleteDatabase(database)
            KeyStore.getInstance("AndroidKeyStore").apply {
                load(null)
                if (containsAlias(database)) deleteEntry(database)
            }
        }
    }

    private fun loginClient(confirmed: AtomicBoolean): OkHttpClient =
        OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val data = when (request.url.encodedPath) {
                "/x/passport-login/web/qrcode/generate" ->
                    """{"url":"https://account.bilibili.com/h5/account-h5/auth/scan-web?qrcode_key=test","qrcode_key":"test"}"""
                "/x/passport-login/web/qrcode/poll" -> if (confirmed.get()) {
                    """{"code":0,"url":"https://passport.biligame.com/x/passport-login/web/crossDomain?DedeUserID=7788&SESSDATA=test&bili_jct=test"}"""
                } else """{"code":86101}"""
                "/x/frontend/finger/spi" -> """{"b_3":"test3","b_4":"test4"}"""
                "/x/web-interface/nav" -> """{"isLogin":true,"mid":7788,"uname":"扫码用户"}"""
                else -> return@addInterceptor request.reply(404)
            }
            request.reply(200, """{"code":0,"data":$data}""".toByteArray())
        }.build()

    @Test
    fun clientConfirmationReturnsToMeTab() {
        val confirmed = AtomicBoolean(false)
        val client = loginClient(confirmed)
        withIsolatedStore(createAuthManager = { credentials ->
            BiliAuthManager(context, credentials, client, confirmIntents = { activity, _ ->
                sequenceOf(Intent(activity, ComponentActivity::class.java))
            })
        }) { store, _ ->
            composeRule.setContent {
                BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                    AppNavHost(store, initialOnboarded = true, launchRequest = null, onLaunchRequestConsumed = {})
                }
            }
            composeRule.onNodeWithTag("main_tab_me").performClick()
            composeRule.onNodeWithTag("me_account_login_row").performClick()
            composeRule.waitUntil(5_000) {
                composeRule.onAllNodesWithTag("auth_one_tap_bili_button").fetchSemanticsNodes().isNotEmpty()
            }
            val instrumentation = InstrumentationRegistry.getInstrumentation()
            val monitor = instrumentation.addMonitor(ComponentActivity::class.java.name, null, false)
            try {
                composeRule.onNodeWithTag("auth_one_tap_bili_button").performScrollTo().performClick()
                val confirmation = requireNotNull(monitor.waitForActivityWithTimeout(5_000))
                try {
                    confirmed.set(true)
                    composeRule.waitUntil(10_000) { store.accountState.value is AuthAccountState.Authenticated }
                    composeRule.waitUntil(5_000) { confirmation.isDestroyed }
                    composeRule.onNodeWithTag("me_tab_screen").assertIsDisplayed()
                    composeRule.onNodeWithText("扫码用户").assertIsDisplayed()
                } finally {
                    instrumentation.runOnMainSync { confirmation.finish() }
                }
            } finally {
                instrumentation.removeMonitor(monitor)
            }
        }
    }

    private fun showOnboarding(store: ReaderStore) {
        runBlocking { store.refreshSettings().getOrThrow() }
        composeRule.setContent {
            val settings by store.settings.collectAsState()
            BiliScriptTheme(mode = settings.readerTheme, palette = settings.readerPalette) {
                AppNavHost(store, initialOnboarded = false, launchRequest = null, onLaunchRequestConsumed = {})
            }
        }
    }

    @Test
    fun loginReturnsToOnboardingWithoutCompletingIt() {
        val confirmed = AtomicBoolean(false)
        withIsolatedStore(createAuthManager = { BiliAuthManager(context, it, loginClient(confirmed)) }) { store, prefs ->
            showOnboarding(store)
            composeRule.onNodeWithText("登录 B 站").performClick()
            composeRule.onNodeWithTag("auth_back_button").performClick()
            composeRule.onNodeWithText("直接开始").assertIsDisplayed()
            composeRule.onNodeWithText("登录 B 站").performClick()
            confirmed.set(true)
            composeRule.waitUntil(10_000) {
                composeRule.onAllNodesWithText("已登录").fetchSemanticsNodes().isNotEmpty()
            }
            composeRule.onNodeWithText("扫码用户").assertDoesNotExist()
            composeRule.onNodeWithText("直接开始").assertIsDisplayed()
            assertFalse(prefs.read().onboarded)
        }
    }

    @Test
    fun onboardingCompletesExistingProviderAndKeepsAutomaticSummariesByDefault() {
        withIsolatedStore { store, prefs ->
            showOnboarding(store)
            composeRule.onNodeWithText("配置 AI · API Key").performClick()
            composeRule.waitUntil(5_000) {
                composeRule.onAllNodesWithTag("provider_save_button").fetchSemanticsNodes().isNotEmpty()
            }
            composeRule.onNodeWithTag("provider_save_button").performClick()
            composeRule.waitUntil(5_000) {
                composeRule.onAllNodesWithText("待完善").fetchSemanticsNodes().isNotEmpty()
            }
            composeRule.onNodeWithText("直接开始").assertIsDisplayed()
            composeRule.onNodeWithText("配置 AI · API Key").performClick()
            composeRule.waitUntil(5_000) {
                composeRule.onAllNodesWithTag("provider_field_api_key").fetchSemanticsNodes().isNotEmpty()
            }
            composeRule.onNodeWithTag("provider_field_api_key").performScrollTo().performTextInput(UUID.randomUUID().toString())
            composeRule.onNodeWithTag("provider_save_button").performClick()
            composeRule.waitUntil(5_000) {
                composeRule.onAllNodesWithText("已配置").fetchSemanticsNodes().isNotEmpty()
            }
            assertEquals("deepseek", store.aiProviders.value.single().presetId)
            assertFalse(prefs.read().onboarded)
            assertEquals(VideoOpenMode.SHARE, prefs.readVideoOpening()?.mode)
            composeRule.onNodeWithText("在应用内开始").performClick()
            composeRule.waitUntil(5_000) {
                composeRule.onAllNodesWithTag("unified_chat_screen").fetchSemanticsNodes().isNotEmpty()
            }
            val saved = runBlocking { store.refreshSettings().getOrThrow() }
            assertTrue(saved.onboarded)
            assertTrue(saved.autoGenerateOverview)
            assertEquals(VideoOpenMode.READER, prefs.readVideoOpening()?.mode)
        }
    }

    @Test
    fun onboardingKeepsAutomaticSummariesDisabledWhenAlreadyOff() {
        withIsolatedStore { store, prefs ->
            runBlocking {
                store.host.configureAi()
                store.updateSettings(JSONObject().put("autoGenerateOverview", false)).getOrThrow()
            }
            showOnboarding(store)
            composeRule.onNodeWithText("在应用内开始").performClick()
            composeRule.waitUntil(5_000) {
                composeRule.onAllNodesWithTag("unified_chat_screen").fetchSemanticsNodes().isNotEmpty()
            }
            val saved = runBlocking { store.refreshSettings().getOrThrow() }
            assertTrue(saved.onboarded)
            assertFalse(saved.autoGenerateOverview)
            assertEquals(VideoOpenMode.READER, prefs.readVideoOpening()?.mode)
        }
    }

    @Test
    fun onboardingOpensHomeAndReadsAnonymousSubtitlesWithoutSetup() {
        withIsolatedStore(http = NativeHttp(PublicVideoServer().client)) { store, prefs ->
            showOnboarding(store)
            composeRule.onNodeWithText("直接开始")
                .assertIsDisplayed()
                .assertHeightIsAtLeast(44.dp)
                .performClick()

            composeRule.waitUntil(10_000) {
                store.settingsLoaded.value &&
                    store.settings.value.onboarded &&
                    composeRule.onAllNodesWithTag("unified_chat_screen").fetchSemanticsNodes().isNotEmpty()
            }
            composeRule.onNodeWithTag("unified_chat_screen").assertIsDisplayed()
            assertTrue(prefs.read().onboarded)
            runBlocking {
                assertTrue(store.refreshSettings().getOrThrow().onboarded)
                assertTrue(store.settings.value.autoGenerateOverview)
                assertEquals(VideoOpenMode.SHARE, store.videoOpening.value?.mode)
                val video = store.readForShare("av46").getOrThrow()
                assertEquals("匿名字幕", video.subtitleBody.single().content)
            }
        }
    }

    private fun assertVideoChatSelected() {
        composeRule.waitUntil(10_000) {
            composeRule.onAllNodes(hasTestTag("chat-tab") and isEnabled()).fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithTag("chat-tab").assertIsSelected()
    }

    @Test
    fun libraryVideoPreviewOpensInChat() {
        val server = PublicVideoServer()
        withIsolatedStore(http = NativeHttp(server.client)) { store, _ ->
            runBlocking { store.openVideo("BV1mAam6tEL8").getOrThrow() }
            composeRule.setContent {
                BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                    AppNavHost(store, initialOnboarded = true, launchRequest = null, onLaunchRequestConsumed = {})
                }
            }
            composeRule.onNodeWithTag("main_tab_companion").performClick()
            composeRule.onNodeWithTag("open_library").performClick()
            composeRule.waitUntil(5_000) {
                composeRule.onAllNodesWithText("公开演示", substring = true).fetchSemanticsNodes().isNotEmpty()
            }
            composeRule.onNodeWithText("公开演示", substring = true).performClick()
            composeRule.waitUntil(5_000) {
                composeRule.onAllNodesWithText("打开伴读").fetchSemanticsNodes().isNotEmpty()
            }
            composeRule.onNodeWithText("打开伴读").performClick()
            assertVideoChatSelected()
        }
    }

    @Test
    fun anonymousVideoWithoutPublicCaptionsOffersLoginAndAsrSettings() {
        val server = PublicVideoServer().apply {
            anonymousResponse = """{"code":0,"data":{"subtitle":{"subtitles":[]}}}"""
        }
        withIsolatedStore(http = NativeHttp(server.client)) { store, _ ->
            composeRule.setContent {
                BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                    AppNavHost(store, initialOnboarded = true, launchRequest = null, onLaunchRequestConsumed = {})
                }
            }
            composeRule.onNodeWithTag("reader_chat_input").performTextInput("https://www.bilibili.com/video/BV1mAam6tEL8?p=2")
            composeRule.onNodeWithTag("chat_open_reading").performClick()
            assertVideoChatSelected()
            composeRule.onNodeWithTag("reader-tab").performClick().assertIsSelected()
            composeRule.waitUntil(10_000) {
                composeRule.onAllNodesWithTag("reader_subtitle_login_button").fetchSemanticsNodes().isNotEmpty()
            }
            composeRule.onNodeWithTag("reader_subtitle_login_button").assertIsDisplayed()
            composeRule.onNodeWithTag("subtitle_asr_start_button").assertDoesNotExist()
            composeRule.onNodeWithText("ASR Key", substring = true).assertIsDisplayed()
            composeRule.onNodeWithText("设置语音转写").performClick()
            composeRule.onNodeWithTag("settings_panel_subtitle_recognition").assertIsDisplayed()
            assertEquals(0, server.unexpectedReads.get())
        }
    }

    @Test
    fun companionTabInputHistoryFilterDeleteAndEmptyStatesWork() {
        withIsolatedStore { _, _ ->
            val sampleItems = listOf(
                HistoryItem(
                    input = "https://www.bilibili.com/video/BV1aA1111111",
                    title = "深入理解 Kotlin 协程",
                    author = "技术频道",
                    clipKey = "bilibili|BV1aA1111111|1",
                    excerpt = "结构化并发与调度器原理",
                    hasOverview = true,
                    hasChat = false
                ),
                HistoryItem(
                    input = "https://www.bilibili.com/video/BV1bB2222222",
                    title = "摄影构图与光线控制",
                    author = "影像实验室",
                    clipKey = "bilibili|BV1bB2222222|2",
                    excerpt = "自然光与柔光箱对比",
                    hasOverview = false,
                    hasChat = true
                )
            )
            var submittedInput: String? = null
            var openedHistoryClipKey: String? = null

            composeRule.setContent {
                var input by remember { mutableStateOf("") }
                var keyword by remember { mutableStateOf("") }
                var items by remember { mutableStateOf(sampleItems) }
                var isBookshelfView by remember { mutableStateOf(true) }
                var errorMessage by remember { mutableStateOf<String?>(null) }
                val filtered = remember(items, keyword) {
                    val q = keyword.trim().lowercase()
                    if (q.isEmpty()) items else items.filter {
                        it.title.lowercase().contains(q) ||
                            it.author.lowercase().contains(q) ||
                            it.excerpt.lowercase().contains(q)
                    }
                }

                BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.EDITORIAL) {
                    CompanionTabContent(
                        videoInput = input,
                        onVideoInputChange = {
                            input = it
                            errorMessage = null
                        },
                        openingSource = null,
                        errorMessage = errorMessage,
                        onSubmitInput = {
                            if (input.trim().isEmpty()) {
                                errorMessage = "请输入 B 站视频链接、短链或 BV/av 号。"
                            } else {
                                submittedInput = input
                            }
                        },
                        onPasteClipboard = {
                            input = "https://b23.tv/BV1mAam6tEL8"
                            errorMessage = null
                        },
                        history = filtered,
                        historyKeyword = keyword,
                        onHistoryKeywordChange = { keyword = it },
                        onOpenHistoryItem = { openedHistoryClipKey = it.clipKey },
                        onDeleteHistory = { key -> items = items.filterNot { it.clipKey == key } },
                        isBookshelfView = isBookshelfView,
                        onToggleBookshelfView = { isBookshelfView = it }
                    )
                }
            }

            composeRule.onNodeWithTag("home_screen").assertIsDisplayed()
            composeRule.onNodeWithTag("companion_tab_screen").assertIsDisplayed()
            composeRule.onNodeWithTag("home_brand_title").assertIsDisplayed()
            composeRule.onNodeWithText("BiliScript").assertIsDisplayed()
            composeRule.onNodeWithText("粘贴").assertIsDisplayed()
            composeRule.onNodeWithTag("home_open_button").assertDoesNotExist()

            // Inline right-side "粘贴" fills input without auto-opening and swaps trailing slot to submit arrow
            composeRule.onNodeWithTag("home_paste_button").performClick()
            composeRule.waitForIdle()
            assertNull(submittedInput)
            composeRule.onNodeWithTag("home_open_button").assertIsDisplayed().assertIsEnabled()
            composeRule.onNodeWithContentDescription("清空输入").performClick()
            composeRule.onNodeWithTag("home_paste_button").assertIsDisplayed()

            composeRule.onNodeWithTag("home_video_input").performTextInput("BV1mAam6tEL8")
            composeRule.onNodeWithTag("home_open_button").assertIsEnabled().performClick()
            assertEquals("BV1mAam6tEL8", submittedInput)

            // Bookshelf 2-column grid renders recent items and toggles to grouped list view
            composeRule.onNodeWithTag("home_history_item_bilibili|BV1aA1111111|1").assertIsDisplayed()
            composeRule.onNodeWithTag("home_history_item_bilibili|BV1bB2222222|2").assertIsDisplayed()
            composeRule.onNodeWithTag("home_view_mode_toggle").assertHeightIsAtLeast(44.dp).performClick()
            composeRule.onNodeWithTag("home_history_grouped_list").assertIsDisplayed()
            composeRule.onNodeWithTag("home_view_mode_toggle").performClick()
            composeRule.onNodeWithTag("home_history_grouped_list").assertDoesNotExist()

            val search = composeRule.onNodeWithTag("home_history_search_input")
            val firstItem = composeRule.onNodeWithTag("home_history_item_bilibili|BV1aA1111111|1")
            val firstTop = firstItem.getUnclippedBoundsInRoot().top
            val viewToggle = composeRule.onNodeWithTag("home_view_mode_toggle")
            val toggleBounds = viewToggle.getUnclippedBoundsInRoot()
            search.assertDoesNotExist()
            composeRule.onNodeWithTag("home_history_search_toggle").assertHeightIsAtLeast(44.dp).performClick()
            assertEquals(firstTop, firstItem.getUnclippedBoundsInRoot().top)
            composeRule.onNodeWithText("最近伴读").assertDoesNotExist()
            search.assertIsFocused().performTextInput("Kotlin")
            assertEquals(toggleBounds, viewToggle.getUnclippedBoundsInRoot())
            assertEquals(firstTop, firstItem.getUnclippedBoundsInRoot().top)
            firstItem.assertIsDisplayed()
            composeRule.onNodeWithTag("home_history_item_bilibili|BV1bB2222222|2").assertDoesNotExist()

            // Selecting an item opens it
            composeRule.onNodeWithTag("home_history_item_bilibili|BV1aA1111111|1").performClick()
            composeRule.waitForIdle()
            assertEquals("bilibili|BV1aA1111111|1", openedHistoryClipKey)

            // Clear filter via 44dp+ clear button
            composeRule.onNodeWithContentDescription("清空筛选")
                .assertHeightIsAtLeast(44.dp)
                .performClick()
            composeRule.onNodeWithTag("home_history_item_bilibili|BV1bB2222222|2").assertIsDisplayed()

            // Filter to no matches -> distinct filtered empty state
            composeRule.onNodeWithTag("home_history_search_input").performTextInput("不存在的关键词")
            composeRule.onNodeWithTag("home_history_empty_filtered").assertIsDisplayed()
            composeRule.onNodeWithText("无匹配伴读记录").assertIsDisplayed()

            composeRule.onNodeWithContentDescription("退出搜索").assertHeightIsAtLeast(44.dp).performClick()
            search.assertDoesNotExist()
            composeRule.onNodeWithText("最近伴读").assertIsDisplayed()
            assertEquals(firstTop, firstItem.getUnclippedBoundsInRoot().top)

            // Long-press delete both items -> quiet unboxed empty state without search bar
            composeRule.onNodeWithTag("home_history_item_bilibili|BV1aA1111111|1")
                .performTouchInput { longClick() }
            composeRule.onNodeWithTag("home_history_delete_confirm").performClick()
            composeRule.onNodeWithTag("home_history_item_bilibili|BV1aA1111111|1").assertDoesNotExist()

            composeRule.onNodeWithTag("home_history_item_bilibili|BV1bB2222222|2")
                .performTouchInput { longClick() }
            composeRule.onNodeWithTag("home_history_delete_confirm").performClick()
            composeRule.onNodeWithTag("home_history_empty").assertIsDisplayed()
            composeRule.onNodeWithText("也可以在 B 站分享视频时选择 BiliScript").assertIsDisplayed()
            composeRule.onNodeWithTag("home_history_search_input").assertDoesNotExist()
        }
    }

    @Test
    fun bookshelfAuthorRendersFullyWithoutStatusRow() {
        val item = HistoryItem(
            input = "BV1aA1111111",
            title = "手机拆解",
            author = "瓜哥说手机",
            clipKey = "bilibili|BV1aA1111111|1",
            excerpt = "",
            hasOverview = false,
            hasChat = true
        )
        var hasChat by mutableStateOf(true)
        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.FLYME, fontSizeScale = 130) {
                CompanionTabContent(
                    videoInput = "",
                    onVideoInputChange = {},
                    openingSource = null,
                    errorMessage = null,
                    onSubmitInput = {},
                    onPasteClipboard = {},
                    history = listOf(item.copy(hasChat = hasChat)),
                    historyKeyword = "",
                    onHistoryKeywordChange = {},
                    onOpenHistoryItem = {},
                    onDeleteHistory = {}
                )
            }
        }
        val author = composeRule.onNodeWithText(item.author, useUnmergedTree = true)
        val layouts = mutableListOf<TextLayoutResult>()
        author.performScrollTo().performSemanticsAction(SemanticsActions.GetTextLayoutResult) { assertTrue(it(layouts)) }
        val layout = layouts.single()
        assertEquals(16.9.sp, layout.layoutInput.style.fontSize)
        assertTrue(!layout.isLineEllipsized(0))
        val withStatus = author.captureToImage().asAndroidBitmap()
        composeRule.runOnIdle { hasChat = false }
        val withoutStatus = author.captureToImage().asAndroidBitmap()
        assertTrue("移除状态行后，作者文字应保持完整", withStatus.sameAs(withoutStatus))
    }

    @Test
    fun bookshelfReflowsAcrossWindowSizesAndKeepsVideoTargets() {
        val first = HistoryItem(clipKey = "a", title = "第一条", input = "BV1aA1111111")
        val second = HistoryItem(clipKey = "b", title = "第二条", input = "BV1bB2222222")
        val third = HistoryItem(clipKey = "c", title = "第三条", input = "BV1cC3333333")
        var width by mutableStateOf(412.dp)
        var opened: HistoryItem? = null
        composeRule.setContent {
            DeviceConfigurationOverride(DeviceConfigurationOverride.ForcedSize(DpSize(width, 900.dp))) {
                BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                    CompanionTabContent(
                        videoInput = "",
                        onVideoInputChange = {},
                        openingSource = null,
                        errorMessage = null,
                        onSubmitInput = {},
                        onPasteClipboard = {},
                        history = listOf(first, second, third),
                        historyKeyword = "",
                        onHistoryKeywordChange = {},
                        onOpenHistoryItem = { opened = it },
                        onDeleteHistory = {}
                    )
                }
            }
        }
        val start = composeRule.onNodeWithTag("home_history_item_a")
        val end = composeRule.onNodeWithTag("home_history_item_c")
        assertTrue(start.getUnclippedBoundsInRoot().top < end.getUnclippedBoundsInRoot().top)
        composeRule.runOnIdle { width = 1200.dp }
        assertEquals(start.getUnclippedBoundsInRoot().top, end.getUnclippedBoundsInRoot().top)
        end.performClick()
        assertEquals(third, opened)
        composeRule.runOnIdle { width = 412.dp }
        assertTrue(start.getUnclippedBoundsInRoot().top < end.getUnclippedBoundsInRoot().top)
    }

    @Test
    fun homeSwitchesToTwoColumnLayoutAtWideWidth() {
        val sampleItem = HistoryItem(
            input = "https://www.bilibili.com/video/BV1aA1111111",
            title = "宽屏伴读验证视频",
            author = "频道",
            clipKey = "bilibili|BV1aA1111111|1",
            excerpt = "",
            hasOverview = false,
            hasChat = true
        )
        composeRule.setContent {
            DeviceConfigurationOverride(
                DeviceConfigurationOverride.ForcedSize(DpSize(720.dp, 900.dp))
            ) {
                BiliScriptTheme(mode = ReaderThemeMode.DARK, palette = ReaderPalette.FLYME) {
                    CompanionTabContent(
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
                        onDeleteHistory = {}
                    )
                }
            }
        }

        composeRule.onNodeWithTag("home_wide_layout").assertIsDisplayed()
        composeRule.onNodeWithTag("home_compact_layout").assertDoesNotExist()
        composeRule.onNodeWithTag("home_video_input").assertIsDisplayed()
        val firstItem = composeRule.onNodeWithTag("home_history_item_bilibili|BV1aA1111111|1")
        val firstTop = firstItem.assertIsDisplayed().getUnclippedBoundsInRoot().top
        val search = composeRule.onNodeWithTag("home_history_search_input")
        composeRule.mainClock.autoAdvance = false
        composeRule.onNodeWithTag("home_history_search_toggle").performClick()
        composeRule.mainClock.advanceTimeBy(96L)
        val entering = search.fetchSemanticsNode().boundsInRoot
        assertEquals(firstTop, firstItem.getUnclippedBoundsInRoot().top)
        composeRule.mainClock.autoAdvance = true
        val expanded = search.assertIsFocused().fetchSemanticsNode().boundsInRoot
        assertTrue(entering.width > 0 && entering.width < expanded.width)
        assertEquals(expanded.right, entering.right, 1f)
        Espresso.closeSoftKeyboard()
        Espresso.pressBack()
        search.assertDoesNotExist()
        composeRule.onNodeWithText("最近伴读").assertIsDisplayed()
    }

    @Test
    fun libraryIntentPropagatesThemeExtrasAndPreservesIsolationRules() {
        val watchlater = libraryIntent(
            context = context,
            page = "watchlater",
            settings = MobileSettings(
                readerTheme = ReaderThemeMode.DARK,
                readerPalette = ReaderPalette.EDITORIAL,
                readerFontSizeScale = 130
            )
        )
        assertEquals(libraryEntry("watchlater"), watchlater.data)
        assertEquals("dark", watchlater.getStringExtra(EXTRA_THEME_MODE))
        assertEquals("editorial", watchlater.getStringExtra(EXTRA_PALETTE))

        val (resolvedMode, resolvedPalette, scale) = resolveLibraryTheme(watchlater)
        assertEquals(130, scale)
        assertEquals(ReaderThemeMode.DARK, resolvedMode)
        assertEquals(ReaderPalette.EDITORIAL, resolvedPalette)

        // Default to system / flyme when extras are absent (never read main-process prefs across processes)
        val directIntent = Intent(context, BiliLibraryActivity::class.java)
            .setData(libraryEntry("space"))
        val (fallbackMode, fallbackPalette, fallbackScale) = resolveLibraryTheme(directIntent)
        assertEquals(100, fallbackScale)
        assertEquals(ReaderThemeMode.SYSTEM, fallbackMode)
        assertEquals(ReaderPalette.FLYME, fallbackPalette)

        // URL isolation & selection sanity
        assertTrue(libraryPage(libraryEntry("watchlater")!!))
        assertTrue(libraryPage(libraryEntry("space")!!))
        assertTrue(libraryPage(libraryEntry("history")!!))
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

            composeRule.onNodeWithTag("unified_chat_screen").assertIsDisplayed()
            composeRule.onNodeWithTag("main_bottom_nav").assertIsDisplayed()

            // Switch to Me tab -> Settings -> Storage subpage (must NOT show duplicate AccountStatusCard)
            composeRule.onNodeWithTag("main_tab_me").performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("me_tab_screen").assertIsDisplayed()
            composeRule.onNodeWithTag("me_item_logout").assertDoesNotExist()
            composeRule.onNodeWithTag("me_item_settings").performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("settings_screen").assertIsDisplayed()
            composeRule.onNodeWithTag("main_bottom_nav").assertDoesNotExist()
            composeRule.onNodeWithTag("settings_root_view").assertIsDisplayed()

            composeRule.onNodeWithTag("settings_entry_storage").performScrollTo().performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("settings_panel_storage").assertIsDisplayed()
            composeRule.onNodeWithTag("settings_account_card").assertDoesNotExist()

            // Navigate back: storage subpage -> settings root -> Me tab (bottom nav restored)
            composeRule.onNodeWithTag("settings_back_button").performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("settings_root_view").assertIsDisplayed()
            composeRule.onNodeWithTag("settings_back_button").performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("me_tab_screen").assertIsDisplayed()
            composeRule.onNodeWithTag("main_bottom_nav").assertIsDisplayed()

            // Navigate to BiliAuthLoginScreen from Me account card, then back to Me tab
            composeRule.onNodeWithTag("me_account_login_row").performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("auth_login_screen").assertIsDisplayed()
            composeRule.onNodeWithTag("main_bottom_nav").assertDoesNotExist()

            composeRule.onNodeWithContentDescription("返回").performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("me_tab_screen").assertIsDisplayed()
            composeRule.onNodeWithTag("main_bottom_nav").assertIsDisplayed()
        }
    }
}
