package com.biliscript.mobile.richmedia

import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.remember
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import com.biliscript.mobile.theme.BiliScriptColors
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliScriptTypography

enum class RichMediaKind {
    MATH,
    MERMAID,
    SVG;

    fun wireName(): String = when (this) {
        MATH -> "math"
        MERMAID -> "mermaid"
        SVG -> "svg"
    }

    fun displayLabel(): String = when (this) {
        MATH -> "公式"
        MERMAID -> "流程图"
        SVG -> "矢量图"
    }
}

@Immutable
data class RichMediaThemeSnapshot(
    val isDark: Boolean,
    val isEditorial: Boolean,
    val canvasHex: String,
    val cardHex: String,
    val textPrimaryHex: String,
    val textSecondaryHex: String,
    val borderHex: String,
    val accentHex: String,
    val bodySize: Float,
    val bodyLineHeight: Float,
    val captionSize: Float
)

fun Color.toCssHex(): String {
    val argb = toArgb()
    val alpha = argb ushr 24
    val rgb = (argb and 0xFFFFFF).toString(16).padStart(6, '0')
    return if (alpha == 0xFF) "#$rgb" else "#$rgb" + alpha.toString(16).padStart(2, '0')
}

internal fun BiliScriptColors.toRichMediaThemeSnapshot(
    typography: BiliScriptTypography
): RichMediaThemeSnapshot = RichMediaThemeSnapshot(
    isDark = isDark,
    isEditorial = isEditorial,
    canvasHex = canvas.toCssHex(),
    cardHex = card.toCssHex(),
    textPrimaryHex = textPrimary.toCssHex(),
    textSecondaryHex = textSecondary.toCssHex(),
    borderHex = border.toCssHex(),
    accentHex = accent.toCssHex(),
    bodySize = typography.material.bodyLarge.fontSize.value,
    bodyLineHeight = typography.material.bodyLarge.lineHeight.value,
    captionSize = typography.listMetadata.fontSize.value
)

@Composable
fun rememberRichMediaThemeSnapshot(): RichMediaThemeSnapshot {
    val colors = BiliScriptTheme.colors
    val typography = BiliScriptTheme.typography
    return remember(colors, typography) {
        colors.toRichMediaThemeSnapshot(typography)
    }
}

@Immutable
data class RichMediaBlockSpec(
    val kind: RichMediaKind,
    val source: String,
    val closed: Boolean
)

sealed interface RichMediaSegment {
    @Immutable
    data class Text(val content: String) : RichMediaSegment

    @Immutable
    data class Block(val spec: RichMediaBlockSpec) : RichMediaSegment
}
