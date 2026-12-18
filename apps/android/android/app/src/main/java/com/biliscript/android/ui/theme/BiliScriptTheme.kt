package com.biliscript.android.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderThemeMode

internal val LocalBiliScriptColors = staticCompositionLocalOf { FlymeLightColors }
private val LocalBiliScriptPalette = staticCompositionLocalOf { ReaderPalette.FLYME }
private val LocalBiliScriptDark = staticCompositionLocalOf { false }
private val LocalBiliScriptFontScale = staticCompositionLocalOf { 1.0f }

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

    val fontScale: Float
        @Composable
        @ReadOnlyComposable
        get() = LocalBiliScriptFontScale.current
}

internal fun resolveDarkTheme(mode: ReaderThemeMode, systemDark: Boolean): Boolean = when (mode) {
    ReaderThemeMode.SYSTEM -> systemDark
    ReaderThemeMode.LIGHT -> false
    ReaderThemeMode.DARK -> true
}

internal fun buildBiliScriptTypography(
    palette: ReaderPalette,
    fontSizeScale: Int = 100
): Typography {
    val scale = fontSizeScale.coerceIn(70, 130) / 100f
    val headingFamily = if (palette == ReaderPalette.EDITORIAL) FontFamily.Serif else FontFamily.SansSerif
    val bodyFamily = FontFamily.SansSerif

    fun scaled(baseSp: Float, minSp: Float = 12f) = (baseSp * scale).coerceAtLeast(minSp).sp

    return Typography(
        displayLarge = TextStyle(
            fontFamily = headingFamily,
            fontWeight = FontWeight.SemiBold,
            fontSize = scaled(32f, 24f),
            lineHeight = scaled(40f, 30f),
            letterSpacing = (-0.015).em
        ),
        displayMedium = TextStyle(
            fontFamily = headingFamily,
            fontWeight = FontWeight.SemiBold,
            fontSize = scaled(28f, 22f),
            lineHeight = scaled(36f, 28f),
            letterSpacing = (-0.015).em
        ),
        displaySmall = TextStyle(
            fontFamily = headingFamily,
            fontWeight = FontWeight.SemiBold,
            fontSize = scaled(24f, 19f),
            lineHeight = scaled(32f, 25f),
            letterSpacing = (-0.015).em
        ),
        headlineLarge = TextStyle(
            fontFamily = headingFamily,
            fontWeight = FontWeight.SemiBold,
            fontSize = scaled(22f, 18f),
            lineHeight = scaled(30f, 24f),
            letterSpacing = (-0.015).em
        ),
        headlineMedium = TextStyle(
            fontFamily = headingFamily,
            fontWeight = FontWeight.SemiBold,
            fontSize = scaled(20f, 16f),
            lineHeight = scaled(28f, 22f),
            letterSpacing = (-0.015).em
        ),
        headlineSmall = TextStyle(
            fontFamily = headingFamily,
            fontWeight = FontWeight.SemiBold,
            fontSize = scaled(18f, 15f),
            lineHeight = scaled(25f, 21f),
            letterSpacing = (-0.015).em
        ),
        titleLarge = TextStyle(
            fontFamily = headingFamily,
            fontWeight = FontWeight.SemiBold,
            fontSize = scaled(17f, 15f),
            lineHeight = scaled(24f, 21f),
            letterSpacing = (-0.015).em
        ),
        titleMedium = TextStyle(
            fontFamily = headingFamily,
            fontWeight = FontWeight.Medium,
            fontSize = scaled(15f, 13f),
            lineHeight = scaled(22f, 19f)
        ),
        titleSmall = TextStyle(
            fontFamily = headingFamily,
            fontWeight = FontWeight.Medium,
            fontSize = scaled(13f, 12f),
            lineHeight = scaled(19f, 17f)
        ),
        bodyLarge = TextStyle(
            fontFamily = bodyFamily,
            fontWeight = FontWeight.Normal,
            fontSize = scaled(15f, 12f),
            lineHeight = scaled(23f, 19f)
        ),
        bodyMedium = TextStyle(
            fontFamily = bodyFamily,
            fontWeight = FontWeight.Normal,
            fontSize = scaled(14f, 12f),
            lineHeight = scaled(21f, 18f)
        ),
        bodySmall = TextStyle(
            fontFamily = bodyFamily,
            fontWeight = FontWeight.Normal,
            fontSize = scaled(12f, 12f),
            lineHeight = scaled(17f, 16f)
        ),
        labelLarge = TextStyle(
            fontFamily = bodyFamily,
            fontWeight = FontWeight.Medium,
            fontSize = scaled(14f, 12f),
            lineHeight = scaled(20f, 17f)
        ),
        labelMedium = TextStyle(
            fontFamily = bodyFamily,
            fontWeight = FontWeight.Medium,
            fontSize = scaled(12f, 12f),
            lineHeight = scaled(16f, 16f)
        ),
        labelSmall = TextStyle(
            fontFamily = bodyFamily,
            fontWeight = FontWeight.Medium,
            fontSize = 12.sp,
            lineHeight = 16.sp,
            letterSpacing = 0.04.em
        )
    )
}

internal fun editorialQuoteStyle(
    palette: ReaderPalette,
    fontSizeScale: Int = 100
): TextStyle {
    val scale = fontSizeScale.coerceIn(70, 130) / 100f
    return TextStyle(
        fontFamily = if (palette == ReaderPalette.EDITORIAL) FontFamily.Serif else FontFamily.SansSerif,
        fontWeight = FontWeight.Normal,
        fontSize = (15f * scale).coerceAtLeast(12f).sp,
        lineHeight = (24f * scale).coerceAtLeast(19f).sp
    )
}

internal fun tabularNumberStyle(base: TextStyle): TextStyle =
    base.copy(fontFeatureSettings = "tnum")

internal fun tabularMonospaceStyle(base: TextStyle): TextStyle =
    base.copy(fontFamily = FontFamily.Monospace, fontFeatureSettings = "tnum")

internal fun codeTextStyle(base: TextStyle): TextStyle =
    base.copy(fontFamily = FontFamily.Monospace)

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
    fontSizeScale: Int = 100,
    content: @Composable () -> Unit
) {
    val darkTheme = resolveDarkTheme(mode, isSystemInDarkTheme())
    val colors = resolveBiliScriptColors(darkTheme, palette)
    val clampedScale = fontSizeScale.coerceIn(70, 130)
    val typography = buildBiliScriptTypography(palette, clampedScale)
    val colorScheme = buildMaterialColorScheme(colors)

    CompositionLocalProvider(
        LocalMouseConnected provides rememberMouseConnected(),
        LocalWindowFold provides rememberWindowFold(),
        LocalPageGutter provides BiliScriptSpacing.gutterFor(LocalConfiguration.current.screenWidthDp.dp),
        LocalBiliScriptColors provides colors,
        LocalBiliScriptPalette provides palette,
        LocalBiliScriptDark provides darkTheme,
        LocalBiliScriptFontScale provides (clampedScale / 100f)
    ) {
        MaterialTheme(
            colorScheme = colorScheme,
            typography = typography,
            content = content
        )
    }
}
