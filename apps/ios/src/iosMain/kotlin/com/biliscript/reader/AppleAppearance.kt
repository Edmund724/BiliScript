package com.biliscript.reader

import androidx.compose.runtime.*
import androidx.compose.ui.graphics.toComposeImageBitmap
import com.biliscript.mobile.settings.*
import com.biliscript.mobile.theme.ReaderIcons
import com.biliscript.mobile.theme.ReaderPalette
import com.biliscript.mobile.theme.ReaderThemeMode
import org.jetbrains.skia.Image as SkiaImage
import platform.Foundation.NSBundle
import platform.Foundation.NSUserDefaults
import platform.UIKit.UIDevice
import platform.UIKit.UIPasteboard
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
        AppleReadingFont.Settings()
        ReadingScaleSettings(scale.percent, scale::change)
        AppleSpeechSettings()
    }
}

private val settingsResources by lazy { SettingsResources { sampleBytes(it).decodeToString() } }

private val appVersion by lazy {
    NSBundle.mainBundle.objectForInfoDictionaryKey("CFBundleShortVersionString") as String
}

@Composable
private fun AppleAbout() {
    val about = settingsResources.about
    val icon = remember { SkiaImage.makeFromEncoded(sampleBytes("logo.png")).toComposeImageBitmap() }
    AppleAboutContent(about, appVersion, icon) {
        val device = UIDevice.currentDevice
        UIPasteboard.generalPasteboard.string = "${about.appName} v$appVersion · ${device.systemName} ${device.systemVersion}"
        true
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
            add(SettingsSection.ABOUT)
        }
    }
    val statuses = remember(entry, revision, canTranscribe) {
        SettingsSectionStatuses(
            aiProviders = entry.models(false).status(),
            subtitleRecognition = if (canTranscribe) entry.models(true).status() else "",
            aboutVersion = "v$appVersion"
        )
    }
    SettingsWorkspace(
        statuses = statuses,
        activeSection = selected,
        onSectionChange = { selected = it },
        onBack = onClose,
        availableSections = sections,
        searchEntries = settingsResources.entries,
        sectionSubtitles = mapOf(
            SettingsSection.SUBTITLE_RECOGNITION to "语音转写",
            SettingsSection.APPEARANCE to "主题 · 字体 · 朗读",
            SettingsSection.ABOUT to "版本 · 开源协议"
        )
    ) { section ->
        when (section) {
            SettingsSection.AI_PROVIDERS -> SettingsGroupCard("AI 服务") {
                SettingsEntryRow(
                    icon = ReaderIcons.autoAwesome, title = "模型设置", subtitle = "管理模型、密钥和用量提醒",
                    statusText = statuses.aiProviders, testTag = "edit-chat-models", searchKey = "ai.addProvider",
                    onClick = { onModels(ModelPurpose.CHAT) }
                )
            }
            SettingsSection.SUBTITLE_RECOGNITION -> SettingsGroupCard("语音转写") {
                SettingsEntryRow(
                    icon = ReaderIcons.graphicEq, title = "语音模型", subtitle = "配置转写服务和密钥",
                    statusText = statuses.subtitleRecognition, testTag = "edit-speech-model", searchKey = "asr.addProvider",
                    onClick = { onModels(ModelPurpose.SPEECH) }
                )
            }
            SettingsSection.APPEARANCE -> appearance.Controls()
            SettingsSection.ABOUT -> AppleAbout()
            else -> error("未接入的设置项：$section")
        }
    }
}
