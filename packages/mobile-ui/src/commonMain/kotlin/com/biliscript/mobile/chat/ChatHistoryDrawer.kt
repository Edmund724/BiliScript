package com.biliscript.mobile.chat

import androidx.compose.animation.core.AnimationState
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateTo
import androidx.compose.animation.core.spring
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.offset
import androidx.compose.runtime.Composable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.BlurEffect
import androidx.compose.ui.graphics.TileMode
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.dismiss
import androidx.compose.ui.semantics.hideFromAccessibility
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.theme.BiliScriptTheme
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlinx.coroutines.launch

@Composable
internal fun ChatHistoryDrawer(
    open: Boolean,
    onSettled: (Boolean) -> Unit,
    reducedMotion: Boolean,
    blurBackground: Boolean,
    modifier: Modifier,
    handleBack: (@Composable (Boolean, () -> Unit) -> Unit)?,
    drawerContent: @Composable (visible: Boolean, close: () -> Unit) -> Unit,
    content: @Composable (open: () -> Unit) -> Unit
) {
    val scope = rememberCoroutineScope()
    val colors = BiliScriptTheme.colors
    val scrim = if (blurBackground) colors.scrim.copy(alpha = colors.scrim.alpha * 0.45f) else colors.scrim
    val flingThreshold = with(LocalDensity.current) { 400.dp.toPx() }
    val haptic = LocalHapticFeedback.current
    var widthPx by remember { mutableIntStateOf(0) }
    var progress by remember { mutableFloatStateOf(if (open) 1f else 0f) }
    var settling by remember { mutableStateOf(false) }
    val dragState = rememberDraggableState { delta ->
        progress = (progress + delta / widthPx).coerceIn(0f, 1f)
    }

    fun settle(expand: Boolean, velocity: Float, fromDrag: Boolean) {
        scope.launch {
            // 和拖动共用互斥锁，按下时由手势接管当前帧的位置。
            dragState.drag {
                val target = if (expand) 1f else 0f
                if (!reducedMotion && progress != target && widthPx > 0) {
                    settling = true
                    try {
                        AnimationState(progress, velocity / widthPx).animateTo(
                            targetValue = target,
                            animationSpec = spring(
                                dampingRatio = Spring.DampingRatioNoBouncy,
                                stiffness = 500f,
                                visibilityThreshold = 0.5f / widthPx
                            )
                        ) {
                            progress = value.coerceIn(0f, 1f)
                            if (progress == target) cancelAnimation()
                        }
                    } finally {
                        settling = false
                    }
                }
                progress = target
                if (fromDrag && expand != open) haptic.performHapticFeedback(HapticFeedbackType.GestureEnd)
                onSettled(expand)
            }
        }
    }

    val close = { settle(false, 0f, fromDrag = false) }
    handleBack?.invoke(open, close)
    Box(
        modifier.fillMaxSize().draggable(
            state = dragState,
            orientation = Orientation.Horizontal,
            enabled = widthPx > 0,
            reverseDirection = LocalLayoutDirection.current == LayoutDirection.Rtl,
            startDragImmediately = settling,
            onDragStopped = { velocity ->
                val expand = if (abs(velocity) >= flingThreshold) velocity > 0f else progress >= 0.5f
                settle(expand, velocity, fromDrag = true)
            }
        )
    ) {
        val backdrop = if (blurBackground) {
            Modifier.graphicsLayer {
                val radius = 14.dp.toPx() * progress
                renderEffect = if (radius > 0f) BlurEffect(radius, radius, TileMode.Clamp) else null
            }
        } else Modifier
        Box(backdrop.semantics { if (open) hideFromAccessibility() }) {
            content { settle(true, 0f, fromDrag = false) }
        }
        val dismissScrim = if (open) {
            Modifier.clickable(
                interactionSource = null,
                indication = null,
                onClickLabel = "关闭全部对话",
                onClick = close
            )
        } else Modifier
        Canvas(Modifier.matchParentSize().then(dismissScrim)) {
            drawRect(scrim, alpha = progress)
        }
        Box(
            Modifier
                .onSizeChanged { widthPx = it.width }
                .offset { IntOffset(((progress - 1f) * widthPx).roundToInt(), 0) }
                .semantics {
                    if (open) {
                        paneTitle = "全部对话"
                        dismiss { close(); true }
                    } else {
                        hideFromAccessibility()
                    }
                }
        ) {
            val visible by remember { derivedStateOf { progress > 0f } }
            drawerContent(visible, close)
        }
    }
}
