package com.biliscript.mobile.theme

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.SliderState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.hapticfeedback.HapticFeedback
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.PointerIcon
import androidx.compose.ui.input.pointer.pointerHoverIcon
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp

internal val LocalSliderCursor = staticCompositionLocalOf { PointerIcon.Hand }

internal val BiliScriptColors.dialogShape
    get() = RoundedCornerShape(if (isEditorial) BiliScriptRadius.xl else BiliScriptRadius.panel)

private val InsetSliderDiameter = 30.dp

@Composable
private fun InsetSliderTrack(state: SliderState, enabled: Boolean) {
    val colors = BiliScriptTheme.colors
    val background = if (colors.isDark) colors.surface3 else colors.surface2
    val fill = if (enabled) colors.accent else colors.textFaint.copy(alpha = 0.35f)
    Spacer(
        Modifier.fillMaxWidth().height(InsetSliderDiameter).drawBehind {
            // Material 的轨道只覆盖滑块中心可移动的范围，两端各补半个滑块。
            val radius = size.height / 2
            val corners = CornerRadius(radius)
            val width = size.width + size.height
            val filled = size.height + size.width * state.coercedValueAsFraction
            val start = if (layoutDirection == LayoutDirection.Rtl) width - filled else 0f
            drawRoundRect(background, Offset(-radius, 0f), Size(width, size.height), corners)
            drawRoundRect(fill, Offset(start - radius, 0f), Size(filled, size.height), corners)
        }
    )
}

@Composable
internal fun BiliSlider(
    value: Float,
    onValueChange: (Float) -> Unit,
    valueRange: ClosedFloatingPointRange<Float>,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    steps: Int = 0,
    insetThumb: Boolean = false,
    onValueChangeFinished: (() -> Unit)? = null
) {
    val colors = BiliScriptTheme.colors
    val haptic = LocalHapticFeedback.current
    val state = remember(steps, valueRange) {
        // 导入的字号可以落在两档之间，仅用户操作时吸附到刻度。
        materialSliderState(value, steps, valueRange).apply { shouldAutoSnap = false }
    }
    state.value = value.coerceIn(valueRange)
    val midpoint = (valueRange.start + valueRange.endInclusive) / 2
    val interactionSource = remember { MutableInteractionSource() }
    val sliderColors = SliderDefaults.colors(
        activeTrackColor = colors.accent,
        inactiveTrackColor = colors.surface3,
        activeTickColor = colors.onAccent,
        inactiveTickColor = colors.textFaint
    )

    MaterialSlider(
        state = state,
        onValueChange = { next ->
            if (steps > 0 || (value < midpoint) != (next < midpoint)) {
                haptic.performHapticFeedback(HapticFeedbackType.SegmentFrequentTick)
            }
            onValueChange(next)
        },
        enabled = enabled,
        onValueChangeFinished = onValueChangeFinished,
        modifier = modifier.fillMaxWidth()
            .pointerHoverIcon(if (enabled) LocalSliderCursor.current else PointerIcon.Default),
        interactionSource = interactionSource,
        colors = sliderColors,
        thumb = {
            // Slider 用滑块柄与轨道的实际高度决定手势区域，外层最小尺寸只会增加留白。
            val thumb = Modifier.height(ControlTouchMin).wrapContentHeight()
            if (insetThumb) {
                Spacer(
                    thumb.size(InsetSliderDiameter).padding(BiliScriptSpacing.detail)
                        .background(if (enabled) Color.White else colors.card, CircleShape)
                )
            } else {
                MaterialSliderThumb(interactionSource, thumb, sliderColors, enabled)
            }
        },
        track = {
            if (insetThumb) InsetSliderTrack(it, enabled)
            else SliderDefaults.Track(sliderState = it, enabled = enabled, colors = sliderColors)
        }
    )
}

internal fun HapticFeedback.performToggleFeedback(checked: Boolean) {
    performHapticFeedback(if (checked) HapticFeedbackType.ToggleOn else HapticFeedbackType.ToggleOff)
}

@Composable
internal fun BiliSwitch(
    checked: Boolean,
    onCheckedChange: ((Boolean) -> Unit)?,
    modifier: Modifier = Modifier,
    enabled: Boolean = true
) {
    val colors = BiliScriptTheme.colors
    val haptic = LocalHapticFeedback.current
    val highContrast = LocalVisualPreferences.current.highContrast
    val offTrack = if (highContrast) colors.textFaint else colors.textFaint.copy(alpha = 0.37f).compositeOver(colors.card)
    val interactionSource = remember { MutableInteractionSource() }
    val toggle = if (onCheckedChange == null) Modifier else {
        Modifier.sizeIn(minWidth = ControlTouchMin, minHeight = ControlTouchMin).toggleable(
            value = checked,
            enabled = enabled,
            role = Role.Switch,
            interactionSource = interactionSource
        ) { next ->
            haptic.performToggleFeedback(next)
            onCheckedChange(next)
        }
    }
    val progress by animateFloatAsState(
        targetValue = if (checked) 1f else 0f,
        animationSpec = if (LocalVisualPreferences.current.reducedMotion) snap() else tween(160),
        label = "switch"
    )
    val focused by interactionSource.collectIsFocusedAsState()
    val trackWidth = 40.dp
    val trackHeight = 24.dp
    val thumbSize = 20.8.dp
    val thumb = when {
        !enabled -> colors.textFaint
        !highContrast -> Color.White
        checked -> colors.onAccent
        colors.isDark -> colors.canvas
        else -> Color.White
    }
    Box(
        modifier = modifier.then(toggle),
        contentAlignment = Alignment.Center
    ) {
        Box(
            Modifier.size(trackWidth, trackHeight)
                .background(if (enabled) lerp(offTrack, colors.accent, progress) else colors.surface3, CircleShape)
                .then(if (focused) Modifier.border(2.dp, colors.textPrimary, CircleShape) else Modifier)
                .padding((trackHeight - thumbSize) / 2)
        ) {
            Spacer(
                Modifier.offset(x = (trackWidth - trackHeight) * progress)
                    .size(thumbSize)
                    .then(LocalSurfaceShadow.current(null, false, false))
                    .background(thumb, CircleShape)
            )
        }
    }
}

@Composable
internal fun BiliSectionHeader(
    title: String,
    modifier: Modifier = Modifier,
    trailing: (@Composable () -> Unit)? = null
) {
    val colors = BiliScriptTheme.colors
    Row(
        modifier = modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween
    ) {
        Text(
            text = title,
            style = BiliScriptTheme.typography.sectionLabel,
            color = colors.textPrimary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f)
        )
        if (trailing != null) {
            Spacer(modifier = Modifier.width(BiliScriptSpacing.related))
            trailing()
        }
    }
}

@Composable
internal fun BiliConfirmDialog(
    title: String,
    message: String,
    confirmLabel: String,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
    dismissLabel: String = "取消",
    destructive: Boolean = false,
    busy: Boolean = false,
    confirmModifier: Modifier = Modifier,
    onDismissRequest: (() -> Unit)? = null
) {
    val colors = BiliScriptTheme.colors
    AlertDialog(
        modifier = modifier,
        onDismissRequest = {
            if (!busy) {
                if (onDismissRequest != null) onDismissRequest() else onDismiss()
            }
        },
        shape = colors.dialogShape,
        containerColor = colors.elevated,
        titleContentColor = colors.textPrimary,
        textContentColor = colors.textSecondary,
        tonalElevation = 0.dp,
        title = {
            Text(
                text = title,
                style = BiliScriptTheme.typography.dialogTitle,
                color = colors.textPrimary
            )
        },
        text = {
            Text(
                text = message,
                modifier = Modifier.biliVerticalScroll(compact = true),
                style = MaterialTheme.typography.bodyMedium,
                color = colors.textSecondary
            )
        },
        confirmButton = {
            if (destructive) {
                BiliDangerButton(
                    text = confirmLabel,
                    onClick = onConfirm,
                    modifier = confirmModifier,
                    busy = busy,
                    solid = true
                )
            } else {
                BiliPrimaryButton(
                    text = confirmLabel,
                    onClick = onConfirm,
                    modifier = confirmModifier,
                    busy = busy
                )
            }
        },
        dismissButton = {
            BiliSecondaryButton(
                text = dismissLabel,
                onClick = onDismiss,
                enabled = !busy
            )
        }
    )
}
