package com.biliscript.reader

import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.settings.ProviderFamily
import com.biliscript.mobile.settings.newProviderForm
import com.biliscript.mobile.theme.ReaderThemeMode
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class ProviderPendingModelTest {
    @Test fun androidKeepsRealtimeAsrFieldsAndAppleOnlyOffersBatchRecognition() {
        DesktopSession { yield() }.use { host ->
            val catalog = runBlocking { host.reader.readModelCatalog(ProviderFamily.ASR) }
            val preset = catalog.editablePresets.single { it.type == "tencent-asr" }
            val used = setOf(preset.id)
            val android = newProviderForm(ProviderFamily.ASR, preset, used)
            val apple = preset.newDraft(used, ProviderFamily.ASR)
            assertEquals("tencent-realtime", android.streamingProtocol)
            assertTrue(android.streamingUrl.startsWith("wss://"))
            assertEquals(android.copy(
                streamingProtocol = "", streamingUrl = "", streamingModel = "", streamingLanguage = ""
            ), apple)
            assertEquals(preset.id + "-2", apple.id)
        }
    }

    @Test fun backBeforeAddingAManualModelAsksBeforeDiscardingTheText() {
        DesktopSession { yield() }.use { host ->
            val catalog = runBlocking { host.reader.readModelCatalog() }
            val original = ChatModel("https://provider.test/v1", "original", "device-value")
            val vault = EditorDevice(SavedModels(listOf(original), 0))
            var closes = 0
            runDesktopComposeUiTest(width = 320, height = 640) {
                setContent {
                    SampleTheme(ReaderThemeMode.LIGHT) {
                        AppleProviderForm(vault.saved, 0, catalog, vault, host.reader, false, { closes++ },
                            { error("退出不保存") }, { true }, { _, _, _ -> error("未试连") })
                    }
                }
                val input = onNodeWithTag("provider_custom_model_input")
                input.performScrollTo().performTextInput("typed-model")
                onNodeWithTag("provider_editor_back").performClick()
                onNodeWithText("继续编辑").assertIsDisplayed().performClick()
                input.assertTextContains("typed-model")
                runOnIdle { assertEquals(0, closes) }
                onNodeWithText("取消").performClick()
                onNodeWithText("放弃修改").performClick()
                runOnIdle {
                    assertEquals(1, closes)
                    assertTrue(original.sameService(vault.saved.current))
                }
            }
        }
    }
}
