package com.biliscript.reader

import androidx.compose.runtime.*
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.LocalViewConfiguration
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import com.biliscript.mobile.chat.ChatComposerDraft
import com.biliscript.mobile.chat.ChatComposerCard
import com.biliscript.mobile.chat.ChatComposerEditor
import com.biliscript.mobile.chat.ChatDictation
import com.biliscript.mobile.chat.DictationHost
import com.biliscript.mobile.chat.DictationNotice
import com.biliscript.mobile.chat.DictationPlatform
import com.biliscript.mobile.chat.DictationState
import com.biliscript.mobile.chat.MobileChat
import com.biliscript.mobile.chat.RecordedSpeech
import com.biliscript.mobile.chat.chatSendKeys
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.theme.ReaderThemeMode
import com.biliscript.mobile.theme.rememberBoundTextFieldState
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Deferred
import org.junit.Assert.*
import org.junit.Test

private class DictationDevice : DictationHost {
    var confirmed = true
    var permission = true
    var atLimit = false
    var nextFailure: String? = null
    var response: Deferred<String> = CompletableDeferred("听写片段")
    val submitted = mutableListOf<ByteArray>()
    var recordings = 0
    var cancelled = 0
    val pcm = byteArrayOf(1, 0, 2, 0)

    override suspend fun prepare() = DictationPlatform("service", 8, "录音将发送给测试服务。", confirmed)
    override suspend fun confirm(key: String) {
        check(key == "service")
        confirmed = true
    }
    override fun hasPermission() = permission
    override suspend fun record(
        maxSeconds: Int, released: Deferred<Unit>, onFrame: (Int, Float) -> Unit
    ): RecordedSpeech {
        check(permission && confirmed)
        recordings++
        onFrame(3, 0.45f)
        if (!atLimit) {
            try {
                released.await()
            } finally {
                if (!released.isCompleted) cancelled++
            }
        }
        return RecordedSpeech(pcm, atLimit)
    }

    override suspend fun transcribe(key: String, pcm: ByteArray): String {
        check(key == "service")
        submitted.add(pcm)
        nextFailure?.let {
            nextFailure = null
            throw DictationNotice(it)
        }
        return response.await()
    }
}

private class DictationPage {
    val device = DictationDevice()
    var draft by mutableStateOf("")
    lateinit var voice: ChatDictation
    var longPressMillis = 0L

    @Composable
    fun Show(keyboard: Boolean = false) {
        val scope = rememberCoroutineScope()
        voice = remember { ChatDictation(scope, device, { draft }, { draft = it }) }
        longPressMillis = LocalViewConfiguration.current.longPressTimeoutMillis
        SampleTheme(ReaderThemeMode.LIGHT) {
            if (keyboard) {
                ChatComposerCard {
                    ChatComposerEditor(
                        editor = rememberBoundTextFieldState(draft) { draft = it },
                        placeholder = "输入问题", voice = voice, imeVisible = true, inputTag = "question",
                        sendKeys = chatSendKeys(true) { error("不能自动发送听写") }
                    )
                }
            } else {
                MobileChat(
                    turns = emptyList(), busy = false, draft = ChatComposerDraft(draft), error = null, conversationKey = "voice",
                    onDraft = { draft = it.text },
                    onSubmit = { error("不能自动发送听写") }, onEdit = { _, _ -> error("没有消息") },
                    onRetry = { error("没有消息") }, onStop = { error("没有生成任务") }, voice = voice
                )
            }
        }
    }
}

@OptIn(ExperimentalTestApi::class)
class DictationComposerTest {
    private fun ComposeUiTest.hold(page: DictationPage) {
        onNodeWithTag("question").performTouchInput { down(center) }
        mainClock.advanceTimeBy(page.longPressMillis + 1)
    }

    private fun ComposeUiTest.waitForText(text: String) {
        waitUntil(timeoutMillis = 15000) { onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() }
    }

    @Test fun authorizationDoesNotStartRecordingAndDraggingUpDiscardsBeforeUploading() {
        runDesktopComposeUiTest(width = 390, height = 760) {
            val page = DictationPage().apply {
                device.confirmed = false
                device.permission = false
            }
            setContent { page.Show() }
            hold(page)
            waitForText("同意并继续")
            val bar = onNodeWithTag("reader_chat_input_bar")
            bar.performTouchInput { up() }
            onNodeWithText("录音将发送给测试服务。").assertIsDisplayed()
            onNodeWithText("同意并继续").performClick()
            runOnIdle {
                assertSame(DictationState.Permission, page.voice.state)
                page.device.permission = true
                page.voice.permissionResult(true)
                assertEquals(0, page.device.recordings)
            }
            waitForText("请再次按住输入框说话")
            hold(page)
            waitForText("剩余 5 秒")
            bar.performTouchInput { moveBy(Offset(0f, -height.toFloat())) }
            onNodeWithText("松手取消").assertIsDisplayed()
            bar.performTouchInput { up() }
            waitForText("可按住 转文字")
            runOnIdle {
                assertEquals(1, page.device.cancelled)
                assertTrue(page.device.submitted.isEmpty())
            }
            hold(page)
            waitForText("松手转写，上滑取消")
            bar.performTouchInput { up() }
            waitForText("听写片段")
            onNodeWithTag("question").assertTextContains("听写片段")
            onNodeWithTag("send").assertIsEnabled()
            runOnIdle {
                assertEquals(2, page.device.recordings)
                assertSame(page.device.pcm, page.device.submitted.single())
            }
        }
    }

    @Test fun timeLimitAndFailureBothRequireExplicitActionAndUseTheSameRecording() {
        runDesktopComposeUiTest(width = 390, height = 750) {
            val page = DictationPage().apply {
                device.atLimit = true
                device.nextFailure = "服务暂时不可用"
            }
            setContent { page.Show() }
            hold(page)
            waitForText("确认转写")
            onNodeWithTag("reader_chat_input_bar").performTouchInput { up() }
            runOnIdle { assertTrue(page.device.submitted.isEmpty()) }
            onNodeWithText("确认转写").performClick()
            waitForText("服务暂时不可用")
            runOnIdle { assertSame(page.device.pcm, page.device.submitted.single()) }
            onNodeWithText("重试").performClick()
            waitForText("听写片段")
            runOnIdle {
                assertEquals(1, page.device.recordings)
                assertEquals(2, page.device.submitted.size)
                assertSame(page.device.pcm, page.device.submitted.last())
            }
        }
    }

    @Test fun tappingTheMicrophoneHidesCancelAndALateResultCannotOverwriteNewText() {
        runDesktopComposeUiTest(width = 320, height = 620) {
            val pending = CompletableDeferred<String>()
            val page = DictationPage().apply { device.response = pending }
            setContent { page.Show(keyboard = true) }
            onNodeWithTag("chat_dictation_toggle").performClick()
            waitForText("剩余 5 秒")
            onNodeWithTag("chat_dictation_cancel").assertDoesNotExist()
            onNodeWithContentDescription("停止录音并转写").performClick()
            waitForText("正在转写")
            runOnIdle {
                page.draft = "保留此草稿"
                pending.complete("迟到的识别结果")
            }
            waitForText("保留此草稿")
            onNodeWithTag("chat_dictation_toggle").assertDoesNotExist()
            runOnIdle {
                assertEquals("保留此草稿", page.draft)
                assertSame(DictationState.Text, page.voice.state)
            }
        }
    }
}
