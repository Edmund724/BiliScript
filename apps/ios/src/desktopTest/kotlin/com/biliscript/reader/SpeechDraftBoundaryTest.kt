package com.biliscript.reader

import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.settings.SpeechEditorOptions
import com.biliscript.mobile.settings.SpeechForm
import com.biliscript.mobile.settings.SpeechPlatformEditor
import com.biliscript.mobile.theme.ReaderThemeMode
import com.biliscript.mobile.theme.biliVerticalScroll
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class SpeechDraftBoundaryTest {
    private val custom = "自定义（OpenAI 兼容）"
    private val first = "https://first.test/v1/audio/speech"
    private val second = "https://second.test/v1/audio/speech"

    private class Audio(private val reader: CoreReader) : ReaderSpeech {
        var saved = buildJsonObject {}
        override var active by mutableStateOf<String?>(null)
        var previewKey: String? = null
        var address: String? = null

        suspend fun update(edit: JsonObject, key: String): JsonObject {
            val result = SpeechService(SpeechSnapshot(saved), edit, key).settings(reader)
            result.saved?.let { saved = it }
            return result.view
        }

        fun preview(edit: JsonObject, key: String) {
            address = edit.getValue("provider").jsonObject.string("baseUrl")
            previewKey = key
            active = "draft"
        }

        override fun play(id: String, text: String) = error("只试听草稿")
        override fun stop() { active = null }
    }

    private fun editor(name: String, verify: ComposeUiTest.(Audio) -> Unit) {
        DesktopSession {}.use { session ->
            val audio = Audio(session.reader)
            runDesktopComposeUiTest(width = 360, height = 740) {
                setContent {
                    SampleTheme(ReaderThemeMode.LIGHT) {
                        Column(Modifier.biliVerticalScroll()) {
                            AppleSpeechPreferences(audio::update, audio, audio::preview, "") { _, _ -> }
                        }
                    }
                }
                waitUntil(timeoutMillis = 10_000) { onAllNodesWithTag("tts_add").fetchSemanticsNodes().isNotEmpty() }
                onNodeWithTag("tts_add").performClick()
                onNode(hasScrollAction() and hasAnyAncestor(isDialog())).performScrollToNode(hasText(name))
                onNodeWithText(name).performClick()
                verify(audio)
            }
        }
    }

    private fun ComposeUiTest.address(value: String) {
        onNodeWithTag("tts_url").performScrollTo().performTextReplacement(value)
    }

    private fun ComposeUiTest.typeKey() {
        onNodeWithTag("tts_key").performScrollTo().performTextInput("local-draft")
    }

    private fun ComposeUiTest.preview() {
        onNodeWithTag("tts_editor_preview").performScrollTo().performClick()
    }

    private fun ComposeUiTest.save() {
        onNodeWithTag("tts_save").performClick()
        waitUntil(timeoutMillis = 10_000) { onAllNodesWithTag("tts_save").fetchSemanticsNodes().isEmpty() }
    }

    private fun switchAccount(id: String, kind: String) {
        runDesktopComposeUiTest(width = 320, height = 640) {
            var options by mutableStateOf(SpeechEditorOptions("first", "azure", "测试配额", emptyList(), null, ""))
            var playing by mutableStateOf(false)
            var submitted: String? = null
            setContent {
                SampleTheme(ReaderThemeMode.DARK) {
                    SpeechPlatformEditor(
                        options = options, initial = SpeechForm("测试账号", "eastasia", "neural", "zh-CN-XiaoxiaoNeural"),
                        busy = false, error = "", previewing = playing, previewError = "",
                        onOpenKeyPage = {}, onPreview = { _, _ -> playing = true }, onStopPreview = { playing = false },
                        onSave = { _, value -> submitted = value }, onDelete = {}, onClose = {}
                    )
                }
            }
            typeKey()
            preview()
            runOnIdle {
                assertTrue(playing)
                options = options.copy(id = id, kind = kind)
            }
            runOnIdle { assertFalse(playing) }
            onNodeWithText("已清除未保存的密钥", substring = true).assertExists()
            onNodeWithTag("tts_save").performClick()
            runOnIdle { assertTrue(submitted == "") }
        }
    }

    @Test fun sameAddressAndDifferentAccountStopThePreviousPreview() = switchAccount("second", "azure")
    @Test fun sameAddressAndDifferentServiceNeverInheritTheKey() = switchAccount("first", "sambert")

    @Test fun changingAddressStopsThePreviewAndDoesNotForwardThePendingKey() {
        editor(custom) { audio ->
            address(first)
            typeKey()
            preview()
            runOnIdle { assertTrue(audio.previewKey == "local-draft") }
            address(second)
            runOnIdle {
                assertNull(audio.active)
                assertTrue(audio.saved.isEmpty())
            }
            onNodeWithText("已清除未保存的密钥", substring = true).assertExists()
            preview()
            runOnIdle {
                assertEquals(second, audio.address)
                assertTrue(audio.previewKey == "")
            }
        }
    }

    @Test fun savingAfterMovingToADifferentPathNeverBindsThePreviousInput() {
        editor(custom) { audio ->
            address(first)
            onNodeWithTag("tts_model").performScrollTo().performTextReplacement("custom-tts")
            typeKey()
            address(first + "/other")
            save()
            runOnIdle {
                assertTrue(audio.saved.getValue("keys").jsonObject.isEmpty())
                assertEquals(first + "/other", audio.saved.getValue("providers").jsonArray.single().jsonObject.string("baseUrl"))
            }
        }
    }

    @Test fun returningToTheSavedEndpointKeepsOnlyItsOriginalKey() {
        editor(custom) { audio ->
            address(first)
            onNodeWithTag("tts_model").performScrollTo().performTextReplacement("custom-tts")
            typeKey()
            save()
            val original = runOnIdle { audio.saved }
            val id = original.getValue("providers").jsonArray.single().jsonObject.string("id")
            onNodeWithTag("tts_row_$id").performScrollTo().performClick()
            onNodeWithTag("tts_key").performScrollTo().performTextInput("unsaved")
            address(second)
            address(first)
            save()
            runOnIdle { assertTrue(original == audio.saved) }
        }
    }

    @Test fun ordinaryEditsAndWhitespaceKeepTheSameCredential() {
        editor(custom) { audio ->
            address(first)
            typeKey()
            address(" $first ")
            onNodeWithTag("tts_name").performScrollTo().performTextReplacement("测试语音")
            onNodeWithTag("tts_model").performScrollTo().performTextReplacement("model")
            onNodeWithTag("tts_custom_voice").performScrollTo().performTextReplacement("voice")
            preview()
            runOnIdle {
                assertTrue(audio.previewKey == "local-draft")
                assertEquals(first, audio.address)
            }
            save()
            runOnIdle {
                assertTrue(audio.saved.getValue("keys").jsonObject.values.single().jsonPrimitive.content == "local-draft")
                val provider = audio.saved.getValue("providers").jsonArray.single().jsonObject
                assertEquals("测试语音", provider.string("name"))
                assertEquals("model", provider.string("model"))
                assertEquals("voice", provider.string("voice"))
            }
        }
    }

    @Test fun changingAzureVoiceKeepsTheKeyButChangingItsRegionDropsIt() {
        editor("Azure Speech") { audio ->
            typeKey()
            onNodeWithText("zh-CN-XiaoxiaoNeural").performScrollTo().performClick()
            onNodeWithText("zh-CN-YunxiNeural").performScrollTo().performClick()
            preview()
            runOnIdle { assertTrue(audio.previewKey == "local-draft") }
            address("westus")
            runOnIdle { assertNull(audio.active) }
            preview()
            runOnIdle { assertTrue(audio.previewKey == "") }
        }
    }

    @Test fun changingSambertWorkspaceClearsOnlyTheUnsavedKey() {
        editor("阿里云百炼 Sambert") { audio ->
            typeKey()
            address("second")
            preview()
            runOnIdle { assertTrue(audio.previewKey == "") }
            preview()
            onNodeWithTag("tts_key").performScrollTo().performTextInput("current-draft")
            preview()
            runOnIdle {
                assertTrue(audio.previewKey == "current-draft")
                assertTrue(audio.saved.isEmpty())
            }
        }
    }
}
