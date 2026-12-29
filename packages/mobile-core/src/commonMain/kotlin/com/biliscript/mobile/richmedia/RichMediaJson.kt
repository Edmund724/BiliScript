package com.biliscript.mobile.richmedia

import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject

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

internal fun encodeRichMediaPayload(
    kind: String, source: String, width: Int, theme: RichMediaThemeSnapshot
) = buildJsonObject {
    put("kind", kind)
    put("source", source)
    put("maxWidthPx", width)
    putJsonObject("theme") {
        put("isDark", theme.isDark)
        put("isEditorial", theme.isEditorial)
        put("canvas", theme.canvasHex)
        put("card", theme.cardHex)
        put("textPrimary", theme.textPrimaryHex)
        put("textSecondary", theme.textSecondaryHex)
        put("border", theme.borderHex)
        put("accent", theme.accentHex)
        put("bodySize", theme.bodySize.toDouble())
        put("bodyLineHeight", theme.bodyLineHeight.toDouble())
        put("captionSize", theme.captionSize.toDouble())
    }
}.toString()
