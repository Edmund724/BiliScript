package com.biliscript.reader

import androidx.compose.runtime.*
import androidx.compose.ui.graphics.toComposeImageBitmap
import com.biliscript.mobile.settings.*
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

    private fun setTheme(value: ReaderThemeMode) {
        mode = value
        preferences.setObject(value.wireValue, forKey = "readerTheme")
    }

    private fun setColors(value: ReaderPalette) {
        palette = value
        preferences.setObject(value.wireValue, forKey = "readerPalette")
    }

    fun refresh() {
        mode = ReaderThemeMode.fromWire(preferences.stringForKey("readerTheme"))
        palette = ReaderPalette.fromWire(preferences.stringForKey("readerPalette"))
        scale.restore(preferences.integerForKey("readerFontSizeScale").toInt())
    }

    @Composable
    fun Controls() {
        ThemeSettings(mode, palette, onModeChange = ::setTheme, onPaletteChange = ::setColors)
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
internal fun appleAppIcon() = remember { SkiaImage.makeFromEncoded(sampleBytes("logo.png")).toComposeImageBitmap() }

@Composable
private fun AppleAbout() {
    val about = settingsResources.about
    AppleAboutContent(about, appVersion, appleAppIcon()) {
        val device = UIDevice.currentDevice
        UIPasteboard.generalPasteboard.string = "${about.appName} v$appVersion · ${device.systemName} ${device.systemVersion}"
        true
    }
}

private fun ModelVault.status() = readModels()?.let { it.current?.let { model -> model.name.ifBlank { model.providerName } } ?: "未设置" } ?: "钥匙串不可用"

@Composable
internal fun AppleSettings(
    entry: VideoEntry, appearance: AppleAppearance, archive: VideoArchive?, revision: Int, transcribing: Boolean,
    onChanged: () -> Unit, writeDocument: suspend (ReaderFile, Boolean) -> Unit,
    onClose: () -> Unit
) {
    val mainApp = archive != null
    var selected by remember { mutableStateOf<SettingsSection?>(null) }
    val configuration = (entry as? ConfigurationEntry)?.takeIf { mainApp }
    val scope = rememberCoroutineScope()
    val transfer = remember(configuration, scope) { configuration?.let { TransferState(it, scope) } }
    val search = (entry as? SearchEntry)?.takeIf { mainApp }
    val entries = remember(mainApp) {
        if (mainApp) settingsResources.entries
        else settingsResources.entries.filterNot {
            it.item.id.startsWith("subtitle.") || it.item.id.startsWith("storage.") ||
                it.item.id in setOf("tts.platform", "tts.addProvider")
        }
    }
    val sections = remember(mainApp, configuration, search) {
        buildList {
            add(SettingsSection.AI_PROVIDERS)
            if (mainApp) add(SettingsSection.SUBTITLE_RECOGNITION)
            add(SettingsSection.APPEARANCE)
            if (search != null) add(SettingsSection.OVERVIEW_CHAT)
            if (mainApp) add(SettingsSection.SUBTITLE)
            if (configuration != null) {
                add(SettingsSection.STORAGE)
                add(SettingsSection.TRANSFER)
            }
            add(SettingsSection.ABOUT)
        }
    }
    val statuses = remember(entry, revision, mainApp) {
        SettingsSectionStatuses(
            aiProviders = entry.models(false).status(),
            subtitleRecognition = if (mainApp) entry.models(true).status() else "",
            aboutVersion = "v$appVersion"
        )
    }
    SettingsWorkspace(
        statuses = statuses,
        activeSection = selected,
        onSectionChange = { selected = it },
        onBack = onClose,
        backHandler = { nested, close -> AppleBack(true, if (nested) close else onClose) },
        availableSections = sections,
        searchEntries = entries,
        paneLayout = { section -> transferPaneLayout(section, transfer?.step) },
        sectionSubtitles = mapOf(
            SettingsSection.SUBTITLE_RECOGNITION to "语音转写",
            SettingsSection.APPEARANCE to "主题 · 字体 · 朗读",
            SettingsSection.OVERVIEW_CHAT to "自动总结 · 排队 · 联网搜索",
            SettingsSection.STORAGE to "缓存 · 导入与备份",
            SettingsSection.ABOUT to "版本 · 开源协议"
        )
    ) { section ->
        when (section) {
            SettingsSection.AI_PROVIDERS -> AppleProviderSettings(entry, ProviderFamily.AI, onChanged)
            SettingsSection.SUBTITLE_RECOGNITION -> AppleProviderSettings(entry, ProviderFamily.ASR, onChanged)
            SettingsSection.APPEARANCE -> appearance.Controls()
            SettingsSection.OVERVIEW_CHAT -> AppleSearchSettings(checkNotNull(search), onChanged) { panel ->
                AppleOverviewSettings(panel, onChanged)
                (entry as? TaskEntry)?.takeIf { mainApp }?.let {
                    AppleTaskAlerts(it.taskHost(), revision)
                }
            }
            SettingsSection.SUBTITLE -> AppleSubtitleSettings(entry, onChanged)
            SettingsSection.STORAGE -> {
                if (archive is VideoCachePort) AppleVideoCache(archive, transcribing, onChanged)
                AppleBackup(checkNotNull(configuration), writeDocument) {
                    appearance.refresh()
                    onChanged()
                }
            }
            SettingsSection.TRANSFER -> AppleTransfer(checkNotNull(transfer), onChanged)
            SettingsSection.ABOUT -> AppleAbout()
        }
    }
}
