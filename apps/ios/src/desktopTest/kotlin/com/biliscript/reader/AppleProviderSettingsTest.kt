package com.biliscript.reader

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toAwtImage
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.settings.ProviderFamily
import com.biliscript.mobile.theme.*
import java.io.File
import javax.imageio.ImageIO
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class AppleProviderSettingsTest {
    private fun speech(id: String, key: String) = ChatModel(
        "https://$id.test/v1", "whisper-1", key, false, id, "语音 " + id.uppercase(), "custom",
        "openai-transcriptions", listOf("whisper-1"), true, true
    )
    private val first = speech("a", "device-first")
    private val second = speech("b", "device-second")
    private val speechRecords = SavedModels(listOf(first, second), 1)
    private val deepSeek = ChatModel(
        DEEPSEEK_BASE, "chat", "device-reference", false, "deepseek", "DeepSeek", "deepseek", "openai",
        listOf("chat"), true, true
    )

    private class UploadPrompt(val original: SavedModels) {
        val vault = EditorDevice(original)
        var open by mutableStateOf(true)
        var result: ChatModel? = null
        var rejected = false

        @Composable
        fun Content() {
            if (open) TranscriptionConsent(
                original, 0, vault, onClose = { open = false },
                onConfirmed = { result = it }, onStale = { rejected = true }
            )
        }
    }

    private class Page(reader: CoreReader, family: ProviderFamily, records: SavedModels) {
        val vault = EditorDevice(records)
        val catalog = runBlocking { reader.readModelCatalog(family) }
        var updates = 0
        val state = ProviderPanelState(family, vault, records, catalog) { updates++ }
        var language by mutableStateOf("auto")

        @Composable
        fun Content(reader: CoreReader) {
            val selection = state.editor
            if (selection == null) {
                Column(Modifier.biliVerticalScroll().padding(BiliScriptTheme.pageGutter)) {
                    ProviderPanel(state, language) { language = it }
                }
            } else {
                AppleProviderForm(
                    selection.saved, selection.position, catalog, selection.vault, reader, false, { selection.close(false) },
                    { selection.close(true) }, { true }, { _, _, _ -> error("未获上传或试连授权") },
                    family = selection.target.family, references = selection.saved.references, initialPresetId = selection.presetId,
                    preserveSelection = true
                )
            }
        }
    }

    @Test fun narrowAiSettingsKeepExistingKeysAndOpenTheConfiguredEditor() {
        DesktopSession { yield() }.use { host ->
            val initial = ChatModel("https://service.test/v1", "reader", "fixture-key")
            val page = Page(host.reader, ProviderFamily.AI, SavedModels(listOf(initial), 0))
            runDesktopComposeUiTest(width = 320, height = 640) {
                setContent {
                    SampleTheme(ReaderThemeMode.DARK, ReaderPalette.EDITORIAL) { page.Content(host.reader) }
                }
                onNodeWithTag("settings_cost_guard_toggle").performScrollTo().assertIsOff().performClick()
                onNodeWithTag("settings_cost_guard_toggle").assertIsOn()
                onNodeWithTag("provider_row_ai_ios-model").performScrollTo().performClick()
                onNodeWithText("编辑 AI 平台").assertIsDisplayed()
                onNodeWithTag("provider_field_id").performScrollTo().assertIsNotEnabled()
                onNodeWithTag("model-cost-guard").performScrollTo().assertIsOn()
                onNodeWithTag("provider_editor_back").performClick()
                onNodeWithTag("provider_add_ai").performScrollTo().performClick()
                onNodeWithText("添加 AI 平台").assertIsDisplayed()
                onNodeWithTag("provider_editor_back").performClick()
                runOnIdle {
                    assertEquals(1, page.updates)
                    val model = checkNotNull(page.state.saved.current)
                    assertTrue(model.apiKey == initial.apiKey)
                    assertTrue(model.enableCostGuard)
                    assertEquals("reader", model.name)
                }
            }
        }
    }

    @Test fun globalGuardCanBeEnabledBeforeAddingAModelAndExplicitlyTurnedOff() {
        DesktopSession { yield() }.use { host ->
            val page = Page(host.reader, ProviderFamily.AI, SavedModels(emptyList(), -1))
            runDesktopComposeUiTest(width = 320, height = 640) {
                setContent {
                    SampleTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) { page.Content(host.reader) }
                }
                val setting = onNodeWithTag("settings_cost_guard_toggle")
                setting.performScrollTo().assertIsOff().assertIsEnabled().performClick().assertIsOn()
                onNodeWithTag("provider_add_ai").performScrollTo().performClick()
                onNodeWithText("添加 AI 平台").assertIsDisplayed()
                onNodeWithTag("model-cost-guard").performScrollTo().assertIsOn()
                onNodeWithTag("provider_editor_back").performClick()
                setting.performScrollTo().assertIsOn().performClick().assertIsOff()
                runOnIdle {
                    assertNull(page.state.saved.current)
                    assertTrue(page.state.saved.items.isEmpty())
                    assertEquals(2, page.updates)
                }
            }
        }
    }

    @Test fun editingOrDisablingAnotherAiProviderKeepsTheChosenModel() {
        DesktopSession { yield() }.use { host ->
            val selected = ChatModel("https://chosen.test/v1", "reader", "first-key", true)
            val other = ChatModel(
                "https://other.test/v1", "draft", "second-key", true, "other", "备用", "custom", "openai",
                listOf("draft"), true, true
            )
            val page = Page(host.reader, ProviderFamily.AI, SavedModels(listOf(selected, other), 0))
            runDesktopComposeUiTest(width = 320, height = 570) {
                setContent { SampleTheme(ReaderThemeMode.LIGHT) { page.Content(host.reader) } }
                val row = onNodeWithTag("provider_row_ai_other")
                row.performScrollTo().performClick()
                onNodeWithTag("provider_field_name").performScrollTo().performTextReplacement("备用 2")
                onNodeWithTag("provider_save_button").performClick()
                waitUntil(timeoutMillis = 10_000) { page.updates == 1 }
                runOnIdle {
                    assertEquals("备用 2", page.state.saved.items[1].providerName)
                    assertEquals(selected.providerId, page.state.saved.current?.providerId)
                    assertTrue(checkNotNull(page.state.saved.current).apiKey == selected.apiKey)
                }
                row.performScrollTo().performClick()
                onNodeWithTag("provider_field_enabled").performScrollTo().performClick()
                onNodeWithTag("provider_save_button").performClick()
                waitUntil(timeoutMillis = 10_000) { page.updates == 2 }
                runOnIdle {
                    assertFalse(page.state.saved.items[1].enabled)
                    assertEquals(selected.providerId, page.state.saved.current?.providerId)
                    assertTrue(page.state.saved.enableCostGuard)
                }
                onNodeWithTag("provider_row_ai_ios-model").performScrollTo().performClick()
                onNodeWithTag("provider_field_enabled").performScrollTo().performClick()
                onNodeWithTag("provider_save_button").performClick()
                waitUntil(timeoutMillis = 10_000) { page.updates == 3 }
                runOnIdle { assertNull(page.state.saved.current) }
            }
        }
    }

    @Test fun initialRecognitionServiceIsUsedUntilAnExplicitChoiceAndRemovalKeepsTheChosenService() {
        DesktopSession { yield() }.use { host ->
            val page = Page(host.reader, ProviderFamily.ASR, SavedModels(emptyList(), -1))
            runDesktopComposeUiTest(width = 320, height = 570) {
                setContent { SampleTheme(ReaderThemeMode.DARK) { page.Content(host.reader) } }
                fun add(name: String) {
                    onNodeWithTag("provider_add_asr").performScrollTo().performClick()
                    onNodeWithText("自定义 HTTPS 端点").performClick()
                    onNodeWithTag("provider_field_name").performScrollTo().performTextInput(name)
                    onNodeWithTag("provider_field_base_url").performScrollTo().performTextInput("https://$name.test/v1")
                    onNodeWithTag("model-key").performScrollTo().performTextInput("local-$name")
                    onNodeWithTag("provider_save_button").assertIsEnabled().performClick()
                }
                add("first")
                waitUntil(timeoutMillis = 10_000) { page.updates == 1 }
                val picker = onNodeWithTag("settings_active_asr_picker")
                picker.performScrollTo().assertTextContains("first")
                add("second")
                waitUntil(timeoutMillis = 10_000) { page.updates == 2 }
                picker.performScrollTo().assertTextContains("first").performClick()
                onNode(hasText("second") and hasAnyAncestor(isDialog())).performClick()
                picker.assertTextContains("second")
                onNodeWithTag("provider_row_asr_asr-custom").performScrollTo().performClick()
                onNodeWithTag("model-delete").performScrollTo().performClick()
                onNodeWithTag("confirm-model-delete").performClick()
                picker.performScrollTo().assertTextContains("second")
                runOnIdle {
                    assertEquals(0, page.state.saved.selected)
                    assertEquals("second", page.state.saved.current?.providerName)
                    assertFalse(page.state.saved.automaticRecognition)
                }
                onNodeWithTag("provider_row_asr_asr-custom-2").performScrollTo().performClick()
                onNodeWithTag("model-delete").performScrollTo().performClick()
                onNodeWithTag("confirm-model-delete").performClick()
                runOnIdle {
                    assertTrue(page.state.saved.items.isEmpty())
                    assertNull(page.state.saved.current)
                }
            }
        }
    }

    @Test fun changingTheReservedDeepSeekTypeRequiresAnIndependentServiceAndKey() {
        DesktopSession { yield() }.use { host ->
            val original = ChatModel(DEEPSEEK_BASE, "", "", false, "deepseek-asr", "DeepSeek",
                "deepseek-asr", "deepseek-asr", listOf(""), true, false, false)
            val page = Page(host.reader, ProviderFamily.ASR, SavedModels(listOf(original), 0, listOf(deepSeek)))
            runDesktopComposeUiTest(width = 320, height = 650) {
                setContent { SampleTheme(ReaderThemeMode.LIGHT) { page.Content(host.reader) } }
                onNodeWithTag("provider_row_asr_deepseek-asr").performScrollTo().performClick()
                fun selectOpenAi() {
                    onNodeWithTag("provider_asr_type_picker").performScrollTo().performClick()
                    onNode(hasText("OpenAI Transcriptions") and hasAnyAncestor(isDialog())).performClick()
                }
                selectOpenAi()
                onNodeWithTag("asr-save-copy").assertIsDisplayed()
                onNode(hasText("取消") and hasAnyAncestor(isDialog())).performClick()
                onNodeWithTag("provider_asr_type_picker").assertTextContains("DeepSeek ASR")
                selectOpenAi()
                onNodeWithTag("asr-save-copy").performClick()
                onNodeWithTag("provider_field_id").performScrollTo().assertTextContains("asr-custom")
                onNodeWithTag("provider_field_base_url").performScrollTo().performTextInput("https://voice.test/v1")
                onNodeWithTag("provider_save_button").assertIsNotEnabled()
                onNodeWithTag("model-key").performScrollTo().performTextInput("local-service")
                onNodeWithTag("provider_save_button").assertIsEnabled().performClick()
                waitUntil(timeoutMillis = 10_000) { page.updates == 1 }
                runOnIdle {
                    assertEquals(2, page.state.saved.items.size)
                    assertTrue(original.sameService(page.state.saved.current))
                    val copy = page.state.saved.items.last()
                    assertEquals("asr-custom", copy.providerId)
                    assertEquals("openai-transcriptions", copy.recognitionType)
                    assertTrue(copy.apiKey == "local-service")
                    assertTrue(copy.supportsTimestamps)
                }
            }
        }
    }

    @Test fun replacingANewDeepSeekPresetGetsAnUnusedIdAndTheNewCredentialFields() {
        DesktopSession { yield() }.use { host ->
            val page = Page(host.reader, ProviderFamily.ASR, SavedModels(emptyList(), -1))
            runDesktopComposeUiTest(width = 320, height = 650) {
                setContent { SampleTheme(ReaderThemeMode.DARK) { page.Content(host.reader) } }
                onNodeWithTag("provider_add_asr").performScrollTo().performClick()
                onNodeWithText("DeepSeek（无时间戳）").performScrollTo().performClick()
                onNodeWithTag("provider_asr_type_picker").performScrollTo().performClick()
                onNode(hasText("腾讯云 ASR") and hasAnyAncestor(isDialog())).performClick()
                onNodeWithTag("model-tencent-id").performScrollTo().performTextInput("DeviceId")
                onNodeWithTag("model-key").performScrollTo().performTextInput("new-key")
                onNodeWithTag("provider_advanced").performScrollTo().performClick()
                val id = onNodeWithTag("provider_field_id")
                id.performScrollTo().assertTextContains("tencent-asr").performTextReplacement("deepseek-asr")
                onNodeWithTag("provider_save_button").assertIsNotEnabled()
                id.performTextReplacement("tencent-asr")
                onNodeWithTag("provider_save_button").assertIsEnabled().performClick()
                waitUntil(timeoutMillis = 10_000) { page.updates == 1 }
                runOnIdle {
                    val saved = page.state.saved.items.single()
                    assertEquals("tencent-asr", saved.providerId)
                    assertEquals("tencent-asr", saved.recognitionType)
                    assertEquals(TENCENT_STANDARD, saved.baseUrl)
                }
            }
        }
    }

    @Test fun incompatibleSavedIdCanStartAnUncredentialedCopyOrRestoreOfficialDeepSeek() {
        DesktopSession { yield() }.use { host ->
            val legacy = ChatModel("https://voice.test/v1", "whisper-1", "private", false, "deepseek-asr",
                "旧平台", "custom", "openai-transcriptions", listOf("whisper-1"), true, true)
            val page = Page(host.reader, ProviderFamily.ASR, SavedModels(listOf(legacy), 0, listOf(deepSeek)))
            runDesktopComposeUiTest(width = 320, height = 650) {
                setContent { SampleTheme(ReaderThemeMode.LIGHT) { page.Content(host.reader) } }
                val row = onNodeWithTag("provider_row_asr_deepseek-asr")
                row.performScrollTo().performClick()
                onNodeWithTag("provider_save_button").assertIsNotEnabled()
                onNodeWithTag("provider_test_button").performScrollTo().assertIsNotEnabled()
                onNodeWithTag("asr-resolve-copy").performScrollTo().performClick()
                onNodeWithTag("provider_field_base_url").performScrollTo().assertTextContains(legacy.baseUrl)
                onNodeWithTag("provider_save_button").assertIsNotEnabled()
                onNodeWithTag("model-delete").assertDoesNotExist()
                onNodeWithTag("provider_editor_back").performClick()
                row.performScrollTo().performClick()
                onNodeWithTag("asr-restore-deepseek").performScrollTo().performClick()
                onNodeWithTag("provider_save_button").assertIsEnabled().performClick()
                waitUntil(timeoutMillis = 10_000) { page.updates == 1 }
                runOnIdle {
                    val restored = page.state.saved.items.single()
                    assertEquals("deepseek-asr", restored.providerId)
                    assertEquals("deepseek-asr", restored.recognitionType)
                    assertEquals(DEEPSEEK_BASE, restored.baseUrl)
                    assertTrue(restored.apiKey.isEmpty())
                }
            }
        }
    }

    @Test fun automaticRecognitionRequiresAnExplicitSelectionAndEditingDoesNotUploadAudio() {
        DesktopSession { yield() }.use { host ->
            val page = Page(host.reader, ProviderFamily.ASR, speechRecords)
            runDesktopComposeUiTest(width = 320, height = 570) {
                setContent {
                    SampleTheme(ReaderThemeMode.LIGHT) { page.Content(host.reader) }
                }
                val picker = onNodeWithTag("settings_active_asr_picker")
                picker.performScrollTo().assertTextContains("语音 B")
                onNodeWithText("伴读和对话按需自动转写无字幕视频。音频会上传到所选平台，可能产生费用。").assertIsDisplayed()
                picker.performClick()
                onNode(hasText("自动（首个已启用）") and hasAnyAncestor(isDialog())).performClick()
                picker.assertTextContains("自动（首个已启用）")
                runOnIdle {
                    assertTrue(page.state.saved.automaticRecognition)
                    assertEquals("a", page.state.saved.current?.providerId)
                }
                onNodeWithTag("provider_switch_asr_a").performScrollTo().performClick()
                onNodeWithTag("provider_switch_asr_a").assertIsOff()
                onNodeWithTag("settings_asr_language_segment").performScrollTo()
                onNodeWithText("English").performClick()
                val file = File("build/reports/settings-screenshots/apple-asr-320.png")
                file.parentFile.mkdirs()
                assertTrue(ImageIO.write(onRoot().captureToImage().toAwtImage(), "png", file))
                onNodeWithTag("provider_row_asr_b").performScrollTo().performClick()
                onNodeWithTag("provider_test_button").performScrollTo().assertIsEnabled().performClick()
                onNodeWithText("测试语音识别平台？").assertIsDisplayed()
                onNode(hasText("取消") and hasAnyAncestor(isDialog())).performClick()
                onNodeWithTag("provider_editor_back").performClick()
                onNodeWithTag("provider_add_asr").performScrollTo().performClick()
                onNodeWithText("自定义 HTTPS 端点").performClick()
                onNodeWithText("添加语音识别平台").assertIsDisplayed()
                runOnIdle {
                    assertEquals("en", page.language)
                    assertEquals(2, page.updates)
                    assertEquals("b", page.state.saved.current?.providerId)
                    assertTrue(page.state.saved.automaticRecognition)
                }
            }
        }
    }

    @Test fun dismissingUploadOrSwitchingCredentialsDoesNotChangeTheDefaultOrStartTranscription() {
        val page = UploadPrompt(speechRecords)
        runDesktopComposeUiTest(width = 320, height = 570) {
            setContent { SampleTheme(ReaderThemeMode.LIGHT) { page.Content() } }
            onNodeWithText("取消").performClick()
            runOnIdle {
                assertNull(page.result)
                assertFalse(page.rejected)
                assertEquals("b", page.vault.saved.current?.providerId)
                page.open = true
            }
            onNodeWithText("上传当前分 P 的音频？").assertIsDisplayed()
            runOnIdle { page.vault.saved = SavedModels(listOf(speech("a", "updated"), second), 1) }
            onNodeWithTag("confirm-transcription").performClick()
            runOnIdle {
                assertNull(page.result)
                assertTrue(page.rejected)
                assertEquals("b", page.vault.saved.current?.providerId)
                page.vault.saved = speechRecords
                page.open = true
                page.rejected = false
            }
            onNodeWithTag("confirm-transcription").performClick()
            runOnIdle {
                assertFalse(page.rejected)
                assertEquals("a", page.result?.providerId)
                assertEquals("a", page.vault.saved.current?.providerId)
            }
        }
    }
}
