package com.biliscript.android.ui.settings

import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import com.biliscript.android.ReaderHost
import com.biliscript.android.model.MobileSettings
import com.biliscript.mobile.settings.AppearancePreferences
import org.json.JSONObject

@Composable
internal fun AppearanceSettingsPanel(
    settings: MobileSettings,
    onUpdateSettings: (JSONObject) -> Unit,
    speechHost: ReaderHost? = null,
    modifier: Modifier = Modifier
) {
    AppearancePreferences(
        settings = settings,
        onModeChange = { onUpdateSettings(JSONObject().put("readerTheme", it.wireValue)) },
        onPaletteChange = { onUpdateSettings(JSONObject().put("readerPalette", it.wireValue)) },
        onScaleChange = { onUpdateSettings(JSONObject().put("readerFontSizeScale", it)) },
        modifier = modifier,
        readingFont = { ReadingFontSettings() },
        additionalSettings = {
            QuickCompanionSettings()
            speechHost?.let { SpeechSettingsPanel(it) }
        }
    )
}
