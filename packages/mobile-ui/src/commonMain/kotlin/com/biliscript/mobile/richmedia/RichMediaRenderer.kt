package com.biliscript.mobile.richmedia

import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.runtime.Composable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.window.DialogProperties

internal sealed interface RichMediaRenderState {
    data object Loading : RichMediaRenderState
    data class Ready(val bitmap: ImageBitmap) : RichMediaRenderState
    data object Failed : RichMediaRenderState
}

internal interface RichMediaRenderer {
    val fullscreenProperties: DialogProperties

    @Composable
    fun formulaMeasurer(
        fontSize: TextUnit,
        color: Color,
        inline: Boolean,
        maxWidthPx: Int? = null
    ): @Composable (String) -> InlineTextContent?

    @Composable
    fun snapshot(
        spec: RichMediaBlockSpec,
        widthPx: Int,
        theme: RichMediaThemeSnapshot
    ): RichMediaRenderState
}

internal val LocalRichMediaRenderer = staticCompositionLocalOf<RichMediaRenderer?> { null }

@Composable
internal fun fullscreenMediaProperties(): DialogProperties =
    LocalRichMediaRenderer.current?.fullscreenProperties ?: DialogProperties(usePlatformDefaultWidth = false)
