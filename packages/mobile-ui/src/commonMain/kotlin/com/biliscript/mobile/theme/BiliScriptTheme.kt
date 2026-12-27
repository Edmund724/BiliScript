package com.biliscript.mobile.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.unit.Dp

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

private fun BiliScriptColors.materialColors(palette: ReaderPalette): ColorScheme {
    val inverse = resolveBiliScriptColors(!isDark, palette)
    val fixed = if (isDark) inverse else this
    return ColorScheme(
        primary = accent,
        onPrimary = onAccent,
        primaryContainer = accentSoft.compositeOver(card),
        onPrimaryContainer = tintedAccentText,
        inversePrimary = inverse.accent,
        secondary = timeAccent,
        onSecondary = onAccent,
        secondaryContainer = surface3,
        onSecondaryContainer = textPrimary,
        tertiary = success,
        onTertiary = onAccent,
        tertiaryContainer = success.copy(alpha = accentSoft.alpha).compositeOver(card),
        onTertiaryContainer = textPrimary,
        background = canvas,
        onBackground = textPrimary,
        surface = card,
        onSurface = textPrimary,
        surfaceVariant = surface2,
        onSurfaceVariant = textSecondary,
        surfaceTint = accent,
        inverseSurface = inverse.card,
        inverseOnSurface = inverse.textPrimary,
        surfaceBright = if (isDark) elevated else card,
        surfaceDim = if (isDark) canvas else surface3,
        surfaceContainerLowest = canvas,
        surfaceContainerLow = surface2,
        surfaceContainer = card,
        surfaceContainerHigh = elevated,
        surfaceContainerHighest = surface3,
        outline = textFaint,
        outlineVariant = border,
        error = danger,
        onError = onAccent,
        errorContainer = dangerSoft.compositeOver(card),
        onErrorContainer = textPrimary,
        scrim = scrim,
        primaryFixed = fixed.accentSoft.compositeOver(fixed.card),
        primaryFixedDim = fixed.accentSoft.compositeOver(fixed.surface3),
        onPrimaryFixed = fixed.textPrimary,
        onPrimaryFixedVariant = fixed.textSecondary,
        secondaryFixed = fixed.surface2,
        secondaryFixedDim = fixed.surface3,
        onSecondaryFixed = fixed.textPrimary,
        onSecondaryFixedVariant = fixed.textSecondary,
        tertiaryFixed = fixed.success.copy(alpha = fixed.accentSoft.alpha).compositeOver(fixed.card),
        tertiaryFixedDim = fixed.success.copy(alpha = fixed.accentSoft.alpha).compositeOver(fixed.surface3),
        onTertiaryFixed = fixed.textPrimary,
        onTertiaryFixedVariant = fixed.textSecondary
    )
}

internal fun BiliScriptColors.materialShapes() = Shapes(
    extraSmall = RoundedCornerShape(BiliScriptRadius.xs),
    small = RoundedCornerShape(BiliScriptRadius.sm),
    medium = RoundedCornerShape(BiliScriptRadius.md),
    large = RoundedCornerShape(BiliScriptRadius.lg),
    extraLarge = RoundedCornerShape(cardRadius)
)

@Composable
internal fun MobileTheme(
    mode: ReaderThemeMode,
    palette: ReaderPalette,
    windowWidth: Dp,
    fontSizeScale: Int = ReaderFontScale.DEFAULT,
    shapes: (BiliScriptColors) -> Shapes = { it.materialShapes() },
    emphasis: (BiliScriptTypography) -> Typography = { it.material },
    content: @Composable () -> Unit
) {
    val darkTheme = resolveDarkTheme(mode, isSystemInDarkTheme())
    val colors = resolveBiliScriptColors(darkTheme, palette)
    val typography = remember(palette, fontSizeScale) {
        BiliScriptTypography(palette, fontSizeScale)
    }
    val colorScheme = remember(colors) { colors.materialColors(palette) }
    val materialShapes = remember(palette, shapes) { shapes(colors) }
    val materialType = remember(typography, emphasis) { emphasis(typography) }
    CompositionLocalProvider(
        LocalPageGutter provides BiliScriptSpacing.gutterFor(windowWidth),
        LocalBiliScriptColors provides colors,
        LocalBiliScriptPalette provides palette,
        LocalBiliScriptDark provides darkTheme,
        LocalBiliScriptTypography provides typography
    ) {
        MaterialTheme(
            colorScheme = colorScheme,
            shapes = materialShapes,
            typography = materialType,
            content = content
        )
    }
}
