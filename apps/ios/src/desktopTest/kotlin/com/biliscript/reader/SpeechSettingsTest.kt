package com.biliscript.reader

import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.settings.SPEECH_PREVIEW_TEXT
import com.biliscript.mobile.settings.SettingsOption
import com.biliscript.mobile.settings.SystemVoicePicker
import com.biliscript.mobile.theme.ReaderThemeMode
import com.biliscript.mobile.theme.biliVerticalScroll
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

private class OfflineSpeech(
    private val reader: CoreReader, private val scope: CoroutineScope
) : ReaderSpeech {
    private val empty = buildJsonObject {}
    private var playback: Job? = null
    var saved = empty
    val consent = SpeechConsent()
    override var active by mutableStateOf<String?>(null)
        private set

    suspend fun settings(edit: JsonObject, key: String): JsonObject {
        val result = SpeechService(SpeechSnapshot(saved), edit, key).settings(reader)
        result.saved?.let { saved = it }
        return result.view
    }

    override fun play(id: String, text: String) = start(id, text, empty, "")
    fun preview(edit: JsonObject, key: String) = start("draft", SPEECH_PREVIEW_TEXT, edit, key)

    private fun start(id: String, text: String, edit: JsonObject, key: String) {
        active = id
        playback = scope.launch {
            val service = SpeechService(SpeechSnapshot(saved), edit, key)
            service.play(reader, text, consent::confirm, { active == id }) { error("已取消试听") }
            active = null
        }
    }

    override fun stop() {
        playback?.cancel()
        consent.cancel()
        active = null
    }
}

@OptIn(ExperimentalTestApi::class)
class SpeechSettingsTest {
    @Test fun previewNeedsConsentAndEditingOrDeletingChangesTheActivePlatform() {
        DesktopSession {}.use { session ->
            runDesktopComposeUiTest(width = 360, height = 740) {
                lateinit var audio: OfflineSpeech
                setContent {
                    val scope = rememberCoroutineScope()
                    audio = remember { OfflineSpeech(session.reader, scope) }
                    SampleTheme(ReaderThemeMode.DARK) {
                        Column(Modifier.biliVerticalScroll()) {
                            AppleSpeechPreferences(audio::settings, audio, audio::preview, "") { selected, change ->
                                SystemVoicePicker(
                                    selected, listOf(SettingsOption("", "自动识别语言")), false, null, change
                                )
                            }
                        }
                        audio.consent.Dialogs()
                    }
                }

                fun awaitTag(id: String) = waitUntil(timeoutMillis = 10_000L) {
                    onAllNodesWithTag(id, useUnmergedTree = true).fetchSemanticsNodes().size == 1
                }
                awaitTag("tts_add")
                onNodeWithTag("tts_add").performClick()
                onNode(hasScrollAction() and hasAnyAncestor(isDialog())).performScrollToNode(hasText("自定义（OpenAI 兼容）"))
                onNodeWithText("自定义（OpenAI 兼容）").performClick()
                onNodeWithTag("tts_name").performTextReplacement("测试语音")
                onNodeWithTag("tts_url").performTextReplacement("https://speech.test/v1/audio/speech")
                onNodeWithTag("tts_model").performScrollTo().performTextReplacement("custom-tts")
                onNodeWithTag("tts_key").performScrollTo().performTextInput("sample-key")
                onNodeWithTag("tts_editor_preview").performScrollTo().performClick()
                awaitTag("tts_upload_confirm")
                onNode(hasText("https://speech.test/v1/audio/speech", substring = true) and
                    hasAnyAncestor(hasTestTag("tts_decision"))).assertExists()
                onNode(hasText("取消") and hasAnyAncestor(hasTestTag("tts_decision"))).performClick()
                runOnIdle { assertTrue(audio.saved.isEmpty()) }
                onNodeWithTag("tts_save").performClick()
                waitUntil(timeoutMillis = 10_000L) { onAllNodesWithTag("tts_save").fetchSemanticsNodes().isEmpty() }
                val id = runOnIdle { audio.saved.getValue("providers").jsonArray.single().jsonObject.string("id") }
                onNodeWithTag("tts_row_$id").assertTextContains("已配置密钥", substring = true)
                onNodeWithTag("tts_active").performScrollTo().performClick()
                onNode(hasText("测试语音") and hasAnyAncestor(isDialog())).performClick()
                awaitTag("tts_active_badge_$id")
                onNodeWithTag("tts_preview").performScrollTo().assertTextContains("每次云端朗读", substring = true)
                    .performClick()
                awaitTag("tts_upload_confirm")
                runOnIdle { audio.stop() }
                onNodeWithTag("tts_decision").assertDoesNotExist()
                onNodeWithTag("tts_row_$id").performScrollTo().performClick()
                onNodeWithText("删除平台").performScrollTo().performClick()
                onNodeWithText("删除").performClick()
                awaitTag("tts_voice")
                runOnIdle {
                    assertTrue(audio.saved.getValue("providers").jsonArray.isEmpty())
                    assertTrue(audio.saved.getValue("keys").jsonObject.isEmpty())
                    assertEquals("", audio.saved.string("activeId"))
                }
            }
        }
    }
}
