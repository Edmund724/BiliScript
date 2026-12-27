package com.biliscript.mobile.theme

import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderColors
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.SliderState
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier

internal fun materialSliderState(value: Float, steps: Int, range: ClosedFloatingPointRange<Float>) =
    SliderState(value, steps, range)

@Composable
internal fun MaterialSliderThumb(
    interactionSource: MutableInteractionSource,
    modifier: Modifier,
    colors: SliderColors,
    enabled: Boolean
) = SliderDefaults.Thumb(
    interactionSource = interactionSource,
    isVertical = false,
    modifier = modifier,
    colors = colors,
    enabled = enabled
)

@Composable
internal fun MaterialSlider(
    state: SliderState,
    onValueChange: (Float) -> Unit,
    enabled: Boolean,
    onValueChangeFinished: (() -> Unit)?,
    modifier: Modifier,
    interactionSource: MutableInteractionSource,
    colors: SliderColors,
    thumb: @Composable (SliderState) -> Unit,
    track: @Composable (SliderState) -> Unit
) {
    Slider(
        state = state,
        onValueChange = onValueChange,
        enabled = enabled,
        onValueChangeFinished = onValueChangeFinished,
        modifier = modifier,
        interactionSource = interactionSource,
        colors = colors,
        thumb = thumb,
        track = track
    )
}
