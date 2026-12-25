package com.biliscript.android

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.test.assertIsNotFocused
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInputSelection
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.text.TextRange
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.biliscript.android.model.ActiveTaskItem
import com.biliscript.android.model.ChatQuoteAttachment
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
        text = "请解释。",
        quote = ChatQuoteAttachment("字幕"),
        attachments = listOf(ChatTextAttachment("note", "笔记.txt", "text/plain", 3L, "词"))
    )
    private var draft by mutableStateOf(initial)
    private var conversation by mutableStateOf("first")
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
            BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                ChatPanel(
                    input = ChatPanelInput(
                        messages = emptyList(),
                        draft = draft,
                        onDraftChange = { draft = it },
                        activeChatTask = ActiveTaskItem("generating", "chat"),
                        onSendMessage = { error("语音输入不应自动发送") },
                        onCancelTask = { stopped = it == "generating" }
                    ),
                    dictationTarget = DictationTarget(host, conversation, microphone) { draft }
                )
            }
        }
        compose.onNodeWithTag("reader_chat_input").performTextInputSelection(TextRange(1, 3))
        compose.onNodeWithTag("chat_dictation_toggle").performClick()
        waitForText("同意并继续")
        assertEquals(0, captures)
        compose.onNodeWithText("同意并继续").performClick()
        waitForTag("chat_dictation_hold")
        return haptics
    }

    private fun waitForTag(tag: String) {
        compose.waitUntil(15_000) { compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty() }
    }

    private fun waitForText(text: String) {
        compose.waitUntil(15_000) { compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() }
    }

    private fun dictate() {
        compose.onNodeWithTag("chat_dictation_hold").performTouchInput { down(center) }
        compose.onNodeWithText("剩余 5 秒").assertExists()
        compose.onNodeWithTag("chat_dictation_hold").performTouchInput { up() }
    }

    @Test
    fun recordingAndCancelBoundaryEachGiveOneCue() {
        val haptics = open()
        val before = haptics.size
        val hold = compose.onNodeWithTag("chat_dictation_hold")
        hold.performTouchInput { down(center) }
        compose.onNodeWithText("剩余 5 秒").assertExists()
        hold.performTouchInput {
            moveBy(Offset(0f, -height * 2f))
            moveBy(Offset(0f, -height.toFloat()))
        }
        compose.onNodeWithText("松手取消").assertExists()
        hold.performTouchInput { moveTo(center) }
        compose.onNodeWithText("松手转写，上滑取消").assertExists()
        assertEquals(
            listOf(HapticFeedbackType.Confirm, HapticFeedbackType.GestureThresholdActivate, HapticFeedbackType.SegmentTick),
            haptics.drop(before)
        )
        hold.performTouchInput { cancel() }
    }

    @Test
    fun holdAndSlideCancelsThenDictationReplacesSelectionAndKeepsTheGeneratingTurn() {
        open()
        compose.onNodeWithTag("chat_dictation_hold").performTouchInput {
            down(center)
            moveBy(Offset(0f, -height * 2f))
            up()
        }
        compose.onNodeWithText("按住 说话").assertExists()
        assertTrue(server.uploads.isEmpty())
        dictate()
        waitForTag("reader_chat_input")
        compose.onNodeWithTag("reader_chat_input").assertIsNotFocused().assertTextContains("请语音片段 1。")
        assertEquals(initial.copy(text = "请语音片段 1。"), draft)
        compose.onNodeWithContentDescription("停止生成").performClick()
        assertTrue(stopped)
        compose.onNodeWithTag("chat_dictation_toggle").performClick()
        waitForTag("chat_dictation_hold")
        dictate()
        waitForTag("reader_chat_input")
        assertEquals(initial.copy(text = "请语音片段 1 语音片段 2。"), draft)
    }

    @Test
    fun reachingLimitWaitsForConfirmationAndRetryReusesRecording() {
        reachedLimit = true
        server.denyUpload = true
        open()
        compose.onNodeWithTag("chat_dictation_hold").performClick()
        waitForText("确认转写")
        assertTrue(server.uploads.isEmpty())
        compose.onNodeWithText("确认转写").performClick()
        waitForText("重试")
        assertEquals(initial, draft)
        server.denyUpload = false
        compose.onNodeWithText("重试").performClick()
        waitForTag("reader_chat_input")
        assertEquals(initial.copy(text = "请语音片段 1。"), draft)
        assertEquals(1, captures)
    }

    @Test
    fun switchingConversationsAbortsTheUploadAndKeepsTheDraft() {
        server.pauseHost = "api.groq.com"
        open()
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
