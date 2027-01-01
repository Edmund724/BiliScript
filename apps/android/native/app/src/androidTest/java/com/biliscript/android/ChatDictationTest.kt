package com.biliscript.android

import android.content.Context
import android.view.ViewConfiguration
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imePadding
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.assertIsNotFocused
import androidx.compose.ui.test.click
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextClearance
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.test.espresso.Espresso
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.biliscript.android.model.ActiveTaskItem
import com.biliscript.mobile.chat.ChatQuoteAttachment
import com.biliscript.android.model.ChatTextAttachment
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderThemeMode
import com.biliscript.android.ui.chat.ChatComposerDraft
import com.biliscript.android.ui.chat.ChatPanel
import com.biliscript.android.ui.chat.ChatPanelInput
import com.biliscript.android.ui.chat.DictationMicrophone
import com.biliscript.android.ui.chat.DictationTarget
import com.biliscript.android.ui.chat.RecordedSpeech
import com.biliscript.android.ui.theme.BiliScriptTheme
import java.security.KeyStore
import java.util.UUID
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ChatDictationTest {
    @get:Rule
    val compose = createComposeRule()

    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val database = "dictation-${UUID.randomUUID()}.db"
    private val server = AsrServer()
    private val host = ReaderHost(context, NativeStorage(context, database), NativeHttp(server.client))
    private val initial = ChatComposerDraft(
        quote = ChatQuoteAttachment("字幕"),
        attachments = listOf(ChatTextAttachment("note", "笔记.txt", "text/plain", 3L, "词"))
    )
    private var draft by mutableStateOf(initial)
    private var conversation by mutableStateOf("first")
    private lateinit var ime: WindowInsets
    private var expanded = false
    private var reachedLimit = false
    private var captures = 0
    private var stopped = false
    private val microphone = object : DictationMicrophone {
        override fun hasPermission(context: Context) = true
        override suspend fun record(
            context: Context,
            maxSeconds: Int,
            released: Deferred<Unit>,
            onFrame: (Int, Float) -> Unit
        ): RecordedSpeech {
            captures++
            onFrame(maxSeconds - 5, 0.75f)
            onFrame(maxSeconds - 5, 0.5f)
            if (!reachedLimit) released.await()
            return RecordedSpeech(ByteArray(32_000) { it.toByte() }, atLimit = reachedLimit)
        }
    }

    @After
    fun close() {
        runBlocking { host.close() }
        context.deleteDatabase(database)
        KeyStore.getInstance("AndroidKeyStore").apply {
            load(null)
            if (containsAlias(database)) deleteEntry(database)
        }
    }

    private fun open(): List<HapticFeedbackType> {
        runBlocking { host.configureAsr() }
        val haptics = compose.setContentRecordingHaptics {
            ime = WindowInsets.ime
            BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                ChatPanel(
                    input = ChatPanelInput(
                        messages = emptyList(),
                        onRequestFullSheet = { expanded = true },
                        draft = draft,
                        onDraftChange = { draft = it },
                        activeChatTask = ActiveTaskItem("generating", "chat"),
                        onSendMessage = { error("语音输入不应自动发送") },
                        onCancelTask = { stopped = it == "generating" }
                    ),
                    modifier = Modifier.imePadding(),
                    dictationTarget = DictationTarget(host, conversation, microphone) { draft }
                )
            }
        }
        compose.onNodeWithText("可按住 转文字").assertExists()
        compose.onNodeWithTag("chat_dictation_toggle").assertDoesNotExist()
        return haptics
    }

    private val input get() = compose.onNodeWithTag("reader_chat_input")
    private val bar get() = compose.onNodeWithTag("reader_chat_input_bar")

    private fun hold() {
        input.performTouchInput { down(center) }
        compose.mainClock.advanceTimeBy(ViewConfiguration.getLongPressTimeout().toLong() + 1)
    }

    private fun openAndAuthorizeHold(): List<HapticFeedbackType> {
        val haptics = open()
        hold()
        waitForText("同意并继续")
        bar.performTouchInput { up() }
        compose.onNodeWithText("同意并继续").performClick()
        waitForText("请再次按住输入框说话")
        assertEquals(0, captures)
        assertTrue(!expanded)
        return haptics
    }

    private fun openAndAuthorizeTap() {
        open()
        input.performTouchInput { click() }
        waitForTag("chat_dictation_toggle")
        input.assertIsFocused()
        assertTrue(expanded)
        compose.onNodeWithTag("chat_dictation_toggle").performTouchInput { click() }
        waitForText("同意并继续")
        compose.onNodeWithText("同意并继续").performClick()
        waitForText("请再次点麦克风说话")
        assertEquals(0, captures)
    }

    private fun waitForTag(tag: String) {
        compose.waitUntil(15_000) { compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty() }
    }

    private fun waitForText(text: String) {
        compose.waitUntil(15_000) { compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() }
    }

    private fun dictate() {
        hold()
        waitForText("剩余 5 秒")
        bar.performTouchInput { up() }
    }

    @Test
    fun cancellingBeforeLongPressRestoresInputWithoutRecording() {
        val haptics = open()
        input.assertPressTintAndCancel(x = 0.85f, y = 0.5f)
        input.assertIsNotFocused()
        assertTrue(haptics.isEmpty())
        assertEquals(0, captures)
        assertTrue(!expanded)
    }

    @Test
    fun holdAndSlideCancelsThenReleaseFillsDraftWithoutOpeningKeyboard() {
        val haptics = openAndAuthorizeHold()
        val before = haptics.size
        hold()
        waitForText("剩余 5 秒")
        bar.performTouchInput { moveBy(Offset(0f, -height.toFloat())) }
        compose.onNodeWithText("松手取消").assertExists()
        bar.performTouchInput { moveBy(Offset(0f, height.toFloat())) }
        compose.onNodeWithText("松手转写，上滑取消").assertExists()
        assertEquals(
            listOf(HapticFeedbackType.Confirm, HapticFeedbackType.GestureThresholdActivate, HapticFeedbackType.SegmentTick),
            haptics.drop(before)
        )
        bar.performTouchInput {
            moveBy(Offset(0f, -height.toFloat()))
            up()
        }
        compose.onNodeWithText("可按住 转文字").assertExists()
        assertTrue(server.uploads.isEmpty())
        dictate()
        waitForText("语音片段 1")
        input.assertIsNotFocused().assertTextContains("语音片段 1")
        assertEquals(0, ime.getBottom(compose.density))
        assertTrue(!expanded)
        assertEquals(initial.copy(text = "语音片段 1"), draft)
        compose.onNodeWithContentDescription("停止生成").performClick()
        assertTrue(stopped)
    }

    @Test
    fun tappingMicrophoneKeepsKeyboardAndStopsWithoutCancelOrSend() {
        openAndAuthorizeTap()
        compose.onNodeWithTag("chat_dictation_toggle").performTouchInput { click() }
        waitForText("剩余 5 秒")
        compose.onNodeWithContentDescription("取消语音输入").assertDoesNotExist()
        assertTrue(ime.getBottom(compose.density) > 0)
        compose.onNodeWithContentDescription("停止录音并转写").performTouchInput { click() }
        waitForText("语音片段 1")
        input.assertIsFocused()
        assertTrue(ime.getBottom(compose.density) > 0)
        compose.onNodeWithTag("chat_dictation_toggle").assertDoesNotExist()
        input.performTextInput("补充")
        input.assertTextContains("语音片段 1补充")
        assertEquals(initial.copy(text = "语音片段 1补充"), draft)
    }

    @Test
    fun backHidesKeyboardWithoutStoppingTapRecording() {
        openAndAuthorizeTap()
        compose.onNodeWithTag("chat_dictation_toggle").performClick()
        waitForText("剩余 5 秒")
        compose.onNodeWithTag("reader_chat_input", useUnmergedTree = true).performTextInput("录音中")
        assertEquals(initial, draft)
        Espresso.pressBack()
        compose.waitUntil(5_000) { ime.getBottom(compose.density) == 0 }
        compose.onNodeWithContentDescription("停止录音并转写").performTouchInput { click() }
        waitForText("语音片段 1")
        assertEquals(0, ime.getBottom(compose.density))
    }

    @Test
    fun typingAfterConsentRestoresNormalPlaceholderAndMicrophoneOnlyWhenEmpty() {
        openAndAuthorizeTap()
        input.performTextInput("文字")
        compose.onNodeWithTag("chat_dictation_toggle").assertDoesNotExist()
        input.performTextClearance()
        compose.onNodeWithText("问问这个视频").assertExists()
        compose.onNodeWithTag("chat_dictation_toggle").assertExists()
        Espresso.pressBack()
        waitForText("可按住 转文字")
        compose.onNodeWithTag("chat_dictation_toggle").assertDoesNotExist()
        assertEquals(0, captures)
    }

    @Test
    fun tapAtLimitTranscribesWithoutConfirmation() {
        reachedLimit = true
        openAndAuthorizeTap()
        compose.onNodeWithTag("chat_dictation_toggle").performClick()
        waitForText("语音片段 1")
        assertEquals(initial.copy(text = "语音片段 1"), draft)
    }

    @Test
    fun holdAtLimitWaitsForConfirmationAndRetryReusesRecording() {
        reachedLimit = true
        server.denyUpload = true
        openAndAuthorizeHold()
        hold()
        waitForText("确认转写")
        bar.performTouchInput { up() }
        assertTrue(server.uploads.isEmpty())
        compose.onNodeWithText("确认转写").performClick()
        waitForText("重试")
        assertEquals(initial, draft)
        server.denyUpload = false
        compose.onNodeWithText("重试").performClick()
        waitForText("语音片段 1")
        assertEquals(initial.copy(text = "语音片段 1"), draft)
        assertEquals(1, captures)
    }

    @Test
    fun switchingConversationsAbortsTheUploadAndKeepsTheDraft() {
        server.pauseHost = "api.groq.com"
        openAndAuthorizeHold()
        dictate()
        waitForText("正在转写")
        compose.waitUntil(15_000) { server.paused.isCompleted }
        val call = runBlocking { server.paused.await() }
        compose.runOnIdle { conversation = "next" }
        waitForTag("reader_chat_input")
        compose.waitUntil(15_000) { call.isCanceled() }
        assertEquals(initial, draft)
    }
}
