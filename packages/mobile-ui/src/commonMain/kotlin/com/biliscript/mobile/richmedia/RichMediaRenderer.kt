package com.biliscript.mobile.richmedia

import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.runtime.Composable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.window.DialogProperties

internal interface RichMediaRenderer {
    val fullscreenProperties: DialogProperties

    @Composable
    fun formulaMeasurer(
        fontSize: TextUnit,
        color: Color,
        inline: Boolean,
        maxWidthPx: Int? = null
    ): @Composable (String) -> InlineTextContent?
}

internal val LocalRichMediaRenderer = staticCompositionLocalOf<RichMediaRenderer?> { null }

@Composable
internal fun fullscreenMediaProperties(): DialogProperties =
    LocalRichMediaRenderer.current?.fullscreenProperties ?: DialogProperties(usePlatformDefaultWidth = false)
