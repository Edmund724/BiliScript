package com.biliscript.reader

import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.graphics.toAwtImage
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.settings.ProviderFamily
import com.biliscript.mobile.theme.ReaderPalette
import com.biliscript.mobile.theme.ReaderThemeMode
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import java.io.File
import javax.imageio.ImageIO
import org.junit.Assert.*
import org.junit.Test

internal class EditorDevice(var saved: SavedModels, private val transcription: Boolean = false) : ModelVault {
    var deletions = 0
    override fun readModels() = saved
    override fun previewModel(input: ModelInput): ChatModel {
        val original = saved.items.getOrNull(input.position)?.takeIf {
            it.providerId == input.providerId && it.baseUrl == input.endpoint &&
                it.protocol == input.wireProtocol && it.presetId == input.presetId
        }
        return ChatModel(
            input.endpoint, input.name, if (input.clearSavedKey) "" else input.replacementKey.ifEmpty { original?.apiKey.orEmpty() },
            input.enableCostGuard, input.providerId, input.providerName, input.presetId, input.wireProtocol,
            input.models, input.enabled, input.requiresKey, input.supportsTimestamps
        )
    }
    override fun saveModel(input: ModelInput, updateCostGuard: Boolean, preserveSelection: Boolean): Boolean {
        val rows = saved.items.toMutableList()
        if (input.clearSavedKey) {
            val row = rows.getOrNull(input.position) ?: return false
            if (!input.canClearKey(row, transcription)) return false
        }
        val next = previewModel(input)
        val index = if (input.position == -1) rows.size else input.position
        if (index == rows.size) rows.add(next) else rows[index] = next
        val selected = when {
            preserveSelection && saved.current != null && index != saved.selected -> saved.selected
            next.enabled -> index
            index == saved.selected -> -1
            else -> saved.selected
        }
        saved = SavedModels(rows, selected, saved.references, saved.search, saved.chatThinkingLevel,
            saved.automaticRecognition, if (updateCostGuard) input.enableCostGuard else saved.enableCostGuard)
        return true
    }
    override fun setCostGuard(enabled: Boolean): Boolean {
        saved = SavedModels(saved.items, saved.selected, saved.references, saved.search, saved.chatThinkingLevel,
            saved.automaticRecognition, enabled)
        return true
    }
    override fun setModelEnabled(providerId: String, enabled: Boolean): Boolean {
        val index = saved.items.indexOfFirst { it.providerId == providerId }
        val row = saved.items.getOrNull(index) ?: return false
        val rows = saved.items.toMutableList()
        rows[index] = previewModel(row.draft().copy(enabled = enabled).input(index, row.name, "", row.enableCostGuard))
        val selected = if (index == saved.selected && !enabled) -1 else saved.selected
        saved = SavedModels(rows, selected, saved.references, saved.search, saved.chatThinkingLevel,
            saved.automaticRecognition, saved.enableCostGuard)
        return true
    }
    override fun selectModel(position: Int): Boolean {
        if (position != -1 && saved.items.getOrNull(position)?.enabled != true) return false
        saved = SavedModels(saved.items, position, saved.references, saved.search, saved.chatThinkingLevel,
            position == -1, saved.enableCostGuard)
        return true
    }
    override fun selectChatChoice(providerId: String, model: String, thinkingLevel: String?): Boolean {
        val index = saved.items.indexOfFirst { it.providerId == providerId }
        val row = saved.items.getOrNull(index) ?: return false
        if (!row.enabled || model !in row.models) return false
        val rows = saved.items.toMutableList()
        rows[index] = previewModel(row.draft().input(index, model, row.apiKey, row.enableCostGuard))
        saved = SavedModels(rows, index, saved.references, saved.search, thinkingLevel,
            saved.automaticRecognition, saved.enableCostGuard)
        return true
    }
    override fun removeModel(position: Int): Boolean {
        val rows = saved.items.toMutableList()
        rows.removeAt(position)
        val selected = rows.indexOfFirst { it.providerId == saved.current?.providerId }
        saved = SavedModels(rows, selected, saved.references, saved.search, saved.chatThinkingLevel,
            saved.automaticRecognition, saved.enableCostGuard)
        deletions++
        return true
    }
}

@OptIn(ExperimentalTestApi::class)
class AppleProviderFormTest {
    @Test fun backAndCancelAskBeforeDiscardAndContinueKeepsTheDraft() {
        DesktopSession { yield() }.use { host ->
            val catalog = runBlocking { host.reader.readModelCatalog() }
            val original = ChatModel("https://provider.test/v1", "original", "local-key")
            val vault = EditorDevice(SavedModels(listOf(original), 0))
            val dismiss = mutableStateOf(false)
            var closes = 0
            runDesktopComposeUiTest(width = 320, height = 620) {
                setContent {
                    SampleTheme(ReaderThemeMode.LIGHT) {
                        AppleProviderForm(vault.saved, 0, catalog, vault, host.reader, false, { closes++ },
                            { error("放弃编辑不能保存") }, { true }, { _, _, _ -> error("没有发起试连") },
                            exitRequested = dismiss)
                    }
                }
                val name = onNodeWithTag("provider_field_name")
                name.performScrollTo().performTextReplacement("未保存的名称")
                onNodeWithTag("model-key").performScrollTo().performTextInput("replacement")
                onNodeWithTag("provider_editor_back").performClick()
                onNodeWithText("放弃未保存的修改？").assertIsDisplayed()
                onNodeWithText("继续编辑").performClick()
                name.performScrollTo().assertTextContains("未保存的名称")
                name.performTextReplacement(original.providerName)
                runOnIdle { dismiss.value = true }
                onNodeWithText("继续编辑").performClick()
                onNodeWithText("取消").performClick()
                onNodeWithText("放弃修改").assertIsDisplayed().performClick()
                runOnIdle {
                    assertEquals(1, closes)
                    assertTrue(original.sameService(vault.saved.current))
                }
            }
        }
    }

    @Test fun changingOnlyTheRecognitionLanguageIsAnUnsavedEdit() {
        DesktopSession { yield() }.use { host ->
            val catalog = runBlocking { host.reader.readModelCatalog(ProviderFamily.ASR) }
            val vault = EditorDevice(SavedModels(emptyList(), -1))
            var closes = 0
            runDesktopComposeUiTest(width = 320, height = 620) {
                setContent {
                    SampleTheme(ReaderThemeMode.DARK) {
                        AppleProviderForm(vault.saved, -1, catalog, vault, host.reader, false, { closes++ },
                            {}, { true }, { _, _, _ -> error("没有发起试连") }, family = ProviderFamily.ASR)
                    }
                }
                val languages = onNodeWithTag("settings_asr_language_segment")
                languages.performScrollTo()
                onNodeWithText("English").performClick()
                onNodeWithTag("provider_editor_back").performClick()
                onNodeWithText("继续编辑").performClick()
                runOnIdle { assertEquals(0, closes) }
                languages.performScrollTo()
                onNodeWithText("自动").performClick()
                onNodeWithTag("provider_editor_back").performClick()
                runOnIdle { assertEquals(1, closes) }
            }
        }
    }

    @Test fun workerCatalogDecodesRealPresetsDefaultsAndProviderValidation() = runBlocking {
        DesktopSession { yield() }.use { host ->
            val catalog = host.reader.readModelCatalog()
            assertEquals(
                listOf("openai", "openai-responses", "anthropic", "gemini"),
                catalog.options.aiProtocols.map { it.value }
            )
            val preset = catalog.presets.first { it.id == "deepseek" }
            val draft = preset.newDraft(setOf("deepseek", "deepseek-2"))
            assertEquals("deepseek-3", draft.id)
            assertEquals("anthropic", draft.protocol)
            assertEquals("https://api.deepseek.com/anthropic", draft.baseUrl)
            assertEquals("https://api.deepseek.com/v1", draft.withProtocol("openai", preset).baseUrl)
            assertEquals(listOf("deepseek-flash"), draft.models)
            val device = EditorDevice(SavedModels(emptyList(), -1))
            val model = device.previewModel(draft.input(-1, null, "local-only", true))
            val checked = host.reader.checkProvider(model)
            assertTrue(checked.chatAvailable && checked.hasSavedKey)
            assertEquals("https://api.deepseek.com/v1/models", model.alternateListUrl(preset))
            assertFalse(checked.toString().contains("local-only"))
            val custom = catalog.presets.first { it.id == "custom" }
            assertTrue(custom.models.isEmpty() && custom.protocolBaseUrls.isEmpty())
            assertNull(custom.apiKeyUrl)
        }
    }

    @Test fun narrowEditorSavesMultipleModelsAndDiscardsCredentialsWhenProtocolChanges() {
        DesktopSession { yield() }.use { host ->
            val catalog = runBlocking { host.reader.readModelCatalog() }
            val vault = EditorDevice(SavedModels(emptyList(), -1))
            var result: ChatModel? = null
            runDesktopComposeUiTest(width = 320, height = 580) {
                setContent {
                    SampleTheme(ReaderThemeMode.LIGHT, ReaderPalette.EDITORIAL) {
                        AppleProviderForm(vault.saved, -1, catalog, vault, host.reader, true, {},
                            { result = it }, { true }, { _, _, _ -> error("未授权发起试连") })
                    }
                }
                onNodeWithTag("provider_field_base_url").performScrollTo().performTextInput("https://service.test/v1")
                onNodeWithTag("model-key").performScrollTo().performTextInput("first-draft")
                onNodeWithTag("model-dismiss-keyboard").assertIsDisplayed().performClick()
                onNodeWithTag("provider_custom_model_input").performScrollTo().performTextInput("one")
                onNodeWithTag("provider_custom_model_add").performClick()
                onNodeWithTag("provider_custom_model_input").performScrollTo().performTextInput("two")
                onNodeWithTag("provider_custom_model_add").performClick()
                onNodeWithTag("provider_save_button").assertIsDisplayed().assertIsEnabled()
                onNodeWithTag("provider_ai_protocol_picker").performScrollTo().performClick()
                onNodeWithText("OpenAI Responses").performClick()
                onNodeWithTag("provider_save_button").assertIsNotEnabled()
                onNodeWithTag("model-key").performScrollTo().performTextInput("second-draft")
                onNodeWithTag("provider_save_button").assertIsEnabled()
                onNodeWithTag("provider_field_base_url").performScrollTo().performTextReplacement("https://other.test")
                onNodeWithTag("provider_save_button").assertIsNotEnabled()
                onNodeWithTag("model-key").performScrollTo().performTextInput("final-draft")
                onNodeWithTag("model-current").performScrollTo().performClick()
                onNode(hasText("two") and hasAnyAncestor(isDialog())).performClick()
                onNodeWithTag("model-cost-guard").performScrollTo().assertIsDisplayed().performClick()
                val file = File("build/reports/settings-screenshots/apple-editor-320.png")
                file.parentFile.mkdirs()
                assertTrue(ImageIO.write(onRoot().captureToImage().toAwtImage(), "png", file))
                onNodeWithTag("provider_save_button").assertIsEnabled().performClick()
                waitUntil(timeoutMillis = 10_000) { result != null }
                runOnIdle {
                    val model = checkNotNull(result)
                    assertEquals(listOf("one", "two"), model.models)
                    assertEquals("two", model.name)
                    assertEquals("openai-responses", model.protocol)
                    assertEquals("https://other.test", model.baseUrl)
                    assertTrue(model.apiKey == "final-draft")
                    assertTrue(model.enableCostGuard)
                }
            }
        }
    }

    @Test fun savingAnUnchangedEditorCannotDisableProtectionEnabledAfterItOpened() {
        DesktopSession { yield() }.use { host ->
            val catalog = runBlocking { host.reader.readModelCatalog() }
            val initial = ChatModel("https://service.test/v1", "my-model", "previous")
            val records = SavedModels(listOf(initial), 0)
            val vault = EditorDevice(records)
            var saved: ChatModel? = null
            runDesktopComposeUiTest(width = 320, height = 580) {
                setContent {
                    SampleTheme(ReaderThemeMode.DARK, ReaderPalette.FLYME) {
                        AppleProviderForm(records, 0, catalog, vault, host.reader, false, {},
                            { saved = it }, { true }, { _, _, _ -> error("未授权发起试连") })
                    }
                }
                onNodeWithTag("model-cost-guard").performScrollTo().assertIsOff()
                runOnIdle { assertTrue(vault.setCostGuard(true)) }
                onNodeWithTag("provider_save_button").assertIsEnabled().performClick()
                waitUntil(timeoutMillis = 10_000) { saved != null }
                runOnIdle { assertTrue(checkNotNull(saved).enableCostGuard) }
            }
        }
    }

    @Test fun editingTheOriginalAccountNeverResendsThePreviousCredentialOnChangedEndpoints() {
        DesktopSession { yield() }.use { host ->
            val catalog = runBlocking { host.reader.readModelCatalog() }
            val initial = ChatModel("https://service.test/v1", "my-model", "previous", true)
            val vault = EditorDevice(SavedModels(listOf(initial), 0))
            runDesktopComposeUiTest(width = 390, height = 730) {
                setContent {
                    SampleTheme(ReaderThemeMode.DARK, ReaderPalette.FLYME) {
                        AppleProviderForm(vault.saved, 0, catalog, vault, host.reader, false, {},
                            {}, { true }, { _, _, _ -> error("未授权发起试连") })
                    }
                }
                onNodeWithTag("provider_field_id").performScrollTo().assertIsNotEnabled()
                onNodeWithTag("provider_save_button").assertIsEnabled()
                onNodeWithTag("model-cost-guard").performScrollTo().assertIsOn()
                onNodeWithTag("provider_field_base_url").performScrollTo().performTextReplacement("https://other.test")
                onNodeWithTag("provider_test_button").performScrollTo().assertIsNotEnabled()
                onNodeWithTag("provider_save_button").assertIsNotEnabled()
                onNodeWithTag("model-delete").performScrollTo().performClick()
                onNodeWithTag("confirm-model-delete").assertIsDisplayed()
            }
        }
    }
}
