package com.biliscript.mobile.theme

import androidx.compose.runtime.Immutable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

internal enum class ReaderThemeMode(val wireValue: String) {
    SYSTEM("system"),
    LIGHT("light"),
    DARK("dark");

    companion object {
        fun fromWire(value: String?): ReaderThemeMode = when (value) {
            "light" -> LIGHT
            "dark" -> DARK
            else -> SYSTEM
        }
    }
}

internal enum class ReaderPalette(val wireValue: String) {
    FLYME("flyme"),
    EDITORIAL("editorial");

    companion object {
        fun fromWire(value: String?): ReaderPalette =
            if (value == "editorial") EDITORIAL else FLYME
    }
}

internal object ReaderFontScale {
    const val DEFAULT = 100
    val range = 70..130
}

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
    val tintedAccentText: Color,
    val accentSoft: Color,
    val success: Color,
    val warn: Color,
    val warnSoft: Color,
    val danger: Color,
    val dangerSoft: Color,
    val scrim: Color,
    val pillTrackBg: Color,
    val pillTrackBorder: Color,
    val pillTrackHasShadow: Boolean,
    val pillIndicatorTop: Color,
    val pillIndicatorBottom: Color,
    val pillIndicatorBorder: Color,
    val pillActiveText: Color,
    val pillInactiveText: Color,
    val isEditorial: Boolean,
    val isDark: Boolean
) {
    val mistTop: Color
        get() = if (isDark) Color(0xFF161C26) else Color(0xFFEFF6FB)
    val divider: Color
        get() = border.copy(alpha = (border.alpha * 0.78f).coerceAtLeast(0.06f))
    val coverBadge: Color get() = scrim.copy(alpha = 0.78f)
    val onCoverBadge: Color get() = Color.White
    val toast: Color get() = Color.Black
    val onToast: Color get() = Color.White
    val chartSeries: List<Color> = if (isDark) {
        listOf(accent, success, warn, Color(0xFFA78BFA), Color(0xFFFB923C), danger)
    } else {
        listOf(accent, success, warn, Color(0xFF6B46C1), Color(0xFFC05621), danger)
    }
}

internal val FlymeLightColors = BiliScriptColors(
    canvas = Color(0xFFF9FAFB),
    surface2 = Color(0xFFF3F4F6),
    surface3 = Color(0xFFE6E8EB),
    card = Color(0xFFFFFFFF),
    elevated = Color(0xFFFFFFFF),
    border = Color(0xFF14171C).copy(alpha = 0.11f),
    hoverFill = Color(0xFF000000).copy(alpha = 0.06f),
    textPrimary = Color(0xFF14171C),
    textSecondary = Color(0xFF4E5359),
    textFaint = Color(0xFF60646A),
    accent = Color(0xFF006CD8),
    onAccent = Color(0xFFFFFFFF),
    timeAccent = Color(0xFF185FB7),
    tintedAccentText = Color(0xFF185FB7),
    accentSoft = Color(0xFF006CD8).copy(alpha = 0.12f),
    success = Color(0xFF1A7533),
    warn = Color(0xFF945D10),
    warnSoft = Color(0xFF945D10).copy(alpha = 0.14f),
    danger = Color(0xFFBE2A27),
    dangerSoft = Color(0xFFBE2A27).copy(alpha = 0.14f),
    scrim = Color(0xFF14100C).copy(alpha = 0.28f),
    pillTrackBg = Color(0xFFFFFFFF).copy(alpha = 0.54f),
    pillTrackBorder = Color(0xFF0F172A).copy(alpha = 0.08f),
    pillTrackHasShadow = true,
    pillIndicatorTop = Color(0xFF0F172A).copy(alpha = 0.06f),
    pillIndicatorBottom = Color(0xFF0F172A).copy(alpha = 0.06f),
    pillIndicatorBorder = Color.Transparent,
    pillActiveText = Color(0xFF14171C),
    pillInactiveText = Color(0xFF4E5359),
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
    tintedAccentText = Color(0xFF8BBFF8),
    accentSoft = Color(0xFF3D9BFF).copy(alpha = 0.16f),
    success = Color(0xFF60BC71),
    warn = Color(0xFFEEA023),
    warnSoft = Color(0xFFEEA023).copy(alpha = 0.14f),
    danger = Color(0xFFF16461),
    dangerSoft = Color(0xFFF16461).copy(alpha = 0.20f),
    scrim = Color(0xFF14100C).copy(alpha = 0.44f),
    pillTrackBg = Color(0xFF181B1F).copy(alpha = 0.60f),
    pillTrackBorder = Color(0xFFFFFFFF).copy(alpha = 0.12f),
    pillTrackHasShadow = false,
    pillIndicatorTop = Color(0xFFFFFFFF).copy(alpha = 0.12f),
    pillIndicatorBottom = Color(0xFFFFFFFF).copy(alpha = 0.12f),
    pillIndicatorBorder = Color.Transparent,
    pillActiveText = Color(0xFFEAECEF),
    pillInactiveText = Color(0xFFABB0B6),
    isEditorial = false,
    isDark = true
)

internal val EditorialLightColors = BiliScriptColors(
    canvas = Color(0xFFFAF9F5),
    surface2 = Color(0xFFF0EEE6),
    surface3 = Color(0xFFE8E6DC),
    card = Color(0xFFFFFFFF),
    elevated = Color(0xFFFFFFFF),
    border = Color(0xFF141413).copy(alpha = 0.10f),
    hoverFill = Color(20, 20, 19).copy(alpha = 0.06f),
    textPrimary = Color(0xFF141413),
    textSecondary = Color(0xFF4A4945),
    textFaint = Color(0xFF65645F),
    accent = Color(0xFFB85332),
    onAccent = Color(0xFFFFFFFF),
    timeAccent = Color(0xFFAE4D2E),
    tintedAccentText = Color(0xFFA64628),
    accentSoft = Color(0xFFB85332).copy(alpha = 0.11f),
    success = Color(0xFF4B6B51),
    warn = Color(0xFF945D10),
    warnSoft = Color(0xFF945D10).copy(alpha = 0.16f),
    danger = Color(0xFFBE2A27),
    dangerSoft = Color(0xFFBE2A27).copy(alpha = 0.14f),
    scrim = Color(0xFF14100C).copy(alpha = 0.28f),
    pillTrackBg = Color(0xFFFFFFFF),
    pillTrackBorder = Color(0xFF141413).copy(alpha = 0.10f),
    pillTrackHasShadow = false,
    pillIndicatorTop = Color(0xFFB85332).copy(alpha = 0.11f),
    pillIndicatorBottom = Color(0xFFB85332).copy(alpha = 0.11f),
    pillIndicatorBorder = Color.Transparent,
    pillActiveText = Color(0xFFA64628),
    pillInactiveText = Color(0xFF4A4945),
    isEditorial = true,
    isDark = false
)

internal val EditorialDarkColors = BiliScriptColors(
    canvas = Color(0xFF262624),
    surface2 = Color(0xFF30302E),
    surface3 = Color(0xFF383733),
    card = Color(0xFF30302E),
    elevated = Color(0xFF383733),
    border = Color(0xFFF0EEE6).copy(alpha = 0.12f),
    hoverFill = Color(240, 238, 230).copy(alpha = 0.08f),
    textPrimary = Color(0xFFF0EEE6),
    textSecondary = Color(0xFFC2C0B6),
    textFaint = Color(0xFFA8A69D),
    accent = Color(0xFFE4886A),
    onAccent = Color(0xFF262624),
    timeAccent = Color(0xFFE4886A),
    tintedAccentText = Color(0xFFE9B6A2),
    accentSoft = Color(0xFFE4886A).copy(alpha = 0.16f),
    success = Color(0xFF8FAE94),
    warn = Color(0xFFE4886A),
    warnSoft = Color(0xFFE4886A).copy(alpha = 0.14f),
    danger = Color(0xFFF66C6D),
    dangerSoft = Color(0xFFF66C6D).copy(alpha = 0.20f),
    scrim = Color(0xFF14100C).copy(alpha = 0.44f),
    pillTrackBg = Color(0xFF30302E),
    pillTrackBorder = Color(0xFFF0EEE6).copy(alpha = 0.12f),
    pillTrackHasShadow = false,
    pillIndicatorTop = Color(0xFFE4886A).copy(alpha = 0.16f),
    pillIndicatorBottom = Color(0xFFE4886A).copy(alpha = 0.16f),
    pillIndicatorBorder = Color.Transparent,
    pillActiveText = Color(0xFFE9B6A2),
    pillInactiveText = Color(0xFFC2C0B6),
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
    val xxl: Dp = 24.dp
    val panel: Dp = 28.dp
    val pill: Dp = 999.dp
}

internal val BiliScriptColors.cardRadius: Dp
    get() = if (isEditorial) 18.dp else BiliScriptRadius.xxl

internal val BiliScriptColors.inputRadius: Dp
    get() = if (isEditorial) BiliScriptRadius.xl else BiliScriptRadius.xxl

internal val BiliScriptColors.multilineInputRadius: Dp
    get() = if (isEditorial) BiliScriptRadius.lg else BiliScriptRadius.xl

internal fun concentricRadius(outer: Dp, inset: Dp): Dp =
    (outer - inset).coerceAtLeast(0.dp)

internal object BiliScriptSpacing {
    val xs: Dp = 4.dp
    val sm: Dp = 8.dp
    val md: Dp = 12.dp
    val lg: Dp = 16.dp
    val xl: Dp = 20.dp
    val xxl: Dp = 24.dp

    val detail = xs
    val related = sm
    val item = md
    val group = lg
    val section = xxl
    val gutter = lg
    val gutterCompact = md

    fun gutterFor(width: Dp): Dp = if (width <= 340.dp) gutterCompact else gutter
}

internal val BiliMenuIconSize = 21.dp
internal val BiliMenuTextIndent = BiliScriptSpacing.group + BiliMenuIconSize + BiliScriptSpacing.item
internal val BiliScriptTouchMin: Dp = 44.dp
internal val ControlTouchMin = 48.dp
internal val MediumButtonHeight = 56.dp
