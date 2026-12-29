package com.biliscript.mobile.richmedia

import androidx.compose.runtime.Immutable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb

enum class RichMediaKind {
    MATH,
    MERMAID,
    SVG;

    fun wireName(): String = when (this) {
        MATH -> "math"
        MERMAID -> "mermaid"
        SVG -> "svg"
    }
}

fun Color.toCssHex(): String {
    val argb = toArgb()
    val alpha = argb ushr 24
    val rgb = (argb and 0xFFFFFF).toString(16).padStart(6, '0')
    return if (alpha == 0xFF) "#$rgb" else "#$rgb" + alpha.toString(16).padStart(2, '0')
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
