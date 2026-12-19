package com.biliscript.android.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.biliscript.android.model.ReaderFontScale
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderThemeMode

internal val LocalBiliScriptColors = staticCompositionLocalOf { FlymeLightColors }
private val LocalBiliScriptPalette = staticCompositionLocalOf { ReaderPalette.FLYME }
private val LocalBiliScriptDark = staticCompositionLocalOf { false }
private val LocalBiliScriptTypography = staticCompositionLocalOf {
    BiliScriptTypography(ReaderPalette.FLYME, ReaderFontScale.DEFAULT)
}

internal val LocalPageGutter = staticCompositionLocalOf { BiliScriptSpacing.gutter }

internal object BiliScriptTheme {
    val pageGutter: Dp
        @Composable
        @ReadOnlyComposable
        get() = LocalPageGutter.current

    val colors: BiliScriptColors
        @Composable
        @ReadOnlyComposable
        get() = LocalBiliScriptColors.current

    val palette: ReaderPalette
        @Composable
        @ReadOnlyComposable
        get() = LocalBiliScriptPalette.current

    val isDark: Boolean
        @Composable
        @ReadOnlyComposable
        get() = LocalBiliScriptDark.current

    val typography: BiliScriptTypography
        @Composable
        @ReadOnlyComposable
        get() = LocalBiliScriptTypography.current
}

internal fun resolveDarkTheme(mode: ReaderThemeMode, systemDark: Boolean): Boolean = when (mode) {
    ReaderThemeMode.SYSTEM -> systemDark
    ReaderThemeMode.LIGHT -> false
    ReaderThemeMode.DARK -> true
}

private fun buildMaterialColorScheme(colors: BiliScriptColors): ColorScheme =
    if (colors.isDark) {
        darkColorScheme(
            primary = colors.accent,
            onPrimary = colors.onAccent,
            primaryContainer = colors.accentSoft,
            onPrimaryContainer = colors.tintedAccentText,
            secondary = colors.timeAccent,
            onSecondary = colors.onAccent,
            secondaryContainer = colors.surface3,
            onSecondaryContainer = colors.textPrimary,
            tertiary = colors.success,
            onTertiary = colors.onAccent,
            background = colors.canvas,
            onBackground = colors.textPrimary,
            surface = colors.card,
            onSurface = colors.textPrimary,
            surfaceVariant = colors.surface2,
            onSurfaceVariant = colors.textSecondary,
            surfaceContainerLowest = colors.canvas,
            surfaceContainerLow = colors.surface2,
            surfaceContainer = colors.card,
            surfaceContainerHigh = colors.surface3,
            surfaceContainerHighest = colors.elevated,
            outline = colors.border,
            outlineVariant = colors.border,
            error = colors.danger,
            onError = colors.onAccent,
            errorContainer = colors.dangerSoft,
            onErrorContainer = colors.danger,
            scrim = colors.scrim
        )
    } else {
        lightColorScheme(
            primary = colors.accent,
            onPrimary = colors.onAccent,
            primaryContainer = colors.accentSoft,
            onPrimaryContainer = colors.tintedAccentText,
            secondary = colors.timeAccent,
            onSecondary = colors.onAccent,
            secondaryContainer = colors.surface3,
            onSecondaryContainer = colors.textPrimary,
            tertiary = colors.success,
            onTertiary = Color.White,
            background = colors.canvas,
            onBackground = colors.textPrimary,
            surface = colors.card,
            onSurface = colors.textPrimary,
            surfaceVariant = colors.surface2,
            onSurfaceVariant = colors.textSecondary,
            surfaceContainerLowest = colors.canvas,
            surfaceContainerLow = colors.surface2,
            surfaceContainer = colors.card,
            surfaceContainerHigh = colors.surface3,
            surfaceContainerHighest = colors.elevated,
            outline = colors.border,
            outlineVariant = colors.border,
            error = colors.danger,
            onError = Color.White,
            errorContainer = colors.dangerSoft,
            onErrorContainer = colors.danger,
            scrim = colors.scrim
        )
    }

@Composable
internal fun BiliScriptTheme(
    mode: ReaderThemeMode,
    palette: ReaderPalette,
    fontSizeScale: Int = ReaderFontScale.DEFAULT,
    content: @Composable () -> Unit
) {
    val darkTheme = resolveDarkTheme(mode, isSystemInDarkTheme())
    val colors = resolveBiliScriptColors(darkTheme, palette)
    val typography = remember(palette, fontSizeScale) {
        BiliScriptTypography(palette, fontSizeScale)
    }
    val colorScheme = buildMaterialColorScheme(colors)

    CompositionLocalProvider(
        LocalMouseConnected provides rememberMouseConnected(),
        LocalWindowFold provides rememberWindowFold(),
        LocalPageGutter provides BiliScriptSpacing.gutterFor(LocalConfiguration.current.screenWidthDp.dp),
        LocalBiliScriptColors provides colors,
        LocalBiliScriptPalette provides palette,
        LocalBiliScriptDark provides darkTheme,
        LocalBiliScriptTypography provides typography
    ) {
        MaterialTheme(
            colorScheme = colorScheme,
            typography = typography.material,
            content = content
        )
    }
}
