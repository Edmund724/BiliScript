package com.biliscript.reader

import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliSecondaryButton
import kotlinx.coroutines.CancellationException
import platform.Foundation.NSUserDefaults

private const val SUBTITLE_SETTINGS = "subtitlePreferences"

private fun savePreferences(value: SubtitlePreferences) {
    NSUserDefaults.standardUserDefaults.setObject(subtitleJson.encodeToString(value), forKey = SUBTITLE_SETTINGS)
}

internal fun appleSubtitlePreferences(saved: SavedModels? = null): SubtitlePreferences {
    val record = NSUserDefaults.standardUserDefaults.stringForKey(SUBTITLE_SETTINGS)
    if (record == null && saved != null) return SubtitlePreferences.initial(saved).also(::savePreferences)
    if (record != null) {
        try {
            return subtitleJson.decodeFromString(record)
        } catch (_: IllegalArgumentException) {
            // 偏好损坏时不擅自改用其他平台。
        }
    }
    return SubtitlePreferences(providerId = "", model = "")
}

internal fun saveAppleTranslationLanguage(language: String) {
    savePreferences(appleSubtitlePreferences().copy(targetLanguage = language))
}

@Composable
internal fun AppleSubtitleSettings(entry: VideoEntry, onChanged: () -> Unit) {
    var attempt by remember { mutableIntStateOf(0) }
    val saved = remember(entry, attempt) { entry.models(false).readModels() }
    var value by remember(saved) { mutableStateOf(appleSubtitlePreferences(saved)) }
    var catalog by remember(saved) { mutableStateOf<SubtitleCatalog?>(null) }
    var failed by remember(saved) { mutableStateOf(false) }
    LaunchedEffect(saved, attempt) {
        failed = false
        if (saved == null) return@LaunchedEffect
        try {
            catalog = appleConfiguration { subtitleCatalog(saved) }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            failed = true
        }
    }
    val menu = catalog
    when {
        failed || saved == null -> {
            Text("无法读取字幕配置，请解锁设备后重试。", color = BiliScriptTheme.colors.danger)
            BiliSecondaryButton("重试", { attempt++ })
        }
        menu == null -> CircularProgressIndicator()
        else -> SubtitlePreferencePanel(saved, menu, value) {
            savePreferences(it)
            value = it
            onChanged()
        }
    }
}
