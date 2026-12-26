package com.biliscript.android.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialExpressiveTheme
import androidx.compose.material3.MotionScheme
import androidx.compose.material3.Shapes
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.compositeOver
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

private fun BiliScriptColors.materialShapes() = Shapes(
    extraSmall = RoundedCornerShape(BiliScriptRadius.xs),
    small = RoundedCornerShape(BiliScriptRadius.sm),
    medium = RoundedCornerShape(BiliScriptRadius.md),
    large = RoundedCornerShape(BiliScriptRadius.lg),
    largeIncreased = RoundedCornerShape(if (isEditorial) BiliScriptRadius.lg else BiliScriptRadius.xl),
    extraLarge = RoundedCornerShape(cardRadius),
    extraLargeIncreased = RoundedCornerShape(if (isEditorial) BiliScriptRadius.xl else BiliScriptRadius.panel),
    extraExtraLarge = RoundedCornerShape(if (isEditorial) BiliScriptRadius.xxl else BiliScriptRadius.panel)
)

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
    val colorScheme = remember(colors) { colors.materialColors(palette) }
    val shapes = remember(palette) { colors.materialShapes() }
    val motionScheme = remember(palette) {
        if (colors.isEditorial) MotionScheme.standard() else MotionScheme.expressive()
    }

    CompositionLocalProvider(
        LocalMouseConnected provides rememberMouseConnected(),
        LocalWindowFold provides rememberWindowFold(),
        LocalPageGutter provides BiliScriptSpacing.gutterFor(LocalConfiguration.current.screenWidthDp.dp),
        LocalBiliScriptColors provides colors,
        LocalBiliScriptPalette provides palette,
        LocalBiliScriptDark provides darkTheme,
        LocalBiliScriptTypography provides typography
    ) {
        MaterialExpressiveTheme(
            colorScheme = colorScheme,
            shapes = shapes,
            motionScheme = motionScheme,
            typography = typography.material,
            content = content
        )
    }
}
