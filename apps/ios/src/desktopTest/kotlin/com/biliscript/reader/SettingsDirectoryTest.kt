package com.biliscript.reader

import androidx.compose.foundation.layout.width
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.settings.*
import com.biliscript.mobile.theme.ReaderPalette
import com.biliscript.mobile.theme.ReaderThemeMode
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class SettingsDirectoryTest {
    private val entries = SettingsResources { File("sample", it).readText() }.entries

    @Test fun restrictedStartAndUnavailableProvidersKeepTheirOwnStatus() {
        runDesktopComposeUiTest(width = 320, height = 680) {
            var exits = 0
            setContent {
                SampleTheme(ReaderThemeMode.DARK, ReaderPalette.EDITORIAL, 130) {
                    SettingsDirectory(
                        statuses = deriveSettingsSectionStatuses(
                            null, listOf(false), "1.0", unavailable = "钥匙串不可用"
                        ) { it },
                        selection = rememberSettingsSelection("transfer"), onBack = { exits++ },
                        searchEntries = entries, backHandler = { _, _ -> }
                    ) {
                        put(SettingsSection.AI_PROVIDERS) { Text("模型配置") }
                        put(SettingsSection.SUBTITLE_RECOGNITION) { Text("转写配置") }
                    }
                }
            }
            onNodeWithTag("settings_entry_ai").assertTextContains("钥匙串不可用")
            onNodeWithTag("settings_entry_subtitle_recognition").assertTextContains("未开启")
            onNodeWithTag("settings_entry_transfer").assertDoesNotExist()
            onNodeWithTag("settings_search_button").performClick()
            onNodeWithTag("settings_search_input").performTextInput("接收 API Key")
            onNodeWithTag("settings_search_empty").assertIsDisplayed()
            onNodeWithTag("settings_back_button").performClick()
            onNodeWithTag("settings_root_view").assertIsDisplayed()
            onNodeWithTag("settings_back_button").performClick()
            runOnIdle { assertEquals(1, exits) }
        }
    }

    @Composable
    private fun ConfigurableDirectory(width: Dp, subtitles: Boolean) {
        SettingsDirectory(
            statuses = deriveSettingsSectionStatuses(listOf(false), emptyList(), "1.0") { it },
            selection = rememberSettingsSelection("translate"), onBack = { error("在设置内返回") },
            modifier = Modifier.width(width), searchEntries = entries, backHandler = { _, _ -> }
        ) {
            put(SettingsSection.APPEARANCE) { ReadingScaleSettings(100, {}) }
            put(SettingsSection.AI_PROVIDERS) { Text("模型配置") }
            if (subtitles) put(SettingsSection.SUBTITLE) { Text("字幕配置") }
        }
    }

    @Test fun searchAndWindowChangesCannotRestoreARemovedSection() {
        runDesktopComposeUiTest(width = 840, height = 640) {
            var width by mutableStateOf(599.dp)
            var subtitles by mutableStateOf(true)
            setContent { SampleTheme(ReaderThemeMode.LIGHT) { ConfigurableDirectory(width, subtitles) } }
            onNodeWithText("字幕配置").assertIsDisplayed()
            onNodeWithTag("settings_search_button").performClick()
            onNodeWithTag("settings_search_input").performTextInput("翻译模型")
            onNodeWithTag("settings_search_result_subtitle.translateModel").assertIsDisplayed()
            runOnIdle { subtitles = false }
            onNodeWithTag("settings_search_empty").assertIsDisplayed()
            onNodeWithTag("settings_back_button").performClick()
            onNodeWithTag("settings_entry_ai").assertTextContains("已停用")
            runOnIdle { subtitles = true }
            onNodeWithTag("settings_root_view").assertIsDisplayed()
            runOnIdle { width = 600.dp }
            onNodeWithTag("settings_entry_ai").assertIsSelected()
            onNodeWithTag("settings_entry_appearance").performClick()
            onNodeWithTag("settings_search_button").performClick()
            runOnIdle { width = 840.dp }
            onNodeWithTag("settings_search_close_button").performClick()
            onNodeWithTag("settings_entry_appearance").assertIsSelected()
            runOnIdle { width = 599.dp }
            onNodeWithTag("settings_font_scale_value").assertTextEquals("100%")
            onNodeWithTag("settings_back_button").performClick()
            onNodeWithTag("settings_root_view").assertIsDisplayed()
        }
    }
}
