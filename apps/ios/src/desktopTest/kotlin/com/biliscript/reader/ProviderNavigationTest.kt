package com.biliscript.reader

import androidx.compose.foundation.layout.width
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.settings.*
import com.biliscript.mobile.theme.ReaderThemeMode
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class ProviderNavigationTest {
    private val initial = ChatModel("https://service.test/v1", "original", "device-value")
    private val vault = EditorDevice(SavedModels(listOf(initial), 0))

    private class SeparateEditor {
        var width by mutableStateOf(840.dp)
        var route by mutableStateOf<ProviderEditorTarget?>(null)

        @Composable
        fun Content() {
            val states = rememberSaveableStateHolder()
            if (route != null) return
            states.SaveableStateProvider("settings") {
                val selection = rememberSettingsSelection()
                SettingsDirectory(
                    SettingsSectionStatuses("", ""), onBack = { error("不应退出设置") },
                    selection = selection, searchEntries = emptyList(), backHandler = { _, _ -> }, modifier = Modifier.width(width)
                ) {
                    put(SettingsSection.AI_PROVIDERS) {
                        ProviderListSection(
                            title = "已配置平台", family = ProviderFamily.AI, presets = emptyList(),
                            providers = listOf(ProviderItem("first", "主平台", "https://example.org")),
                            actions = ProviderActions(
                                providerHost = { "example.org" }, onToggleEnabled = { _, _, _ -> },
                                onOpenEditor = { target ->
                                    selection.value = target.section
                                    route = target
                                },
                                onDeleteProvider = { _, _ -> }
                            )
                        )
                    }
                }
            }
        }
    }

    @Test fun separateEditorRouteReturnsToItsListAfterShrinkingTheDefaultWidePane() {
        val screen = SeparateEditor()
        runDesktopComposeUiTest(width = 840, height = 680) {
            setContent { SampleTheme(ReaderThemeMode.LIGHT) { screen.Content() } }
            onNodeWithTag("provider_row_ai_first").performScrollTo().performClick()
            onNodeWithTag("settings_screen").assertDoesNotExist()
            runOnIdle {
                assertEquals(ProviderEditorTarget.Existing(ProviderFamily.AI, "first"), screen.route)
                screen.width = 320.dp
                screen.route = null
            }
            onNodeWithTag("provider_row_ai_first").assertExists()
            onNodeWithTag("settings_back_button").performClick()
            onNodeWithTag("settings_root_view").assertIsDisplayed()
        }
    }

    private fun page(start: Int, group: String?, verify: ComposeUiTest.((Int) -> Unit) -> Unit) {
        DesktopSession { yield() }.use { host ->
            val catalog = runBlocking { host.reader.readModelCatalog() }
            var width by mutableStateOf(start.dp)
            runDesktopComposeUiTest(width = 840, height = 700) {
                setContent {
                    SampleTheme(ReaderThemeMode.LIGHT) {
                        val pages = remember { ProviderPages() }
                        SettingsDirectory(
                            SettingsSectionStatuses("", ""), onBack = { error("不应退出设置") },
                            selection = rememberSettingsSelection(group), searchEntries = emptyList(), backHandler = { _, _ -> },
                            providerEditor = pages.editor?.target, modifier = Modifier.width(width)
                        ) {
                            put(SettingsSection.AI_PROVIDERS) {
                                ProviderDirectory(pages.ai, load = {
                                    ProviderPanelState(ProviderFamily.AI, vault, vault.saved, catalog) {}
                                }) { state -> ProviderPanel(state, "auto") {} }
                            }
                        }
                        pages.editor?.let { edit ->
                            Dialog(onDismissRequest = { edit.close(false) }) {
                                AppleProviderForm(
                                    edit.saved, edit.position, catalog, edit.vault, host.reader, false,
                                    { edit.close(false) }, { edit.close(true) }, { true }, { _, _, _ -> error("未试连") },
                                    family = edit.target.family, initialPresetId = edit.presetId, preserveSelection = true
                                )
                            }
                        }
                    }
                }
                verify { width = it.dp }
            }
        }
    }

    @Test fun addingFromTheDefaultWidePaneReturnsToTheProviderListWhenNarrow() {
        page(840, null) { resize ->
            onNodeWithTag("provider_add_ai").performScrollTo().performClick()
            onNodeWithText("添加 AI 平台").assertIsDisplayed()
            val input = onNodeWithTag("provider_custom_model_input")
            input.performScrollTo().performTextInput("pending")
            runOnIdle { resize(320) }
            input.assertTextContains("pending")
            onNodeWithTag("provider_editor_back").performClick()
            onNodeWithText("继续编辑").assertIsDisplayed()
            runOnIdle { resize(600) }
            onNodeWithText("继续编辑").assertIsDisplayed()
            runOnIdle { resize(320) }
            onNodeWithText("放弃修改").performClick()
            onNodeWithTag("provider_row_ai_ios-model").assertExists()
            runOnIdle { assertTrue(initial.sameService(vault.saved.current)) }
            onNodeWithTag("settings_back_button").performClick()
            onNodeWithTag("settings_root_view").assertIsDisplayed()
        }
    }

    @Test fun editingAcrossTheTwoPaneBreakpointKeepsTheSameDraft() {
        page(599, "ai") { resize ->
            onNodeWithTag("provider_row_ai_ios-model").performScrollTo().performClick()
            val name = onNodeWithTag("provider_field_name")
            name.performScrollTo().performTextReplacement("保留草稿")
            onNodeWithTag("model-key").performScrollTo().performTextInput("local-replacement")
            runOnIdle { resize(600) }
            name.performScrollTo().assertTextContains("保留草稿")
            runOnIdle { resize(840) }
            name.assertTextContains("保留草稿")
            runOnIdle { resize(599) }
            name.assertTextContains("保留草稿")
            runOnIdle { assertTrue(initial.sameService(vault.saved.current)) }
            onNodeWithTag("provider_save_button").performClick()
            waitUntil(timeoutMillis = 10_000) { vault.saved.current?.providerName == "保留草稿" }
            runOnIdle {
                assertTrue(vault.saved.current?.apiKey == "local-replacement")
                assertEquals(1, vault.saved.items.size)
            }
            onNodeWithTag("provider_editor_screen").assertDoesNotExist()
            onNodeWithTag("provider_row_ai_ios-model").assertExists()
        }
    }
}
