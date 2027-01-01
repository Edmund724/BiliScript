package com.biliscript.android

import com.biliscript.android.export.SubtitleExporter
import android.content.Intent
import android.content.pm.ActivityInfo
import android.os.Bundle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.LocalOnBackPressedDispatcherOwner
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.Text
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.DeviceConfigurationOverride
import androidx.compose.ui.test.ForcedSize
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.assertIsNotFocused
import androidx.compose.ui.test.assertWidthIsAtLeast
import androidx.compose.ui.test.click
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performKeyInput
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.pressKey
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeDown
import androidx.compose.ui.test.swipeUp
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.height
import androidx.compose.ui.unit.width
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.biliscript.android.model.ChatMessageRecord
import com.biliscript.android.model.MobileSettings
import com.biliscript.android.model.OverviewAnalysisModel
import com.biliscript.android.model.OverviewChapter
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderSnapshotModel
import com.biliscript.android.model.ReaderThemeMode
import com.biliscript.android.model.SubtitleCue
import com.biliscript.android.model.VideoClip
import com.biliscript.mobile.reader.VideoPageItem
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.chat.ChatComposerDraft
import com.biliscript.android.ui.chat.ChatPanel
import com.biliscript.android.ui.chat.ChatPanelInput
import com.biliscript.android.ui.navigation.AppNavHost
import com.biliscript.android.ui.navigation.MainLaunchRequest
import com.biliscript.android.ui.navigation.MainLaunchTarget
import com.biliscript.android.ui.navigation.OPEN_MAIN_READER
import com.biliscript.android.ui.navigation.ReaderRoute
import com.biliscript.android.ui.navigation.mainAuthLoginIntent
import com.biliscript.android.ui.navigation.mainReaderIntent
import com.biliscript.android.ui.navigation.mainSettingsIntent
import com.biliscript.android.ui.navigation.parseMainLaunchIntent
import com.biliscript.android.ui.reader.LocalReaderSessionObserver
import com.biliscript.mobile.reader.MultiPagePickerDialog
import com.biliscript.mobile.reader.OverviewPanel
import com.biliscript.mobile.reader.READER_TAB_CHAT
import com.biliscript.mobile.reader.READER_TAB_SUBTITLES
import com.biliscript.android.ui.reader.ReaderSessionState
import com.biliscript.android.ui.reader.ReaderWorkspaceContent
import com.biliscript.android.ui.reader.ReaderWorkspaceScreen
import com.biliscript.android.ui.reader.SubtitlePanel
import com.biliscript.mobile.reader.WIDE_SPLIT_MAX
import com.biliscript.mobile.reader.WIDE_SPLIT_MIN
import com.biliscript.mobile.reader.formatNoSubtitleReason
import com.biliscript.android.ui.reader.resolveResponsiveOrientation
import com.biliscript.android.ui.share.CompanionSheetDetent
import com.biliscript.android.ui.share.DraggableCompanionSheet
import com.biliscript.android.ui.share.InSheetNavigatorHost
import com.biliscript.android.ui.share.InSheetNavigatorState
import com.biliscript.android.ui.share.InSheetQuickSettingsContent
import com.biliscript.android.ui.share.InSheetRoute
import com.biliscript.android.ui.share.InSheetSubpageScaffold
import com.biliscript.android.ui.share.rememberInSheetNavigator
import com.biliscript.mobile.theme.BiliLazyColumn
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.LocalWindowFold
import com.biliscript.android.ui.theme.WindowFold
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.security.KeyStore
import java.util.UUID
import com.biliscript.android.model.applyPatch

@RunWith(AndroidJUnit4::class)
class ReaderShellAndShareTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext
    private val exporter by lazy {
        SubtitleExporter((context.applicationContext as ReaderApplication).reader, includeDateInFilename = true, includeTimestampInBody = true)
    }

    private fun sampleSnapshot(multiPage: Boolean = true): ReaderSnapshotModel {
        val pages = if (multiPage) {
            listOf(
                VideoPageItem(title = "第一讲 导论", input = "https://www.bilibili.com/video/BV1test00001?p=1", pageIndex = 1, cid = 101L),
                VideoPageItem(title = "第二讲 进阶实践", input = "https://www.bilibili.com/video/BV1test00001?p=2", pageIndex = 2, cid = 102L),
                VideoPageItem(title = "第三讲 性能分析", input = "https://www.bilibili.com/video/BV1test00001?p=3", pageIndex = 3, cid = 103L)
            )
        } else {
            listOf(
                VideoPageItem(title = "单集视频", input = "https://www.bilibili.com/video/BV1test00001", pageIndex = 1, cid = 101L)
            )
        }
        val cues = listOf(
            SubtitleCue(from = 0.0, to = 4.0, content = "欢迎来到本节视频"),
            SubtitleCue(from = 12.5, to = 18.0, content = "下面介绍架构设计要点"),
            SubtitleCue(from = 65.0, to = 72.0, content = "最后总结测试方法")
        )
        val rawClip = JSONObject()
            .put("aid", 123456L)
            .put("bvid", "BV1test00001")
            .put("cid", 101L)
            .put("pageIndex", 1)
            .put("url", "https://www.bilibili.com/video/BV1test00001?p=1")
            .put("title", "深入架构实战")
        return ReaderSnapshotModel(
            clipKey = "bilibili|BV1test00001|101",
            clip = VideoClip(
                clipKey = "bilibili|BV1test00001|101",
                bvid = "BV1test00001",
                aid = 123456L,
                cid = 101L,
                pageIndex = 1,
                totalPages = pages.size,
                title = "深入架构实战",
                author = "架构频道",
                url = "https://www.bilibili.com/video/BV1test00001?p=1",
                durationSec = 180.0,
                subtitleFetchState = "ready",
                subtitleBody = cues,
                rawClipJson = rawClip
            ),
            pages = pages,
            overview = OverviewAnalysisModel(
                summary = "系统拆解分层架构与自动化测试。",
                chapters = listOf(
                    OverviewChapter(title = "架构原则", timeSec = 12.0, summary = "保持清晰边界\n\n> [1:05] 清晰的边界降低维护成本。")
                )
            ),
        )
    }

    @Test
    fun multiPagePickerRendersForMultiPageVideoAndInvokesInPlaceSwitch() {
        var selectedPage: VideoPageItem? = null
        val initial = sampleSnapshot(multiPage = true)

        composeRule.setContent {
            var snapshot by remember { mutableStateOf(initial) }
            var showPicker by remember { mutableStateOf(false) }

            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.EDITORIAL) {
                Box(modifier = Modifier.size(width = 390.dp, height = 720.dp)) {
                    ReaderWorkspaceContent(
                        snapshot = snapshot,
                        loadingVideo = false,
                        loadError = null,
                        playerError = null,
                        activeTab = READER_TAB_SUBTITLES,
                        onSelectTab = {},
                        onRetryLoad = {},
                        onExitVideo = {},
                        onOpenMultiPagePicker = { showPicker = true },
                        onJumpToBilibili = {},
                        onOpenConversationHistory = {},
                        shareFocusChatMode = true,
                        applySystemInsets = false,
                        subtitlesContent = { Text("subtitles") },
                        chatContent = { Text("chat") },
                    )
                    if (showPicker) {
                        MultiPagePickerDialog(
                            pages = snapshot.pages,
                            currentPageIndex = snapshot.clip.pageIndex,
                            currentCid = snapshot.clip.cid,
                            onSelectPage = { page ->
                                selectedPage = page
                                showPicker = false
                                snapshot = snapshot.copy(
                                    clipKey = "bilibili|BV1test00001|${page.cid}",
                                    clip = snapshot.clip.copy(
                                        cid = page.cid,
                                        pageIndex = page.pageIndex,
                                        title = page.title
                                    )
                                )
                            },
                            onDismiss = { showPicker = false }
                        )
                    }
                }
            }
        }

        composeRule.onNodeWithTag("reader_multip_button")
            .assertIsDisplayed()
            .assertHeightIsAtLeast(44.dp)
            .performClick()

        composeRule.onNodeWithTag("reader_multip_picker").assertIsDisplayed()
        composeRule.onNodeWithTag("reader_multip_item_2").assertIsDisplayed().performClick()

        composeRule.waitForIdle()
        assertNotNull(selectedPage)
        assertEquals(2, selectedPage!!.pageIndex)
        assertEquals("https://www.bilibili.com/video/BV1test00001?p=2", selectedPage.input)
        composeRule.onNodeWithText("P2/3").assertIsDisplayed()
        composeRule.onNodeWithTag("reader_multip_picker").assertDoesNotExist()
    }

    @Test
    fun singlePageVideoHidesMultiPageSelector() {
        val single = sampleSnapshot(multiPage = false)

        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.FLYME) {
                Box(modifier = Modifier.size(width = 390.dp, height = 720.dp)) {
                    ReaderWorkspaceContent(
                        snapshot = single,
                        loadingVideo = false,
                        loadError = null,
                        playerError = null,
                        activeTab = READER_TAB_SUBTITLES,
                        onSelectTab = {},
                        onRetryLoad = {},
                        onExitVideo = {},
                        onOpenMultiPagePicker = {},
                        onJumpToBilibili = {},
                        onOpenConversationHistory = {},
                        shareFocusChatMode = true,
                        applySystemInsets = false,
                        subtitlesContent = { Text("subtitles") },
                        chatContent = { Text("chat") },
                    )
                }
            }
        }

        composeRule.onNodeWithTag("reader_multip_button").assertDoesNotExist()
    }

    @Test
    fun ultraShortSplitScreenSwitchesPanelsFromSingleTopBar() {
        val snapshot = sampleSnapshot(multiPage = true)

        composeRule.setContent {
            var activeTab by remember { mutableStateOf(READER_TAB_SUBTITLES) }
            BiliScriptTheme(mode = ReaderThemeMode.DARK, palette = ReaderPalette.FLYME) {
                Box(modifier = Modifier.size(width = 380.dp, height = 380.dp)) {
                    ReaderWorkspaceContent(
                        snapshot = snapshot,
                        loadingVideo = false,
                        loadError = null,
                        playerError = null,
                        activeTab = activeTab,
                        onSelectTab = { activeTab = it },
                        onRetryLoad = {},
                        onExitVideo = {},
                        onOpenMultiPagePicker = {},
                        onJumpToBilibili = {},
                        onOpenConversationHistory = {},
                        applySystemInsets = false,
                        subtitlesContent = { Text("字幕正文", modifier = Modifier.testTag("slot_subtitles")) },
                        chatContent = { Text("对话正文", modifier = Modifier.testTag("slot_chat")) },
                    )
                }
            }
        }

        composeRule.onNodeWithTag("reader_top_bar").assertIsDisplayed()
        composeRule.onNodeWithTag("reader_stacked_tab_bar").assertDoesNotExist()
        composeRule.onNodeWithTag("reader_wide_layout").assertDoesNotExist()

        val barBounds = composeRule.onNodeWithTag("reader_top_bar").getUnclippedBoundsInRoot()
        assertEquals(52f, barBounds.height.value, 1f)
        val history = composeRule.onNodeWithTag("unified_chat_drawer_button").getUnclippedBoundsInRoot()
        val video = composeRule.onNodeWithTag("reader_open_bilibili_button").getUnclippedBoundsInRoot()
        val tabs = composeRule.onNodeWithTag("reader_video_tabs").getUnclippedBoundsInRoot()
        assertTrue(history.right <= tabs.left && tabs.right <= video.left)
        assertEquals((tabs.left - barBounds.left).value, (barBounds.right - tabs.right).value, 1f)
        composeRule.onNodeWithTag("chat_auto_read").assertDoesNotExist()
        composeRule.onNodeWithTag("unified_chat_new_button").assertDoesNotExist()
        composeRule.onNodeWithText("去 B 站").assertIsDisplayed()
        composeRule.onNodeWithText("字幕").assertIsSelected()
        composeRule.onNodeWithTag("reader_multip_button").assertDoesNotExist()
        composeRule.onNodeWithTag("reader_more_button").assertDoesNotExist()
        composeRule.onNodeWithTag("reader_open_bilibili_button").assertIsDisplayed()

        composeRule.onNodeWithTag("slot_subtitles").assertIsDisplayed()
        composeRule.onNodeWithText("概览").assertDoesNotExist()
        composeRule.onNodeWithText("对话").performClick().assertIsSelected()
        composeRule.onNodeWithTag("slot_chat").assertIsDisplayed()
        composeRule.onNodeWithText("字幕").performClick().assertIsSelected()
        composeRule.onNodeWithTag("slot_subtitles").assertIsDisplayed()
    }

    @Test
    fun wideScreenRendersDualPaneWithDraggableDividerRatioAndOrientationRule() {
        assertEquals(ActivityInfo.SCREEN_ORIENTATION_PORTRAIT, resolveResponsiveOrientation(360))
        assertEquals(ActivityInfo.SCREEN_ORIENTATION_PORTRAIT, resolveResponsiveOrientation(599))
        assertEquals(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED, resolveResponsiveOrientation(600))
        assertEquals(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED, resolveResponsiveOrientation(840))

        val snapshot = sampleSnapshot(multiPage = true)
        var latestFraction = 0.5f

        val haptics = composeRule.setContentRecordingHaptics {
            var activeTab by remember { mutableStateOf(READER_TAB_SUBTITLES) }
            var fraction by remember { mutableFloatStateOf(0.5f) }

            DeviceConfigurationOverride(
                DeviceConfigurationOverride.ForcedSize(DpSize(720.dp, 900.dp))
            ) {
                BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.EDITORIAL) {
                    ReaderWorkspaceContent(
                        snapshot = snapshot,
                        loadingVideo = false,
                        loadError = null,
                        playerError = null,
                        activeTab = activeTab,
                        onSelectTab = { activeTab = it },
                        onRetryLoad = {},
                        onExitVideo = {},
                        onOpenMultiPagePicker = {},
                        onJumpToBilibili = {},
                        onOpenConversationHistory = {},
                        applySystemInsets = false,
                        initialSplitFraction = fraction,
                        onSplitFractionChange = {
                            fraction = it
                            latestFraction = it
                        },
                        subtitlesContent = {
                            SubtitlePanel(
                                exporter = exporter,
                                clip = snapshot.clip,
                                cues = snapshot.clip.subtitleBody,
                                secondaryCues = emptyList(),
                                subtitleLoading = false,
                                activeSubtitleTask = null,
                                subtitleProgress = "",
                                searchQuery = "",
                                onSearchQueryChange = {},
                                onSelectTrack = {},
                                onCancelTask = {},
                                onJumpToBilibili = {},
                                onOpenAuthLogin = {},
                                onRequestFullSheet = {}
                            )
                        },
                        chatContent = {
                            ChatPanel(
                                input = ChatPanelInput(
                                    overview = {
                                        OverviewPanel(
                                            overview = snapshot.overview,
                                            activeOverviewTask = null,
                                            errorMessage = null,
                                            onGenerateOverview = {},
                                            onCancelTask = {},
                                            onJumpToBilibili = {}
                                        )
                                    },
                                    messages = listOf(
                                        ChatMessageRecord(
                                            id = "assistant-dual-pane",
                                            role = "assistant",
                                            content = "双栏对话内容"
                                        )
                                    ),
                                )
                            )
                        }
                    )
                }
            }
        }

        composeRule.onNodeWithTag("reader_wide_layout").assertIsDisplayed()
        composeRule.onNodeWithTag("reader_wide_left_pane").assertIsDisplayed()
        composeRule.onNodeWithTag("reader_wide_right_pane").assertIsDisplayed()
        composeRule.onNodeWithTag("reader_pane_divider")
            .assertIsDisplayed()
            .assertWidthIsAtLeast(44.dp)

        // Default 50:50 split
        val leftBefore = composeRule.onNodeWithTag("reader_wide_left_pane").getUnclippedBoundsInRoot()
        val rightBefore = composeRule.onNodeWithTag("reader_wide_right_pane").getUnclippedBoundsInRoot()
        val ratioBefore = leftBefore.width.value / (leftBefore.width.value + rightBefore.width.value)
        assertEquals(0.5f, ratioBefore, 0.04f)

        composeRule.onNodeWithTag("reader_subtitles_panel").assertIsDisplayed()
        composeRule.onNodeWithTag("reader_chat_messages").assertIsDisplayed()
        composeRule.onNodeWithText("系统拆解分层架构与自动化测试。").assertIsDisplayed()
        composeRule.onNodeWithText("双栏对话内容").assertIsDisplayed()
        composeRule.onNodeWithTag("reader_video_tabs").assertDoesNotExist()
        composeRule.onNodeWithTag("reader_open_bilibili_button").assertIsDisplayed()

        // Drag divider to the right to widen left pane, respecting 0.30..0.70 clamp
        composeRule.onNodeWithTag("reader_pane_divider").performTouchInput {
            down(center)
            moveBy(Offset(200f, 0f))
            moveBy(Offset(1200f, 0f))
            moveBy(Offset(100f, 0f))
            up()
        }
        composeRule.waitForIdle()
        assertEquals(listOf(HapticFeedbackType.SegmentTick), haptics)
        assertTrue("Expected splitFraction > 0.55 after right drag, got $latestFraction", latestFraction > 0.55f)
        assertTrue("Expected splitFraction <= $WIDE_SPLIT_MAX, got $latestFraction", latestFraction <= WIDE_SPLIT_MAX)

        composeRule.onNodeWithTag("reader_pane_divider").performTouchInput {
            down(center)
            moveBy(Offset(-1200f, 0f))
            moveBy(Offset(-100f, 0f))
            up()
        }
        composeRule.waitForIdle()
        assertTrue(latestFraction >= WIDE_SPLIT_MIN)
        assertEquals(listOf(HapticFeedbackType.SegmentTick, HapticFeedbackType.SegmentTick), haptics)
        composeRule.onNodeWithTag("reader_subtitle_search").assertWidthIsAtLeast(44.dp)
        composeRule.onNodeWithTag("subtitle_options_menu_button").assertWidthIsAtLeast(44.dp)
        val narrow = latestFraction
        composeRule.onNodeWithTag("reader_pane_divider")
            .performSemanticsAction(SemanticsActions.RequestFocus)
            .performKeyInput { pressKey(Key.DirectionRight) }
        composeRule.runOnIdle { assertTrue(latestFraction > narrow) }
    }

    @Test
    fun offCenterFoldSeparatesReaderPanesAfterNavigationInset() {
        val snapshot = sampleSnapshot()
        composeRule.setContent {
            DeviceConfigurationOverride(DeviceConfigurationOverride.ForcedSize(DpSize(900.dp, 800.dp))) {
                BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.EDITORIAL) {
                    val bounds = with(LocalDensity.current) {
                        IntRect(390.dp.roundToPx(), 0, 410.dp.roundToPx(), 800.dp.roundToPx())
                    }
                    CompositionLocalProvider(LocalWindowFold provides WindowFold(bounds, vertical = true)) {
                        ReaderWorkspaceContent(
                            snapshot = snapshot, loadingVideo = false, loadError = null, playerError = null,
                            activeTab = READER_TAB_CHAT, onSelectTab = {}, onRetryLoad = {}, onExitVideo = {},
                            onOpenMultiPagePicker = {}, onJumpToBilibili = {}, onOpenConversationHistory = {},
                            applySystemInsets = false,
                            modifier = Modifier.padding(start = 80.dp),
                            subtitlesContent = { Text("字幕") }, chatContent = { Text("对话") }
                        )
                    }
                }
            }
        }
        composeRule.onNodeWithTag("reader_pane_divider").assertDoesNotExist()
        val left = composeRule.onNodeWithTag("reader_wide_left_pane").getUnclippedBoundsInRoot()
        val right = composeRule.onNodeWithTag("reader_wide_right_pane").getUnclippedBoundsInRoot()
        assertEquals(310f, left.width.value, 2f)
        assertEquals(490f, right.width.value, 2f)
    }

    @Test
    fun resizingKeepsSubtitleSelectionAndCurrentMatchAndBackLeavesDualPane() {
        val snapshot = sampleSnapshot()
        val cues = snapshot.clip.subtitleBody + SubtitleCue(from = 79.0, to = 81.0, content = "架构总结")
        var width by mutableStateOf(390.dp)
        var tab by mutableStateOf(READER_TAB_SUBTITLES)
        var search by mutableStateOf("")
        var exited = false
        lateinit var back: androidx.activity.OnBackPressedDispatcher
        composeRule.setContent {
            back = checkNotNull(LocalOnBackPressedDispatcherOwner.current).onBackPressedDispatcher
            BackHandler { exited = true }
            DeviceConfigurationOverride(DeviceConfigurationOverride.ForcedSize(DpSize(width, 850.dp))) {
                BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.EDITORIAL) {
                    ReaderWorkspaceContent(
                        snapshot = snapshot, loadingVideo = false, loadError = null, playerError = null,
                        activeTab = tab, onSelectTab = { tab = it }, onRetryLoad = {}, onExitVideo = {},
                        onOpenMultiPagePicker = {}, onJumpToBilibili = {}, onOpenConversationHistory = {},
                        applySystemInsets = false,
                        subtitlesContent = {
                            SubtitlePanel(
                                exporter = exporter,
                                clip = snapshot.clip, cues = cues, secondaryCues = emptyList(),
                                subtitleLoading = false, activeSubtitleTask = null, subtitleProgress = "",
                                searchQuery = search, onSearchQueryChange = { search = it }, onSelectTrack = {},
                                onCancelTask = {}, onJumpToBilibili = {}, onOpenAuthLogin = {}, onRequestFullSheet = {}
                            )
                        },
                        chatContent = { Text("对话内容") }
                    )
                }
            }
        }
        composeRule.onNodeWithTag("reader_subtitle_search").performTextInput("架构")
        composeRule.onNodeWithTag("subtitle_search_next").performClick()
        composeRule.onNodeWithText("2/2").assertIsDisplayed()
        composeRule.onNodeWithTag("subtitle_cue_body_1").performClick()
        composeRule.onNodeWithTag("subtitle_selection_capsule").assertIsDisplayed()
        composeRule.runOnIdle { width = 600.dp }
        composeRule.onNodeWithTag("reader_wide_layout").assertIsDisplayed()
        composeRule.onNodeWithTag("subtitle_selection_capsule").assertIsDisplayed()
        composeRule.onNodeWithTag("reader_subtitle_search").assertWidthIsAtLeast(44.dp)
        composeRule.onNodeWithText("2/2").assertIsDisplayed()
        composeRule.runOnIdle { back.onBackPressed() }
        composeRule.runOnIdle { assertTrue(exited) }
    }

    @Test
    fun companionSheetDefaultHalfHandleToggleScrimDismissAndNestedScrollProtection() {
        var dismissed = false
        var detent by mutableStateOf(CompanionSheetDetent.Half)

        val haptics = composeRule.setContentRecordingHaptics {
            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.FLYME) {
                Box(modifier = Modifier.size(width = 400.dp, height = 800.dp)) {
                    DraggableCompanionSheet(
                        detent = detent,
                        onDetentChange = { detent = it },
                        onDismiss = { dismissed = true }
                    ) { _, _ ->
                        val listState = rememberLazyListState()
                        BiliLazyColumn(
                            state = listState,
                            modifier = Modifier
                                .fillMaxSize()
                                .testTag("sheet_inner_list")
                        ) {
                            items(40) { idx ->
                                Text(
                                    text = "字幕行 #$idx",
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(16.dp)
                                )
                            }
                        }
                    }
                }
            }
        }

        // Default resting height is 70% of 800dp = 560dp
        composeRule.onNodeWithTag("companion_sheet_handle").assertHeightIsAtLeast(44.dp)
            .assertPressTintAndCancel(x = 0.5f, y = 0.5f)
        val halfBounds = composeRule.onNodeWithTag("companion_sheet_surface").getUnclippedBoundsInRoot()
        assertEquals(560f, halfBounds.height.value, 24f)

        // Scroll inner list down, then swipe down inside scrolled list -> must NOT accidentally dismiss sheet
        composeRule.onNodeWithTag("sheet_inner_list").performTouchInput {
            swipeUp(startY = bottom * 0.8f, endY = top + 40f)
        }
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("sheet_inner_list").performTouchInput {
            swipeDown(startY = top + 60f, endY = bottom * 0.85f)
        }
        composeRule.waitForIdle()
        assertFalse("Scrolling inside a long list must not dismiss the companion sheet", dismissed)
        assertTrue(haptics.isEmpty())
        assertEquals(CompanionSheetDetent.Half, detent)

        composeRule.onNodeWithTag("companion_sheet_handle").performClick()
        composeRule.waitUntil(3_000) { detent == CompanionSheetDetent.Full }
        composeRule.waitForIdle()
        val fullBounds = composeRule.onNodeWithTag("companion_sheet_surface").getUnclippedBoundsInRoot()
        assertEquals(800f, fullBounds.height.value, 24f)

        // Tap top handle to return to Half, then tap top scrim to dismiss
        composeRule.onNodeWithTag("companion_sheet_handle").performClick()
        composeRule.waitUntil(3_000) { detent == CompanionSheetDetent.Half }
        composeRule.waitForIdle()
        assertEquals(listOf(HapticFeedbackType.SegmentTick, HapticFeedbackType.SegmentTick), haptics)

        composeRule.onNodeWithTag("companion_sheet_scrim").performTouchInput {
            click(Offset(centerX, 40f))
        }
        composeRule.waitForIdle()
        assertTrue(dismissed)
    }

    @Test
    fun focusingSubtitleSearchOrChatInputAutoExpandsCompanionSheetToFull() {
        val snapshot = sampleSnapshot(multiPage = false)
        var detent by mutableStateOf(CompanionSheetDetent.Half)

        composeRule.setContent {
            var activeTab by remember { mutableStateOf(READER_TAB_SUBTITLES) }
            var query by remember { mutableStateOf("") }
            var draft by remember { mutableStateOf("") }

            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.FLYME) {
                Box(modifier = Modifier.size(width = 400.dp, height = 800.dp)) {
                    DraggableCompanionSheet(
                        detent = detent,
                        onDetentChange = { detent = it },
                        onDismiss = {}
                    ) { requestFullSheet, _ ->
                        ReaderWorkspaceContent(
                            snapshot = snapshot,
                            loadingVideo = false,
                            loadError = null,
                            playerError = null,
                            activeTab = activeTab,
                            onSelectTab = { activeTab = it },
                            onRetryLoad = {},
                            onExitVideo = {},
                            onOpenMultiPagePicker = {},
                            onJumpToBilibili = {},
                            onOpenConversationHistory = {},
                            applySystemInsets = false,
                            shareFocusChatMode = true,
                            subtitlesContent = {
                                SubtitlePanel(
                                    exporter = exporter,
                                    clip = snapshot.clip,
                                    cues = snapshot.clip.subtitleBody,
                                    secondaryCues = emptyList(),
                                    subtitleLoading = false,
                                    activeSubtitleTask = null,
                                    subtitleProgress = "",
                                    searchQuery = query,
                                    onSearchQueryChange = { query = it },
                                    onSelectTrack = {},
                                    onCancelTask = {},
                                    onJumpToBilibili = {},
                                    onOpenAuthLogin = {},
                                    onRequestFullSheet = requestFullSheet
                                )
                            },
                            chatContent = {
                                ChatPanel(
                                    input = ChatPanelInput(
                                        messages = emptyList(),
                                        draft = ChatComposerDraft(text = draft),
                                        onDraftChange = { draft = it.text },
                                        onRequestFullSheet = requestFullSheet
                                    )
                                )
                            }
                        )
                    }
                }
            }
        }

        assertEquals(CompanionSheetDetent.Half, detent)
        composeRule.onNodeWithTag("reader_subtitle_search").performClick()
        composeRule.waitUntil(3_000) { detent == CompanionSheetDetent.Full }
        assertEquals(CompanionSheetDetent.Full, detent)

        // Return to Half, switch to Chat tab, focus chat input -> expands back to Full
        composeRule.runOnUiThread { detent = CompanionSheetDetent.Half }
        composeRule.waitForIdle()
        composeRule.onNodeWithText("对话").performClick()
        composeRule.onNodeWithTag("reader_chat_input").assertIsNotFocused()
        assertEquals(CompanionSheetDetent.Half, detent)
        composeRule.onNodeWithTag("reader_chat_input").performClick()
        composeRule.waitUntil(3_000) { detent == CompanionSheetDetent.Full }
        assertEquals(CompanionSheetDetent.Full, detent)
    }

    @Test
    fun inSheetNavigatorPushesAndPopsWithoutNestedBottomSheets() {
        var rootDismissCount = 0
        var lastSettingsPatch: JSONObject? = null
        lateinit var navigatorRef: InSheetNavigatorState

        composeRule.setContent {
            val navigator = rememberInSheetNavigator()
            navigatorRef = navigator
            var settings by remember { mutableStateOf(MobileSettings()) }

            BiliScriptTheme(
                mode = settings.readerTheme,
                palette = settings.readerPalette,
                fontSizeScale = settings.readerFontSizeScale
            ) {
                Box(modifier = Modifier.size(width = 400.dp, height = 760.dp)) {
                    DraggableCompanionSheet(
                        detent = CompanionSheetDetent.Half,
                        onDetentChange = {},
                        onDismiss = { rootDismissCount++ }
                    ) { _, requestDismiss ->
                        InSheetNavigatorHost(
                            navigator = navigator,
                            onDismissRoot = requestDismiss
                        ) { route ->
                            when (route) {
                                InSheetRoute.ReaderRoot -> Column(
                                    modifier = Modifier
                                        .fillMaxSize()
                                        .testTag("in_sheet_root_view")
                                ) {
                                    Text("主阅读视图")
                                }
                                InSheetRoute.ConversationHistory -> InSheetSubpageScaffold(
                                    title = "对话历史",
                                    onBack = { navigator.pop() },
                                    pageTag = "in_sheet_history_page"
                                ) {
                                    Text("历史对话子页内容")
                                }
                                is InSheetRoute.QuickSettings -> InSheetSubpageScaffold(
                                    title = "快捷设置",
                                    onBack = { navigator.pop() },
                                    pageTag = "in_sheet_settings_page"
                                ) {
                                    InSheetQuickSettingsContent(
                                        settings = settings,
                                        onUpdateSettings = { patch ->
                                            lastSettingsPatch = patch
                                            settings = settings.applyPatch(patch)
                                        }
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }

        composeRule.onNodeWithTag("in_sheet_root_view").assertIsDisplayed()

        // Push ConversationHistory -> pop
        composeRule.runOnUiThread { navigatorRef.push(InSheetRoute.ConversationHistory) }
        composeRule.onNodeWithTag("in_sheet_history_page").assertIsDisplayed()
        composeRule.onNodeWithTag("in_sheet_back_button").assertHeightIsAtLeast(44.dp).performClick()
        composeRule.onNodeWithTag("in_sheet_root_view").assertIsDisplayed()

        // Push QuickSettings -> toggle Editorial -> pop
        composeRule.runOnUiThread { navigatorRef.push(InSheetRoute.QuickSettings("appearance")) }
        composeRule.onNodeWithTag("in_sheet_settings_page").assertIsDisplayed()
        composeRule.onNodeWithText("数字刊物").performClick()
        composeRule.waitUntil(3_000) { lastSettingsPatch?.optString("readerPalette") == "editorial" }
        composeRule.onNodeWithTag("in_sheet_back_button").performClick()
        composeRule.onNodeWithTag("in_sheet_root_view").assertIsDisplayed()
        assertEquals(0, rootDismissCount)
    }

    @Test
    fun processDeathSessionStateRoundTripsAndResolvesActiveTask() {
        val original = ReaderSessionState(
            input = "https://www.bilibili.com/video/BV1test00001?p=2",
            clipKey = "bilibili|BV1test00001|102",
            activeTab = READER_TAB_SUBTITLES,
            conversationId = "conv-old",
            skipAutoOverview = true
        )
        val bundle = Bundle()
        original.writeToBundle(bundle)

        val restored = ReaderSessionState.fromBundle(bundle)
        assertEquals(original, restored)
        assertNull(ReaderSessionState.fromBundle(Bundle()))

        val otherTask = "chat" to "conv-active"
        assertEquals(original, restored!!.resolveWithActiveTask(otherTask))
        val newChat = restored.copy(conversationId = "", isNewConversation = true)
        assertEquals(newChat, newChat.resolveWithActiveTask(otherTask))
        val withChatTask = restored.copy(conversationId = "").resolveWithActiveTask(otherTask)
        assertEquals(READER_TAB_CHAT, withChatTask.activeTab)
        assertTrue(withChatTask.toRoute().skipAutoOverview)
        assertEquals("conv-active", withChatTask.conversationId)

        val withOverviewTask = restored.resolveWithActiveTask("overview" to null)
        assertEquals(READER_TAB_CHAT, withOverviewTask.activeTab)
        assertEquals("conv-old", withOverviewTask.conversationId)

        val database = "reader-reg-${UUID.randomUUID()}.db"
        val prefs = UiBootstrapPrefs(context)
        val host = ReaderHost(context, NativeStorage(context, database))
        val store = ReaderStore(context, host, prefs)
        try {
            composeRule.setContent {
                BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.FLYME) {
                    ReaderWorkspaceScreen(
                        route = ReaderRoute(input = "", clipKey = "", initialTab = READER_TAB_SUBTITLES),
                        store = store,
                        onExitVideo = {},
                        onOpenSettings = {},
                        onOpenAuthLogin = {}
                    )
                }
            }
            composeRule.onNodeWithTag("reader_screen").assertIsDisplayed()
            composeRule.onNodeWithTag("reader_top_bar").assertIsDisplayed()
            composeRule.onNodeWithTag("reader_stacked_tab_bar").assertDoesNotExist()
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

    @Test
    fun subtitleBlockerSentinelsRenderChineseWithoutRawEnumLeakAndExposeLoginAction() {
        assertEquals("需登录 B 站账号后读取该视频字幕", formatNoSubtitleReason("bili-login-required"))
        assertEquals("该视频为充电专属内容，无法公开读取字幕", formatNoSubtitleReason("upower-exclusive"))
        assertEquals("当前视频暂无可用字幕", formatNoSubtitleReason("no-subtitles"))
        assertEquals("当前视频暂无可用字幕", formatNoSubtitleReason("empty"))
        assertEquals("当前视频暂无可用字幕", formatNoSubtitleReason(null))
        assertEquals("当前视频暂不可读取字幕", formatNoSubtitleReason("asr-network"))

        var loginClicks = 0
        var activeClip by mutableStateOf(
            sampleSnapshot(multiPage = false).clip.copy(
                subtitleFetchState = "empty",
                noSubtitleReason = "bili-login-required",
                subtitleBody = emptyList()
            )
        )
        var activeCues by mutableStateOf<List<SubtitleCue>>(emptyList())

        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.FLYME) {
                SubtitlePanel(
                    exporter = exporter,
                    clip = activeClip,
                    cues = activeCues,
                    secondaryCues = emptyList(),
                    subtitleLoading = false,
                    activeSubtitleTask = null,
                    subtitleProgress = "",
                    searchQuery = "",
                    onSearchQueryChange = {},
                    onSelectTrack = {},
                    onCancelTask = {},
                    onJumpToBilibili = {},
                    onOpenAuthLogin = { loginClicks++ },
                    onRequestFullSheet = {}
                )
            }
        }

        // Login-required blocker renders Chinese explanation, hides raw sentinel, and exposes login CTA
        composeRule.onNodeWithText("需登录 B 站账号后读取该视频字幕").assertIsDisplayed()
        composeRule.onNodeWithText("bili-login-required", substring = true).assertDoesNotExist()
        composeRule.onNodeWithTag("reader_subtitle_login_button")
            .assertIsDisplayed()
            .assertHeightIsAtLeast(44.dp)
            .performClick()
        assertEquals(1, loginClicks)

        // Upower-exclusive blocker renders Chinese explanation, hides raw sentinel and login CTA
        composeRule.runOnUiThread {
            activeClip = activeClip.copy(noSubtitleReason = "upower-exclusive")
        }
        composeRule.waitForIdle()
        composeRule.onNodeWithText("该视频为充电专属内容，无法公开读取字幕").assertIsDisplayed()
        composeRule.onNodeWithText("upower-exclusive", substring = true).assertDoesNotExist()
        composeRule.onNodeWithTag("reader_subtitle_login_button").assertDoesNotExist()

        // Clickable subtitle cue rows enforce 44dp+ touch height (B-L1)
        composeRule.runOnUiThread {
            activeClip = sampleSnapshot(multiPage = false).clip
            activeCues = activeClip.subtitleBody
        }
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("reader_subtitle_cue_0")
            .assertIsDisplayed()
            .assertHeightIsAtLeast(44.dp)
    }

    @Test
    fun startingNewConversationClearsMessagesAndDoesNotRefillOldSnapshotConversationId() {
        val server = PublicVideoServer()
        val database = "new-conv-${UUID.randomUUID()}.db"
        val prefs = UiBootstrapPrefs(context)
        val host = ReaderHost(context, NativeStorage(context, database), NativeHttp(server.client))
        val store = ReaderStore(context, host, prefs)
        try {
            val opened = runBlocking {
                val snap = store.openVideo("BV1mAam6tEL8").getOrThrow()
                store.saveConversation(
                    JSONObject()
                        .put("id", "conv-existing")
                        .put("kind", "chat")
                        .put("contextKey", snap.clipKey)
                        .put("isVideoContext", true)
                        .put("title", "历史对话")
                        .put("createdAt", 1700000000000L)
                        .put("updatedAt", 1700000000000L)
                        .put(
                            "messages",
                            JSONArray().put(JSONObject().put("role", "user").put("content", "旧对话内容"))
                        )
                ).getOrThrow()
                snap
            }

            var latestSession: ReaderSessionState? = null
            composeRule.setContent {
                BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.FLYME) {
                    CompositionLocalProvider(
                        LocalReaderSessionObserver provides { latestSession = it }
                    ) {
                        ReaderWorkspaceScreen(
                            route = ReaderRoute(
                                input = opened.clip.url,
                                clipKey = opened.clipKey,
                                initialTab = READER_TAB_CHAT
                            ),
                            store = store,
                            onExitVideo = {},
                            onOpenSettings = {},
                            onOpenAuthLogin = {}
                        )
                    }
                }
            }

            composeRule.waitUntil(5_000) { latestSession?.conversationId == "conv-existing" }
            composeRule.onNodeWithText("旧对话内容").assertIsDisplayed()

            composeRule.onNodeWithTag("unified_chat_drawer_button").performClick()
            composeRule.onNodeWithTag("reader_history_new_button").performClick()
            composeRule.waitUntil(5_000) {
                latestSession?.let { it.conversationId.isEmpty() && it.isNewConversation } == true
            }
            composeRule.onNodeWithText("旧对话内容").assertDoesNotExist()
            composeRule.onNodeWithText("可按住 转文字").assertIsDisplayed()
            composeRule.onNodeWithTag("reader_chat_messages").assertIsDisplayed()

            // Even after a subsequent snapshot update on the same clip, old conversation must NOT be refilled
            runBlocking { host.dispatch("saveHighlights", JSONArray().put(opened.clipKey).put(JSONArray())) }
            composeRule.waitForIdle()
            assertEquals("", latestSession?.conversationId)
            assertTrue(latestSession?.isNewConversation == true)
            composeRule.onNodeWithText("旧对话内容").assertDoesNotExist()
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

    @Test
    fun crossWindowHandoffIntentsTargetNonExportedAliasAndResolveRoutes() {
        val readerIntent = mainReaderIntent(context, input = "BV1mAam6tEL8", clipKey = "bilibili|BV1mAam6tEL8|101", initialTab = READER_TAB_CHAT)
        val defaultSettingsIntent = mainSettingsIntent(context)
        val settingsIntent = mainSettingsIntent(context, initialGroup = "storage")
        val authIntent = mainAuthLoginIntent(context)

        assertEquals(READER_TASK_ACTIVITY, readerIntent.component?.className)
        assertEquals(READER_TASK_ACTIVITY, defaultSettingsIntent.component?.className)
        assertEquals(READER_TASK_ACTIVITY, settingsIntent.component?.className)
        assertEquals(READER_TASK_ACTIVITY, authIntent.component?.className)
        assertEquals(OPEN_MAIN_READER, settingsIntent.action)
        assertEquals(OPEN_MAIN_READER, authIntent.action)

        val parsedDefaultSettings = parseMainLaunchIntent(defaultSettingsIntent, 0L)
        assertNotNull(parsedDefaultSettings)
        assertEquals(MainLaunchTarget.SETTINGS, parsedDefaultSettings!!.target)
        assertEquals("", parsedDefaultSettings.settingsGroup)

        val parsedSettings = parseMainLaunchIntent(settingsIntent, 1L)
        assertNotNull(parsedSettings)
        assertEquals(MainLaunchTarget.SETTINGS, parsedSettings!!.target)
        assertEquals("storage", parsedSettings.settingsGroup)

        val parsedAuth = parseMainLaunchIntent(authIntent, 2L)
        assertNotNull(parsedAuth)
        assertEquals(MainLaunchTarget.AUTH_LOGIN, parsedAuth!!.target)

        // Spoofed intent targeting exported MainActivity directly must be rejected (B-L3)
        val spoofed = Intent(context, MainActivity::class.java)
            .setAction(OPEN_MAIN_READER)
            .putExtra("target", "settings")
            .putExtra("initialGroup", "storage")
        assertNull(parseMainLaunchIntent(spoofed, 3L))

        val database = "handoff-nav-${UUID.randomUUID()}.db"
        val prefs = UiBootstrapPrefs(context)
        val host = ReaderHost(context, NativeStorage(context, database))
        val store = ReaderStore(context, host, prefs)
        try {
            var launchRequest by mutableStateOf<MainLaunchRequest?>(parsedSettings)
            composeRule.setContent {
                val settings by store.settings.collectAsState()
                BiliScriptTheme(mode = settings.readerTheme, palette = settings.readerPalette) {
                    AppNavHost(
                        store = store,
                        initialOnboarded = true,
                        launchRequest = launchRequest,
                        onLaunchRequestConsumed = { consumed ->
                            if (launchRequest?.requestId == consumed) launchRequest = null
                        }
                    )
                }
            }

            composeRule.onNodeWithTag("settings_screen").assertIsDisplayed()

            composeRule.runOnUiThread { launchRequest = parsedAuth }
            composeRule.onNodeWithTag("auth_login_screen").assertIsDisplayed()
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

    @Test
    fun changingTranslationTargetInSettingsRestoresOriginalSubtitleTrack() {
        val server = PublicVideoServer()
        val database = "translation-target-${UUID.randomUUID()}.db"
        val prefs = UiBootstrapPrefs(context)
        val host = ReaderHost(context, NativeStorage(context, database), NativeHttp(server.client))
        val store = ReaderStore(context, host, prefs)
        try {
            val opened = runBlocking {
                val settings = store.updateSettings(JSONObject().put("readerBilingualTargetLang", "ja")).getOrThrow()
                val snap = store.openVideo("BV1mAam6tEL8").getOrThrow()
                val readyDeferred = async(start = CoroutineStart.UNDISPATCHED) {
                    withTimeout(10_000) { host.events.first { it.type == "translation-ready" } }
                }
                store.startTask(
                    JSONObject()
                        .put("kind", "translation")
                        .put("targetLanguage", settings.readerBilingualTargetLang)
                        .put("clipKey", snap.clipKey)
                        .put("trackId", "11")
                        .put("requestId", "tr-reg-1")
                ).getOrThrow()
                readyDeferred.await()
                snap
            }

            composeRule.setContent {
                BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.FLYME) {
                    ReaderWorkspaceScreen(
                        route = ReaderRoute(
                            input = opened.clip.url,
                            clipKey = opened.clipKey,
                            initialTab = READER_TAB_SUBTITLES
                        ),
                        store = store,
                        onExitVideo = {},
                        onOpenSettings = {},
                        onOpenAuthLogin = {}
                    )
                }
            }

            composeRule.waitUntil(5_000) { store.snapshot.value?.secondaryBody?.isNotEmpty() == true }
            composeRule.onNodeWithText("公开字幕").assertIsDisplayed()
            composeRule.onNodeWithText("公開字幕").assertDoesNotExist()
            composeRule.onNodeWithText("译文").performClick().assertIsSelected()
            composeRule.onNodeWithText("公開字幕").assertIsDisplayed()
            composeRule.onNodeWithText("公开字幕").assertDoesNotExist()

            runBlocking {
                store.updateSettings(JSONObject().put("readerBilingualTargetLang", "en")).getOrThrow()
            }
            composeRule.waitUntil(5_000) { store.snapshot.value?.secondaryBody?.isEmpty() == true }
            composeRule.waitForIdle()
            composeRule.onNodeWithText("公开字幕").assertIsDisplayed()
            composeRule.onNodeWithText("公開字幕").assertDoesNotExist()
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

    @Test
    fun windowCoordinatorClosesActiveShareWindowForSingleWindowDedup() {
        val app = context.applicationContext as ReaderApplication
        val launchIntent = Intent(context, ShareActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        val activity = instrumentation.startActivitySync(launchIntent) as ShareActivity
        try {
            assertTrue(app.windowCoordinator.hasActiveShareWindow())
            assertTrue(app.windowCoordinator.closeActiveShareWindow())
            val deadline = System.currentTimeMillis() + 5_000L
            while (!activity.isFinishing && !activity.isDestroyed && System.currentTimeMillis() < deadline) {
                instrumentation.waitForIdleSync()
                Thread.sleep(25L)
            }
            assertTrue("Expected ShareActivity to finish after single-window dedup", activity.isFinishing || activity.isDestroyed)
            assertFalse(app.windowCoordinator.hasActiveShareWindow())
        } finally {
            if (!activity.isDestroyed) {
                instrumentation.runOnMainSync { activity.finishAndRemoveTask() }
            }
        }
    }
}
