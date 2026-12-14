package com.biliscript.android.ui.theme

import androidx.compose.runtime.Immutable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.biliscript.android.model.ReaderPalette

@Immutable
internal data class BiliScriptColors(
    val canvas: Color,
    val surface2: Color,
    val surface3: Color,
    val card: Color,
    val elevated: Color,
    val border: Color,
    val hoverFill: Color,
    val textPrimary: Color,
    val textSecondary: Color,
    val textFaint: Color,
    val accent: Color,
    val onAccent: Color,
    val timeAccent: Color,
    val accentSoft: Color,
    val success: Color,
    val warn: Color,
    val warnSoft: Color,
    val danger: Color,
    val dangerSoft: Color,
    val scrim: Color,
    val isEditorial: Boolean,
    val isDark: Boolean
)

internal val FlymeLightColors = BiliScriptColors(
    canvas = Color(0xFFF3F5F7),
    surface2 = Color(0xFFEBEDF0),
    surface3 = Color(0xFFE3E5E9),
    card = Color(0xFFFFFFFF),
    elevated = Color(0xFFF6FAFF),
    border = Color(0xFF14171C).copy(alpha = 0.11f),
    hoverFill = Color(0xFF000000).copy(alpha = 0.06f),
    textPrimary = Color(0xFF14171C),
    textSecondary = Color(0xFF4E5359),
    textFaint = Color(0xFF60646A),
    accent = Color(0xFF006CD8),
    onAccent = Color(0xFFFFFFFF),
    timeAccent = Color(0xFF185FB7),
    accentSoft = Color(0xFF006CD8).copy(alpha = 0.10f),
    success = Color(0xFF1A7533),
    warn = Color(0xFFEEA023),
    warnSoft = Color(0xFFEEA023).copy(alpha = 0.14f),
    danger = Color(0xFFBE2A27),
    dangerSoft = Color(0xFFBE2A27).copy(alpha = 0.14f),
    scrim = Color(0xFF14100C).copy(alpha = 0.28f),
    isEditorial = false,
    isDark = false
)

internal val FlymeDarkColors = BiliScriptColors(
    canvas = Color(0xFF0F1215),
    surface2 = Color(0xFF181B1F),
    surface3 = Color(0xFF23262B),
    card = Color(0xFF181B1F),
    elevated = Color(0xFF23262B),
    border = Color(0xFFEAECEF).copy(alpha = 0.12f),
    hoverFill = Color(0xFFFFFFFF).copy(alpha = 0.10f),
    textPrimary = Color(0xFFEAECEF),
    textSecondary = Color(0xFFABB0B6),
    textFaint = Color(0xFF93979D),
    accent = Color(0xFF3D9BFF),
    onAccent = Color(0xFF0F1215),
    timeAccent = Color(0xFF3D9BFF),
    accentSoft = Color(0xFF3D9BFF).copy(alpha = 0.16f),
    success = Color(0xFF60BC71),
    warn = Color(0xFFEEA023),
    warnSoft = Color(0xFFEEA023).copy(alpha = 0.14f),
    danger = Color(0xFFF16461),
    dangerSoft = Color(0xFFF16461).copy(alpha = 0.20f),
    scrim = Color(0xFF14100C).copy(alpha = 0.44f),
    isEditorial = false,
    isDark = true
)

internal val EditorialLightColors = BiliScriptColors(
    canvas = Color(0xFFFAF6F0),
    surface2 = Color(0xFFF2ECE4),
    surface3 = Color(0xFFE9E2D8),
    card = Color(0xFFF2ECE4),
    elevated = Color(0xFFFDFBF8),
    border = Color(0xFF211C17).copy(alpha = 0.13f),
    hoverFill = Color(60, 42, 24).copy(alpha = 0.07f),
    textPrimary = Color(0xFF211C17),
    textSecondary = Color(0xFF5A514A),
    textFaint = Color(0xFF6A615A),
    accent = Color(0xFF9D472C),
    onAccent = Color(0xFFFFFFFF),
    timeAccent = Color(0xFF8C3D23),
    accentSoft = Color(0xFF9D472C).copy(alpha = 0.12f),
    success = Color(0xFF4B6B51),
    warn = Color(0xFF945D10),
    warnSoft = Color(0xFF945D10).copy(alpha = 0.16f),
    danger = Color(0xFFBE2A27),
    dangerSoft = Color(0xFFBE2A27).copy(alpha = 0.14f),
    scrim = Color(0xFF14100C).copy(alpha = 0.28f),
    isEditorial = true,
    isDark = false
)

internal val EditorialDarkColors = BiliScriptColors(
    canvas = Color(0xFF171412),
    surface2 = Color(0xFF221E1B),
    surface3 = Color(0xFF2D2825),
    card = Color(0xFF221E1B),
    elevated = Color(0xFF2D2825),
    border = Color(0xFFECE7E1).copy(alpha = 0.13f),
    hoverFill = Color(255, 246, 236).copy(alpha = 0.08f),
    textPrimary = Color(0xFFECE7E1),
    textSecondary = Color(0xFFB5ACA4),
    textFaint = Color(0xFF9D958E),
    accent = Color(0xFFE08367),
    onAccent = Color(0xFF171412),
    timeAccent = Color(0xFFE08367),
    accentSoft = Color(0xFFE08367).copy(alpha = 0.16f),
    success = Color(0xFF8FAE94),
    warn = Color(0xFFE08367),
    warnSoft = Color(0xFFE08367).copy(alpha = 0.14f),
    danger = Color(0xFFF16461),
    dangerSoft = Color(0xFFF16461).copy(alpha = 0.20f),
    scrim = Color(0xFF14100C).copy(alpha = 0.44f),
    isEditorial = true,
    isDark = true
)

internal fun resolveBiliScriptColors(
    darkTheme: Boolean,
    palette: ReaderPalette
): BiliScriptColors = when (palette) {
    ReaderPalette.FLYME -> if (darkTheme) FlymeDarkColors else FlymeLightColors
    ReaderPalette.EDITORIAL -> if (darkTheme) EditorialDarkColors else EditorialLightColors
}

internal object BiliScriptRadius {
    val xs: Dp = 4.dp
    val sm: Dp = 8.dp
    val md: Dp = 12.dp
    val lg: Dp = 16.dp
    val xl: Dp = 20.dp
    val panel: Dp = 28.dp
    val pill: Dp = 999.dp
}

internal object BiliScriptSpacing {
    val xs: Dp = 4.dp
    val sm: Dp = 8.dp
    val md: Dp = 12.dp
    val lg: Dp = 16.dp
    val xl: Dp = 20.dp
    val xxl: Dp = 24.dp
}

internal val BiliScriptTouchMin: Dp = 44.dp
