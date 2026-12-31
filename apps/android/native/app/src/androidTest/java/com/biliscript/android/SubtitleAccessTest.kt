package com.biliscript.android

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.biliscript.android.export.SubtitleExporter
import com.biliscript.android.model.ActiveTaskItem
import com.biliscript.android.model.AsrRecovery
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderThemeMode
import com.biliscript.android.model.VideoClip
import com.biliscript.android.ui.reader.SubtitlePanel
import com.biliscript.android.ui.theme.BiliScriptTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class SubtitleAccessTest {
    @get:Rule val compose = createComposeRule()

    private var clip by mutableStateOf(VideoClip("video", subtitleFetchState = "bili-login-required"))
    private var loggedIn by mutableStateOf(false)
    private var loading by mutableStateOf(false)
    private var task by mutableStateOf<ActiveTaskItem?>(null)
    private var recovery by mutableStateOf<AsrRecovery?>(null)
    private val actions = mutableListOf<String>()

    private fun showPanel() {
        val app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as ReaderApplication
        val exporter = SubtitleExporter(app.reader, includeDateInFilename = true, includeTimestampInBody = true)
        compose.setContent {
            BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                SubtitlePanel(
                    exporter = exporter,
                    clip = clip,
                    cues = emptyList(),
                    secondaryCues = emptyList(),
                    subtitleLoading = loading,
                    activeSubtitleTask = task,
                    subtitleFraction = 0.25,
                    subtitleProgress = "",
                    searchQuery = "",
                    onSearchQueryChange = {},
                    onSelectTrack = {},
                    onCancelTask = { actions += "cancel:$it"; task = null },
                    onJumpToBilibili = {},
                    onOpenAuthLogin = { actions += "login"; loggedIn = true },
                    onRequestFullSheet = {},
                    asrEligible = true,
                    asrRecovery = recovery,
                    onDiscardRecovery = { key, progress ->
                        actions += "discard:$key:${progress.updatedAt}"
                        recovery = null
                    },
                    loggedIn = loggedIn,
                    onRetrySubtitles = { actions += "retry"; loading = true },
                    onStartSubtitleTask = { actions += it.wire; task = ActiveTaskItem("speech", it.wire) }
                )
            }
        }
    }

    @Test fun interruptedRecognitionRequiresAnActionAndDeletionRequiresConfirmation() {
        recovery = AsrRecovery(3, 1234L)
        showPanel()
        compose.onNodeWithTag("subtitle_asr_recovery").assertTextEquals("转写未完成 · 已保存 3 个片段")
        compose.onNodeWithTag("subtitle_asr_start_button").assertDoesNotExist()
        compose.onNodeWithTag("subtitle_asr_resume").assertIsDisplayed()
        compose.onNodeWithTag("subtitle_asr_discard").performClick()
        assertEquals(emptyList<String>(), actions)
        compose.onNodeWithTag("confirm_asr_discard").performClick()
        compose.onNodeWithTag("subtitle_asr_start_button").assertIsDisplayed()
        assertEquals(listOf("discard:video:1234"), actions)
    }

    @Test fun loginAndRecognitionRemainSeparateAndActiveTaskTakesPriority() {
        showPanel()
        compose.onNodeWithText("可重新获取 B 站字幕").assertIsDisplayed()
        compose.onNodeWithTag("subtitle_asr_start_button").assertIsDisplayed()
        compose.onNodeWithTag("reader_subtitle_login_button").assertTextEquals("去登录").performClick()
        compose.onNodeWithTag("reader_subtitle_login_button").assertTextEquals("重新获取")
        compose.onNodeWithTag("subtitle_asr_start_button").performClick()
        compose.onNodeWithTag("reader_subtitle_login_button").assertDoesNotExist()
        compose.onNodeWithTag("subtitle_asr_cancel_button").assertIsDisplayed().performClick()
        compose.onNodeWithTag("reader_subtitle_login_button").assertTextEquals("重新获取").performClick()
        compose.onNodeWithText("正在获取字幕").assertIsDisplayed()
        compose.onNodeWithTag("reader_subtitle_login_button").assertDoesNotExist()
        compose.onNodeWithTag("subtitle_asr_start_button").assertDoesNotExist()
        assertEquals(listOf("login", "asr", "cancel:speech", "retry"), actions)
    }

    @Test fun failedFetchShowsOnlyOneRetryAfterLogin() {
        clip = clip.copy(subtitleFetchState = "error", noSubtitleReason = " bili-login-required ")
        showPanel()
        compose.onNodeWithText("字幕加载失败").assertIsDisplayed()
        compose.onNodeWithText("重试获取字幕").assertIsDisplayed()
        compose.onNodeWithTag("subtitle_asr_start_button").assertDoesNotExist()
        compose.onNodeWithTag("reader_subtitle_login_button").performClick()
        compose.onNodeWithText("重试获取字幕").assertDoesNotExist()
        compose.onNodeWithTag("reader_subtitle_login_button").assertTextEquals("重新获取").performClick()
        compose.onNodeWithText("正在加载字幕内容...").assertIsDisplayed()
        assertEquals(listOf("login", "retry"), actions)
    }

    @Test fun previewRestrictionPrecedesFetchFailureAndRecognition() {
        clip = clip.copy(subtitleFetchState = "error", noSubtitleReason = "bili-preview-only")
        showPanel()
        compose.onNodeWithText("当前视频仅可试看").assertIsDisplayed()
        compose.onNodeWithText("试看内容无法转写，请在 B 站取得完整播放权限后重试。").assertIsDisplayed()
        compose.onNodeWithTag("reader_subtitle_login_button").assertDoesNotExist()
        compose.onNodeWithTag("subtitle_asr_start_button").assertDoesNotExist()
        compose.onNodeWithText("重试获取字幕").performClick()
        compose.onNodeWithText("正在获取字幕").assertIsDisplayed()
        assertEquals(listOf("retry"), actions)
    }
}
