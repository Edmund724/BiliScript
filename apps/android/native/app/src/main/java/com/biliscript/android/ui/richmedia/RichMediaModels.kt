package com.biliscript.android.ui.richmedia

import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.remember
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import com.biliscript.android.ui.theme.BiliScriptColors
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTypography
import org.json.JSONObject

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
) {
    fun toJsonObject(): JSONObject = JSONObject().apply {
        put("isDark", isDark)
        put("isEditorial", isEditorial)
        put("canvas", canvasHex)
        put("card", cardHex)
        put("textPrimary", textPrimaryHex)
        put("textSecondary", textSecondaryHex)
        put("border", borderHex)
        put("accent", accentHex)
        put("bodySize", bodySize.toDouble())
        put("bodyLineHeight", bodyLineHeight.toDouble())
        put("captionSize", captionSize.toDouble())
    }
}

fun Color.toCssHex(): String {
    val argb = toArgb()
    val alpha = (argb ushr 24) and 0xFF
    val red = (argb ushr 16) and 0xFF
    val green = (argb ushr 8) and 0xFF
    val blue = argb and 0xFF
    return if (alpha == 0xFF) {
        String.format("#%02x%02x%02x", red, green, blue)
    } else {
        String.format("#%02x%02x%02x%02x", red, green, blue, alpha)
    }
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
