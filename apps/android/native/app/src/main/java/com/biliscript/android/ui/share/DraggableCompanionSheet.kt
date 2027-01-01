package com.biliscript.android.ui.share

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutLinearInEasing
import androidx.compose.animation.core.LinearOutSlowInEasing
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawOutline
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.PointerIcon
import androidx.compose.ui.input.pointer.pointerHoverIcon
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.constrainHeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.offset
import com.biliscript.mobile.theme.BiliScriptRadius
import com.biliscript.android.ui.navigation.EdgeToEdgeContent
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliScriptTouchMin
import kotlinx.coroutines.launch
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.roundToInt

internal enum class CompanionSheetDetent {
    Half,
    Full
}

internal const val COMPANION_SHEET_HALF_HEIGHT_FRACTION = 0.70f
internal val CompanionInlineHandleWidth = 64.dp
private const val COMPANION_SHEET_HALF_TOP_FRACTION = 1f - COMPANION_SHEET_HALF_HEIGHT_FRACTION
private const val DISMISS_REMAINING_FRACTION = 0.28f
private const val FLING_VELOCITY_THRESHOLD_PX = 1200f

@Composable
internal fun DraggableCompanionSheet(
    detent: CompanionSheetDetent,
    onDetentChange: (CompanionSheetDetent) -> Unit,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
    inlineHandle: Boolean = false,
    content: @Composable (requestFullSheet: () -> Unit, requestDismiss: () -> Unit) -> Unit
) {
    val colors = BiliScriptTheme.colors
    val haptic = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()

    val currentDetent by rememberUpdatedState(detent)
    val currentOnDetentChange by rememberUpdatedState(onDetentChange)
    val currentOnDismiss by rememberUpdatedState(onDismiss)

    val requestFullSheet = remember {
        {
            if (currentDetent != CompanionSheetDetent.Full) {
                currentOnDetentChange(CompanionSheetDetent.Full)
            }
        }
    }

    BoxWithConstraints(
        modifier = modifier
            .fillMaxSize()
            .testTag("companion_sheet_root")
    ) {
        val viewportHeightPx = constraints.maxHeight.toFloat().coerceAtLeast(1f)
        val fullOffsetPx = 0f
        val halfOffsetPx = viewportHeightPx * COMPANION_SHEET_HALF_TOP_FRACTION
        val dismissThresholdPx = halfOffsetPx + (viewportHeightPx - halfOffsetPx) * DISMISS_REMAINING_FRACTION

        val offsetY = remember { Animatable(viewportHeightPx) }
        val keyboard = LocalSoftwareKeyboardController.current
        var dragging by remember { mutableStateOf(false) }
        var dismissed by remember { mutableStateOf(false) }
        val requestDismiss = remember { { dismissed = true } }

        val settleSpec = remember {
            spring<Float>(
                dampingRatio = Spring.DampingRatioNoBouncy,
                stiffness = Spring.StiffnessMediumLow
            )
        }

        LaunchedEffect(dismissed, viewportHeightPx) {
            if (!dismissed) return@LaunchedEffect
            keyboard?.hide()
            offsetY.animateTo(viewportHeightPx, tween(210, easing = FastOutLinearInEasing))
            currentOnDismiss()
        }

        fun dragSheetTo(next: Float) {
            scope.launch {
                val enteringDismiss = offsetY.value <= dismissThresholdPx && next > dismissThresholdPx
                offsetY.snapTo(next)
                if (enteringDismiss) haptic.performHapticFeedback(HapticFeedbackType.GestureThresholdActivate)
            }
        }

        fun selectDetent(next: CompanionSheetDetent) {
            if (next == currentDetent) return
            haptic.performHapticFeedback(HapticFeedbackType.SegmentTick)
            currentOnDetentChange(next)
        }

        suspend fun settleSheet(velocityY: Float) {
            if (dismissed) return
            val current = offsetY.value
            val nextTarget = when {
                velocityY < -FLING_VELOCITY_THRESHOLD_PX -> CompanionSheetDetent.Full
                velocityY > FLING_VELOCITY_THRESHOLD_PX -> {
                    if (currentDetent == CompanionSheetDetent.Full && current < dismissThresholdPx) {
                        CompanionSheetDetent.Half
                    } else {
                        null
                    }
                }
                current < halfOffsetPx * 0.5f -> CompanionSheetDetent.Full
                current > dismissThresholdPx -> null
                else -> CompanionSheetDetent.Half
            }
            if (nextTarget == null) {
                requestDismiss()
            } else {
                selectDetent(nextTarget)
                val targetPx = if (nextTarget == CompanionSheetDetent.Full) fullOffsetPx else halfOffsetPx
                offsetY.animateTo(targetPx, settleSpec)
            }
        }

        LaunchedEffect(detent, viewportHeightPx) {
            if (dragging || dismissed) return@LaunchedEffect
            val targetPx = if (detent == CompanionSheetDetent.Full) fullOffsetPx else halfOffsetPx
            if (abs(offsetY.value - targetPx) > 0.5f) {
                val spec = if (offsetY.value > halfOffsetPx) {
                    tween<Float>(280, easing = LinearOutSlowInEasing)
                } else {
                    settleSpec
                }
                offsetY.animateTo(targetPx, spec)
            }
        }

        val nestedScrollConnection = remember(viewportHeightPx, halfOffsetPx, dismissThresholdPx) {
            object : NestedScrollConnection {
                private var childConsumedScrollInGesture = false
                private var nestedSheetDragActive = false

                override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
                    if (source != NestedScrollSource.UserInput || dismissed) return Offset.Zero
                    if (nestedSheetDragActive && available.y < 0f) {
                        val restingOffset = if (currentDetent == CompanionSheetDetent.Full) fullOffsetPx else halfOffsetPx
                        if (offsetY.value > restingOffset) {
                            val next = (offsetY.value + available.y).coerceAtLeast(restingOffset)
                            val delta = next - offsetY.value
                            dragSheetTo(next)
                            return Offset(0f, delta)
                        }
                    }
                    return Offset.Zero
                }

                override fun onPostScroll(
                    consumed: Offset,
                    available: Offset,
                    source: NestedScrollSource
                ): Offset {
                    if (source != NestedScrollSource.UserInput || dismissed) return Offset.Zero
                    if (abs(consumed.y) > 0.5f) {
                        childConsumedScrollInGesture = true
                        return Offset.Zero
                    }
                    if (!childConsumedScrollInGesture && available.y > 0f) {
                        nestedSheetDragActive = true
                        dragging = true
                        val next = (offsetY.value + available.y).coerceIn(fullOffsetPx, viewportHeightPx)
                        val delta = next - offsetY.value
                        dragSheetTo(next)
                        return Offset(0f, delta)
                    }
                    return Offset.Zero
                }

                override suspend fun onPreFling(available: Velocity): Velocity {
                    val wasSheetDrag = nestedSheetDragActive
                    nestedSheetDragActive = false
                    childConsumedScrollInGesture = false
                    if (wasSheetDrag) {
                        dragging = false
                        settleSheet(available.y)
                        return available
                    }
                    return Velocity.Zero
                }

                override suspend fun onPostFling(consumed: Velocity, available: Velocity): Velocity {
                    childConsumedScrollInGesture = false
                    if (nestedSheetDragActive) {
                        nestedSheetDragActive = false
                        dragging = false
                        settleSheet(available.y)
                    }
                    return Velocity.Zero
                }
            }
        }

        val safeDrawing = WindowInsets.safeDrawing
        val expandFraction by remember(halfOffsetPx) {
            derivedStateOf { (1f - offsetY.value / halfOffsetPx.coerceAtLeast(1f)).coerceIn(0f, 1f) }
        }
        val sheetShape by remember(halfOffsetPx) {
            derivedStateOf {
                val corner = BiliScriptRadius.panel * (1f - expandFraction)
                RoundedCornerShape(topStart = corner, topEnd = corner)
            }
        }
        val borderColor = if (colors.isDark) Color.White.copy(alpha = 0.12f) else colors.border

        // Scrim behind the companion overlay: tapping dismisses overlay & removes task.
        Box(
            modifier = Modifier
                .fillMaxSize()
                .drawBehind {
                    val progress = (viewportHeightPx - offsetY.value) / (viewportHeightPx - halfOffsetPx).coerceAtLeast(1f)
                    drawRect(colors.scrim.copy(alpha = colors.scrim.alpha * progress.coerceIn(0f, 1f)))
                }
                .semantics {
                    contentDescription = "关闭伴读浮层"
                    role = Role.Button
                }
                .clickable(
                    interactionSource = remember { MutableInteractionSource() },
                    indication = null,
                    onClickLabel = "关闭伴读浮层"
                ) {
                    requestDismiss()
                }
                .testTag("companion_sheet_scrim")
        )

        Surface(
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth()
                .layout { measurable, bounds ->
                    val height = bounds.constrainHeight(
                        (viewportHeightPx - offsetY.value.coerceIn(0f, halfOffsetPx)).roundToInt()
                    )
                    val child = measurable.measure(bounds.copy(minHeight = height, maxHeight = height))
                    layout(child.width, child.height) { child.place(0, 0) }
                }
                .offset { IntOffset(0, (offsetY.value - halfOffsetPx).coerceAtLeast(0f).roundToInt()) }
                .graphicsLayer {
                    shape = sheetShape
                    clip = true
                    shadowElevation = if (colors.isEditorial) 0f else 6.dp.toPx()
                }
                .drawWithCache {
                    val outline = sheetShape.createOutline(size, layoutDirection, this)
                    // The layer clips the outer half of the stroke, leaving the original inset border.
                    val stroke = Stroke(width = 2f * ceil(0.5.dp.toPx()))
                    onDrawWithContent {
                        drawContent()
                        if (expandFraction < 1f) drawOutline(outline, borderColor, style = stroke)
                    }
                }
                .nestedScroll(nestedScrollConnection)
                .semantics {
                    stateDescription = if (detent == CompanionSheetDetent.Full) "full" else "half"
                }
                .testTag("companion_sheet_surface"),
            color = colors.canvas,
            contentColor = colors.textPrimary
        ) {
            EdgeToEdgeContent(
                modifier = Modifier
                    .layout { measurable, bounds ->
                        val inset = (safeDrawing.getTop(this) * expandFraction).roundToInt().coerceAtMost(bounds.maxHeight)
                        val child = measurable.measure(bounds.offset(vertical = -inset))
                        layout(child.width, child.height + inset) { child.place(0, inset) }
                    }
                    .consumeWindowInsets(safeDrawing.only(WindowInsetsSides.Top))
                    .imePadding()
            ) {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(top = if (inlineHandle) 0.dp else BiliScriptTouchMin)
                ) {
                    content(requestFullSheet, requestDismiss)
                }

                val handleInteraction = remember { MutableInteractionSource() }
                val handlePressed by handleInteraction.collectIsPressedAsState()
                Box(
                    modifier = Modifier
                        .align(Alignment.TopCenter)
                        .then(if (inlineHandle) Modifier.width(CompanionInlineHandleWidth) else Modifier.fillMaxWidth())
                        .heightIn(min = BiliScriptTouchMin)
                        .pointerHoverIcon(PointerIcon(android.view.PointerIcon.TYPE_VERTICAL_DOUBLE_ARROW))
                        .pointerInput(viewportHeightPx, halfOffsetPx, dismissThresholdPx) {
                            val tracker = VelocityTracker()
                            var trackedY = 0f
                            detectVerticalDragGestures(
                                onDragStart = {
                                    dragging = true
                                    trackedY = offsetY.value
                                    tracker.resetTracking()
                                },
                                onVerticalDrag = { change, dragAmount ->
                                    if (dismissed) return@detectVerticalDragGestures
                                    change.consume()
                                    trackedY = (trackedY + dragAmount).coerceIn(fullOffsetPx, viewportHeightPx)
                                    tracker.addPosition(change.uptimeMillis, Offset(0f, trackedY))
                                    dragSheetTo(trackedY)
                                },
                                onDragCancel = {
                                    dragging = false
                                    scope.launch { settleSheet(0f) }
                                },
                                onDragEnd = {
                                    dragging = false
                                    val velocityY = runCatching { tracker.calculateVelocity().y }.getOrDefault(0f)
                                    scope.launch { settleSheet(velocityY) }
                                }
                            )
                        }
                        .clickable(
                            interactionSource = handleInteraction,
                            indication = null,
                            role = Role.Button,
                            onClickLabel = if (detent == CompanionSheetDetent.Full) "收起到 70%" else "展开全屏"
                        ) {
                            val next = if (currentDetent == CompanionSheetDetent.Full) {
                                CompanionSheetDetent.Half
                            } else {
                                CompanionSheetDetent.Full
                            }
                            selectDetent(next)
                        }
                        .semantics {
                            contentDescription = if (detent == CompanionSheetDetent.Full) {
                                "拖拽或点击收起伴读浮层"
                            } else {
                                "拖拽或点击展开全屏伴读"
                            }
                        }
                        .testTag("companion_sheet_handle"),
                    contentAlignment = Alignment.Center
                ) {
                    Box(
                        modifier = Modifier
                            .width(36.dp)
                            .height(4.dp)
                            .clip(CircleShape)
                            .background(if (handlePressed || dragging) colors.textSecondary else colors.textFaint.copy(alpha = 0.45f))
                    )
                }
            }
        }
    }
}
