package com.biliscript.reader

import androidx.compose.runtime.*
import com.biliscript.mobile.settings.*
import com.biliscript.mobile.theme.ReaderIcons
import com.biliscript.mobile.theme.ReaderPalette
import com.biliscript.mobile.theme.ReaderThemeMode
import platform.Foundation.NSUserDefaults
import platform.UIKit.UIUserInterfaceStyle

internal class AppleAppearance {
    private val preferences = NSUserDefaults.standardUserDefaults
    var mode by mutableStateOf(ReaderThemeMode.fromWire(preferences.stringForKey("readerTheme")))
        private set
    var palette by mutableStateOf(ReaderPalette.fromWire(preferences.stringForKey("readerPalette")))
        private set
    val scale = ReadingScale(preferences.integerForKey("readerFontSizeScale").toInt()) {
        preferences.setInteger(it.toLong(), forKey = "readerFontSizeScale")
    }
    val interfaceStyle get() = when (mode) {
        ReaderThemeMode.SYSTEM -> UIUserInterfaceStyle.UIUserInterfaceStyleUnspecified
        ReaderThemeMode.LIGHT -> UIUserInterfaceStyle.UIUserInterfaceStyleLight
        ReaderThemeMode.DARK -> UIUserInterfaceStyle.UIUserInterfaceStyleDark
    }

    @Composable
    fun Controls() {
        ThemeSettings(mode, palette, onModeChange = {
            mode = it
            preferences.setObject(it.wireValue, forKey = "readerTheme")
        }, onPaletteChange = {
            palette = it
            preferences.setObject(it.wireValue, forKey = "readerPalette")
        })
        ReadingScaleSettings(scale.percent, scale::change)
        AppleSpeechSettings()
    }
}

private fun ModelVault.status() = readModels()?.let { it.current?.name ?: "未设置" } ?: "钥匙串不可用"

@Composable
internal fun AppleSettings(
    entry: VideoEntry, appearance: AppleAppearance, canTranscribe: Boolean, revision: Int,
    onModels: (ModelPurpose) -> Unit, onClose: () -> Unit
) {
    var selected by remember { mutableStateOf<SettingsSection?>(null) }
    val sections = remember(canTranscribe) {
        buildList {
            add(SettingsSection.AI_PROVIDERS)
            if (canTranscribe) add(SettingsSection.SUBTITLE_RECOGNITION)
            add(SettingsSection.APPEARANCE)
        }
    }
    val statuses = remember(entry, revision, canTranscribe) {
        SettingsSectionStatuses(
            aiProviders = entry.models(false).status(),
            subtitleRecognition = if (canTranscribe) entry.models(true).status() else ""
        )
    }
    SettingsWorkspace(
        statuses = statuses,
        activeSection = selected,
        onSectionChange = { selected = it },
        onBack = onClose,
        availableSections = sections,
        sectionSubtitles = mapOf(
            SettingsSection.SUBTITLE_RECOGNITION to "语音转写",
            SettingsSection.APPEARANCE to "主题 · 字号 · 系统朗读"
        )
    ) { section ->
        when (section) {
            SettingsSection.AI_PROVIDERS -> SettingsGroupCard("AI 服务") {
                SettingsEntryRow(
                    icon = ReaderIcons.autoAwesome, title = "模型设置", subtitle = "管理模型、密钥和用量提醒",
                    statusText = statuses.aiProviders, testTag = "edit-chat-models",
                    onClick = { onModels(ModelPurpose.CHAT) }
                )
            }
            SettingsSection.SUBTITLE_RECOGNITION -> SettingsGroupCard("语音转写") {
                SettingsEntryRow(
                    icon = ReaderIcons.graphicEq, title = "语音模型", subtitle = "配置转写服务和密钥",
                    statusText = statuses.subtitleRecognition, testTag = "edit-speech-model",
                    onClick = { onModels(ModelPurpose.SPEECH) }
                )
            }
            SettingsSection.APPEARANCE -> appearance.Controls()
            else -> error("未接入的设置项：$section")
        }
    }
}
