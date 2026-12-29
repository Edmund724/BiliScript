package com.biliscript.reader

import androidx.compose.runtime.*
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.settings.SettingsSection
import com.biliscript.mobile.settings.SettingsSectionStatuses
import com.biliscript.mobile.settings.SettingsWorkspace
import com.biliscript.mobile.theme.ReaderPalette
import com.biliscript.mobile.theme.ReaderThemeMode
import java.io.File
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class AppleAboutTest {
    @Test fun appleSettingsSearchNavigatesToShippedLicenseWithoutAndroidUpdateActions() {
        val data = SettingsResources { File("sample", it).readText() }
        val logo = loadLogo()
        runDesktopComposeUiTest(width = 365, height = 730) {
            var active by mutableStateOf<SettingsSection?>(null)
            setContent {
                SampleTheme(ReaderThemeMode.DARK, ReaderPalette.EDITORIAL) {
                    SettingsWorkspace(
                        statuses = SettingsSectionStatuses("", ""),
                        activeSection = active,
                        onSectionChange = { active = it },
                        onBack = {},
                        availableSections = listOf(SettingsSection.ABOUT, SettingsSection.APPEARANCE),
                        searchEntries = data.entries
                    ) {
                        AppleAboutContent(
                            about = data.about,
                            appVersion = "0.1.0",
                            icon = logo,
                            readThirdPartyNotices = { File("sample", "third-party-notices.txt").readText() }
                        ) { true }
                    }
                }
            }
            onNodeWithTag("settings_entry_about").performClick()
            onNodeWithText("iOS 视频伴读工作台（实验版）").assertIsDisplayed()
            captureSettings("apple-about-editorial-dark")
            onNodeWithTag("settings_search_button").performClick()
            onNodeWithTag("settings_search_input").performTextInput("检查更新")
            onNodeWithTag("settings_search_empty").assertIsDisplayed()
            onNodeWithTag("settings_search_input").performTextReplacement("语速")
            onNodeWithTag("settings_search_result_tts.rate").assertIsDisplayed()
            onNodeWithTag("settings_search_input").performTextReplacement("MITNC")
            onNodeWithTag("settings_search_result_about.license").performClick()
            onNodeWithTag("settings_about_license_collapsible").performScrollTo().performClick()
            onNodeWithTag("settings_about_license_text").performScrollTo().assertTextContains("MITNC-1.0", substring = true)
            onNodeWithText("iOS 视频伴读工作台（实验版）").performScrollTo().assertIsDisplayed()
            onNodeWithTag("settings_about_check_update").assertDoesNotExist()
            onNodeWithTag("settings_about_link_cnb").performScrollTo().assertIsDisplayed()
            onNodeWithTag("settings_about_notices").performScrollTo().performClick()
            onNodeWithTag("settings_text_preview").assertIsDisplayed()
            onNodeWithText("BiliScript · iOS · 第三方许可与声明", substring = true).assertIsDisplayed()
            onNodeWithTag("settings_text_close").performClick()
            onNodeWithTag("settings_text_preview").assertDoesNotExist()
        }
    }
}
