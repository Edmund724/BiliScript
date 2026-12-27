package com.biliscript.reader

import androidx.compose.runtime.*
import com.biliscript.mobile.settings.ReadingScaleSettings
import com.biliscript.mobile.settings.ThemeSettings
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
    fun Settings(onClose: () -> Unit) {
        AppleSettingsSheet("外观与阅读", onClose) {
            ThemeSettings(mode, palette, onModeChange = {
                mode = it
                preferences.setObject(it.wireValue, forKey = "readerTheme")
            }, onPaletteChange = {
                palette = it
                preferences.setObject(it.wireValue, forKey = "readerPalette")
            })
            ReadingScaleSettings(scale.percent, scale::change)
        }
    }
}
