package com.biliscript.reader

import androidx.compose.runtime.*
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import com.biliscript.mobile.chat.ChatComposerDraft
import com.biliscript.mobile.chat.ChatDictation
import com.biliscript.mobile.chat.DictationHost
import com.biliscript.mobile.chat.DictationPlatform
import com.biliscript.mobile.chat.MobileChat
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.theme.ReaderThemeMode
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.flow.MutableSharedFlow
import org.junit.Assert.*
import org.junit.Test

private class TestSpeech(allowed: Boolean = true) : ReaderSpeech {
    val foreground = mutableStateOf(true)
    val started = mutableListOf<Pair<String, String>>()
    val completed = MutableSharedFlow<Pair<Int, Turn>>(extraBufferCapacity = 1)
    override val automatic = if (allowed) AutomaticSpeech(this, mutableStateOf(false)) { foreground } else null
    override var active by mutableStateOf<String?>(null)
    override fun play(id: String, text: String) {
        started.add(id to text)
        active = id
    }
    override fun stop() { active = null }

    @Composable
    fun Chat() {
        AutoReadReplies(this, completed, null)
        MobileChat(
            turns = listOf(Turn("原有问题", answer = "原有回复")), busy = false,
            draft = ChatComposerDraft(), error = null, conversationKey = "speech", onDraft = { error("不应编辑草稿") },
            onSubmit = { error("不应发送") },
            onEdit = { _, _ -> error("不应编辑") }, onStop = { error("没有任务") }, onRetry = { error("不应重试") },
            activeSpeechId = active, onRead = this::toggle, autoReadMenu = autoReadMenu()
        )
    }
}

private object AwaitingConsent : DictationHost {
    override suspend fun prepare() = DictationPlatform("dictation", 30, "等候授权", false)
    override suspend fun confirm(key: String) = error("没有确认上传")
    override fun hasPermission() = false
    override suspend fun record(maxSeconds: Int, released: Deferred<Unit>, onFrame: (Int, Float) -> Unit) =
        error("不能访问真实麦克风")
    override suspend fun transcribe(key: String, pcm: ByteArray) = error("不应上传")
}

@OptIn(ExperimentalTestApi::class)
class AutomaticSpeechTest {
    @Test fun onlyForegroundCompletionsAfterTheUserOptsInAreRead() {
        runDesktopComposeUiTest(width = 390, height = 740) {
            val speech = TestSpeech()
            setContent { SampleTheme(ReaderThemeMode.LIGHT) { speech.Chat() } }
            runOnIdle { assertTrue(speech.completed.tryEmit(0 to Turn("问题", answer = "尚未开启"))) }
            onNodeWithTag("chat_tools_button").performClick()
            onNodeWithTag("chat_auto_read").assertIsDisplayed().performClick()
            runOnIdle {
                assertTrue(speech.started.isEmpty())
                assertTrue(speech.completed.tryEmit(1 to Turn("问题", answer = "已终止", stopped = true)))
            }
            runOnIdle {
                assertTrue(speech.started.isEmpty())
                assertTrue(speech.completed.tryEmit(2 to Turn("问题", answer = "<think>想法</think>**正文** [3] 00:45")))
            }
            runOnIdle {
                assertEquals("answer-2" to "正文", speech.started.single())
                speech.foreground.value = false
            }
            runOnIdle {
                assertNull(speech.active)
                assertTrue(speech.completed.tryEmit(3 to Turn("问题", answer = "后台完成")))
            }
            runOnIdle { speech.foreground.value = true }
            runOnIdle {
                assertEquals(1, speech.started.size)
                assertTrue(speech.completed.tryEmit(4 to Turn("问题", answer = "再次前台")))
            }
            runOnIdle { assertEquals("answer-4", speech.active) }
            onNodeWithTag("chat_auto_read").performClick()
            runOnIdle { assertNull(speech.active) }
        }
    }

    @Test fun manualReadingAndDictationTakePriorityAndOldEventsAreNotReplayed() {
        runDesktopComposeUiTest(width = 390, height = 740) {
            val speech = TestSpeech()
            lateinit var voice: ChatDictation
            setContent {
                val scope = rememberCoroutineScope()
                voice = remember { ChatDictation(scope, AwaitingConsent, { "" }) { error("不应回填") } }
                AutoReadReplies(speech, speech.completed, voice)
            }
            runOnIdle {
                checkNotNull(speech.automatic).toggle()
                speech.toggle("quote", "选段")
            }
            runOnIdle { assertTrue(speech.completed.tryEmit(1 to Turn("问题", answer = "手动朗读期间"))) }
            runOnIdle {
                assertEquals("quote", speech.active)
                speech.stop()
                voice.start(byTap = true) { error("未授权") }
            }
            runOnIdle {
                assertTrue(voice.active)
                assertTrue(speech.completed.tryEmit(2 to Turn("问题", answer = "听写期间")))
            }
            runOnIdle { voice.cancel() }
            runOnIdle {
                assertEquals("quote" to "选段", speech.started.single())
                assertNull(speech.active)
            }
        }
    }

    @Test fun manualOnlyHostsDoNotOfferAnAutomaticReadingMenu() {
        runDesktopComposeUiTest(width = 320, height = 640) {
            val speech = TestSpeech(allowed = false)
            setContent { SampleTheme(ReaderThemeMode.DARK) { speech.Chat() } }
            onNodeWithTag("chat_tools_button").assertDoesNotExist()
        }
    }
}
