package com.biliscript.reader

import androidx.compose.runtime.*
import androidx.compose.ui.graphics.toComposeImageBitmap
import com.biliscript.mobile.reader.VideoArchive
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
    AppleAboutContent(
        about = about,
        appVersion = appVersion,
        icon = appleAppIcon(),
        readThirdPartyNotices = { sampleBytes("third-party-notices.txt").decodeToString() }
    ) {
        val device = UIDevice.currentDevice
        UIPasteboard.generalPasteboard.string = "${about.appName} v$appVersion · ${device.systemName} ${device.systemVersion}"
        true
    }
}

@Composable
internal fun AppleSettings(
    entry: VideoEntry, appearance: AppleAppearance, archive: VideoArchive?, revision: Int, transcribing: Boolean,
    onChanged: () -> Unit, writeDocument: suspend (ReaderFile, Boolean) -> Unit,
    onClose: () -> Unit
) {
    val mainApp = archive != null
    val configuration = (entry as? ConfigurationEntry)?.takeIf { mainApp }
    val scope = rememberCoroutineScope()
    val transfer = remember(configuration, scope) { configuration?.let { TransferState(it, scope) } }
    val search = (entry as? SearchEntry)?.takeIf { mainApp }
    val providers = remember(entry, mainApp, search) { ProviderPages() }
    val entries = remember(mainApp) {
        if (mainApp) settingsResources.entries
        else settingsResources.entries.filterNot { it.item.id == "tts.platform" || it.item.id == "tts.addProvider" }
    }
    val statuses = remember(entry, revision, mainApp) {
        deriveSettingsSectionStatuses(
            aiProviders = entry.models(false).readModels()?.items,
            asrProviders = if (mainApp) entry.models(true).readModels()?.items else emptyList(),
            versionName = appVersion,
            unavailable = "钥匙串不可用"
        ) { it.enabled }
    }
    SettingsDirectory(
        statuses = statuses,
        providerEditor = providers.editor?.target,
        onBack = onClose,
        backHandler = { nested, close -> AppleBack(true, if (nested) close else onClose) },
        searchEntries = entries,
        transferStep = transfer?.step,
        sectionSubtitles = mapOf(
            SettingsSection.SUBTITLE_RECOGNITION to "语音转写",
            SettingsSection.OVERVIEW_CHAT to "自动总结 · 排队 · 联网搜索",
            SettingsSection.STORAGE to "缓存 · 导入与备份",
            SettingsSection.ABOUT to "版本 · 开源协议"
        )
    ) {
        put(SettingsSection.AI_PROVIDERS) { AppleProviderSettings(entry, ProviderFamily.AI, providers.ai, onChanged) }
        if (mainApp) {
            put(SettingsSection.SUBTITLE_RECOGNITION) {
                AppleProviderSettings(entry, ProviderFamily.ASR, providers.recognition, onChanged)
            }
            put(SettingsSection.SUBTITLE) { AppleSubtitleSettings(entry, onChanged) }
        }
        put(SettingsSection.APPEARANCE) { appearance.Controls() }
        if (search != null) {
            put(SettingsSection.OVERVIEW_CHAT) {
                AppleSearchSettings(search, providers.search, onChanged) { panel ->
                    AppleOverviewSettings(panel, onChanged)
                    if (entry is TaskEntry) AppleTaskAlerts(entry.taskHost(), revision)
                }
            }
        }
        if (configuration != null) {
            put(SettingsSection.STORAGE) {
                if (archive is VideoCachePort) AppleVideoCache(archive, transcribing, onChanged)
                AppleBackup(configuration, writeDocument) {
                    appearance.refresh()
                    onChanged()
                }
            }
        }
        if (transfer != null) put(SettingsSection.TRANSFER) { AppleTransfer(transfer, onChanged) }
        put(SettingsSection.ABOUT) { AppleAbout() }
    }
    providers.editor?.let { edit ->
        AppleProviderDialog(
            edit.saved, edit.position, edit.vault, edit.target.family, edit.presetId, preserveSelection = true,
            onSaved = { edit.close(true) }, onClose = { edit.close(false) }
        )
    }
}
