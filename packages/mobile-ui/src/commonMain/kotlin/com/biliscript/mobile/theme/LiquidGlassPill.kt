package com.biliscript.mobile.theme

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.spring
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.awaitHorizontalTouchSlopOrCancellation
import androidx.compose.foundation.gestures.horizontalDrag
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.RenderEffect
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.layer.GraphicsLayer
import androidx.compose.ui.graphics.layer.drawLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlinx.coroutines.launch

private data class PillSlotBounds(
    val left: Float = 0f,
    val width: Float = 0f
) {
    val center: Float get() = left + width * 0.5f
}

private fun rubberband(overshoot: Float, dimension: Float, constant: Float = 0.55f): Float {
    val dim = max(12f, dimension)
    return (overshoot * dim * constant) / (dim + constant * abs(overshoot))
}

internal class PillLayers<T>(val surface: T, val foreground: T)

internal class PillFrame(
    val surfaceSize: Size,
    val trackOrigin: Offset,
    val trackHeightPx: Float,
    val centerX: Float,
    val halfWidth: Float,
    val halfHeight: Float,
    val velocityNorm: Float,
    val dpr: Float,
    val glyphHalfHPx: Float,
    val pressAmount: Float,
    val isDark: Boolean,
    val glassProgress: Float,
    val backdropColor: Color,
    val restColor: Color
)

internal fun interface PillLens {
    fun render(frame: PillFrame): PillLayers<RenderEffect>?
}

internal interface PillEffects {
    val supportsLens: Boolean
    fun createLens(): PillLens?
    fun blur(radius: Float): RenderEffect?
    fun shadow(dark: Boolean): Modifier
}

internal val LocalPillEffects = staticCompositionLocalOf<PillEffects?> { null }

internal enum class LiquidGlassTrackVariant {
    FLOATING_DOCK,
    INLINE_PILL
}

@Composable
internal fun BiliLiquidGlassPillTrack(
    count: Int,
    selectedIndex: Int,
    onSelectIndex: (Int) -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    fillWidth: Boolean = true,
    outerPadding: Dp = BiliScriptSpacing.detail,
    slotGap: Dp = BiliScriptSpacing.detail,
    elevatedFloatingBar: Boolean = false,
    variant: LiquidGlassTrackVariant = if (elevatedFloatingBar) {
        LiquidGlassTrackVariant.FLOATING_DOCK
    } else {
        LiquidGlassTrackVariant.INLINE_PILL
    },
    contentHalfHeight: Dp = 9.dp,
    backdropColor: Color = BiliScriptTheme.colors.canvas,
    indicatorColor: Color = BiliScriptTheme.colors.accentSoft,
    backdropLayer: GraphicsLayer? = null,
    backdropOriginInRoot: Offset = Offset.Zero,
    itemContent: @Composable BoxScope.(index: Int, visuallyActive: Boolean, onTap: () -> Unit) -> Unit
) {
    val colors = BiliScriptTheme.colors
    val density = LocalDensity.current
    val scope = rememberCoroutineScope()
    val preferences = LocalVisualPreferences.current
    val reducedMotion = preferences.reducedMotion
    val opaque = preferences.opaque
    val platform = LocalPillEffects.current
    val allowGlass = !opaque && !colors.isEditorial && !reducedMotion

    val safeSelected = if (count > 0) selectedIndex.coerceIn(0, count - 1) else 0
    val currentSelected by rememberUpdatedState(safeSelected)
    val haptic = LocalHapticFeedback.current
    val currentOnSelect by rememberUpdatedState(onSelectIndex)
    val currentEnabled by rememberUpdatedState(enabled)
    val currentAllowGlass by rememberUpdatedState(allowGlass)

    val slotBounds = remember(count) {
        mutableStateListOf<PillSlotBounds>().apply {
            repeat(count) { add(PillSlotBounds()) }
        }
    }
    var trackSize by remember { mutableStateOf(IntSize.Zero) }
    var initialized by remember { mutableStateOf(false) }

    val centerX = remember { Animatable(0f) }
    val pillWidth = remember { Animatable(0f) }
    val pressAnim = remember { Animatable(0f) }
    val glassAnim = remember { Animatable(0f) }
    var isPressingPill by remember { mutableStateOf(false) }
    var isDragging by remember { mutableStateOf(false) }
    var previewIndex by remember { mutableIntStateOf(-1) }
    var dragVelocityNorm by remember { mutableFloatStateOf(0f) }

    val lens = remember(platform, allowGlass) { if (allowGlass) platform?.createLens() else null }
    val animateFallback = !reducedMotion && (platform?.supportsLens != true || (allowGlass && lens == null))
    val outerPaddingPx = with(density) { outerPadding.toPx() }
    val strokePx = with(density) { 1.dp.toPx() }
    val contentHalfHeightPx = with(density) { contentHalfHeight.toPx() }
    val bleedX = 24.dp
    val bleedTop = 14.dp
    val bleedBottom = 28.dp
    val bleedXPx = with(density) { bleedX.roundToPx() }
    val bleedTopPx = with(density) { bleedTop.roundToPx() }
    val bleedHeightPx = bleedTopPx + with(density) { bleedBottom.roundToPx() }
    val bleedXPxF = bleedXPx.toFloat()
    val allSlotsMeasured = count > 0 && slotBounds.size == count && slotBounds.all { it.width > 1f }

    val targetSlot = if (allSlotsMeasured) slotBounds[safeSelected] else null

    LaunchedEffect(targetSlot, isDragging, reducedMotion) {
        val target = targetSlot ?: return@LaunchedEffect
        if (isDragging) return@LaunchedEffect
        if (!initialized || reducedMotion) {
            centerX.snapTo(target.center)
            pillWidth.snapTo(target.width)
            initialized = true
        } else {
            val animSpec = spring<Float>(
                dampingRatio = 0.84f,
                stiffness = 380f,
                visibilityThreshold = 0.35f
            )
            launch { centerX.animateTo(target.center, animSpec) }
            launch { pillWidth.animateTo(target.width, animSpec) }
        }
    }

    val isTraveling by remember(targetSlot, reducedMotion) {
        derivedStateOf {
            initialized && !reducedMotion && targetSlot != null &&
                abs(centerX.value - targetSlot.center) > max(targetSlot.width * 0.08f, 8f)
        }
    }
    val pressed = isPressingPill || isDragging
    val wantGlass = allowGlass && initialized && (pressed || isTraveling)

    LaunchedEffect(pressed, reducedMotion) {
        if (reducedMotion) {
            pressAnim.snapTo(0f)
        } else {
            pressAnim.animateTo(if (pressed) 1f else 0f, spring(dampingRatio = 0.85f, stiffness = 500f))
        }
    }

    LaunchedEffect(wantGlass, allowGlass) {
        if (!allowGlass) {
            glassAnim.snapTo(0f)
        } else if (wantGlass) {
            glassAnim.animateTo(
                1f,
                spring(dampingRatio = 0.82f, stiffness = 560f, visibilityThreshold = 0.005f)
            )
        } else {
            glassAnim.animateTo(
                0f,
                spring(dampingRatio = 0.92f, stiffness = 520f, visibilityThreshold = 0.005f)
            )
        }
    }

    fun velocityNorm(): Float = if (isDragging) {
        dragVelocityNorm
    } else if (reducedMotion || trackSize.width <= 0) {
        0f
    } else {
        ((centerX.velocity / max(trackSize.width * 2.1f, 360f)) * 0.38f).coerceIn(-1f, 1f)
    }

    val activeDisplayIndex = if (isDragging && previewIndex in 0 until count) previewIndex else safeSelected
    val isFloatingDock = variant == LiquidGlassTrackVariant.FLOATING_DOCK
    val blurRadiusPx = with(density) { 18.dp.toPx() }
    val liveBackdrop = isFloatingDock && allowGlass && backdropLayer != null
    val backdropBlurEffect = remember(platform, liveBackdrop, blurRadiusPx) {
        if (liveBackdrop) platform?.blur(blurRadiusPx) else null
    }
    val canBlurLiveBackdrop = backdropBlurEffect != null
    val resolvedTrackBg = when {
        !isFloatingDock -> Color.Transparent
        colors.isEditorial || canBlurLiveBackdrop -> colors.pillTrackBg
        else -> colors.card
    }
    val resolvedIndicatorColor = if (isFloatingDock) colors.pillIndicatorTop else indicatorColor
    val restColor = resolvedIndicatorColor.compositeOver(resolvedTrackBg.compositeOver(backdropColor))
    val restingHalfH = if (trackSize.height > 4) {
        max(4f, trackSize.height * 0.5f - outerPaddingPx)
    } else {
        0f
    }

    val effects by remember(
        lens, colors.isDark, density, restingHalfH, contentHalfHeightPx, backdropColor, restColor
    ) {
        derivedStateOf {
            val glassProgress = glassAnim.value.coerceIn(0f, 1f)
            if (lens == null ||
                !initialized || trackSize.width <= 4 ||
                trackSize.height <= 4 || pillWidth.value <= 2f || glassProgress <= 0.004f
            ) return@derivedStateOf null
            val velocity = velocityNorm()
            val absVel = abs(velocity)
            val restingHalfW = pillWidth.value * 0.5f
            val lensHalfW = if (restingHalfW > 2f) {
                max(4f, restingHalfW * (1f + 0.10f * glassProgress) * (1f + 0.12f * absVel * glassProgress))
            } else {
                0f
            }
            val lensHalfH = max(4f, restingHalfH * (1f + 0.30f * glassProgress) * (1f - 0.04f * absVel * glassProgress))
            lens.render(
                PillFrame(
                    surfaceSize = Size(trackSize.width + bleedXPxF * 2f, (trackSize.height + bleedHeightPx).toFloat()),
                    trackOrigin = Offset(bleedXPxF, bleedTopPx.toFloat()),
                    trackHeightPx = trackSize.height.toFloat(),
                    centerX = centerX.value,
                    halfWidth = lensHalfW,
                    halfHeight = lensHalfH,
                    velocityNorm = velocity,
                    dpr = density.density,
                    glyphHalfHPx = contentHalfHeightPx,
                    pressAmount = pressAnim.value,
                    isDark = colors.isDark,
                    glassProgress = glassProgress,
                    backdropColor = backdropColor,
                    restColor = restColor
                )
            )
        }
    }

    val dragModifier = if (count > 1) {
        Modifier.pointerInput(count, allSlotsMeasured, reducedMotion) {
            if (!allSlotsMeasured) return@pointerInput
            awaitEachGesture {
                val down = awaitFirstDown(requireUnconsumed = false)
                if (!currentEnabled) return@awaitEachGesture
                val velocityTracker = VelocityTracker()
                velocityTracker.addPosition(down.uptimeMillis, down.position)
                val onPillDown = initialized &&
                    currentAllowGlass &&
                    abs(down.position.x - centerX.value) <= pillWidth.value * 0.58f
                if (onPillDown) {
                    isPressingPill = true
                }
                try {
                    val dragStart = awaitHorizontalTouchSlopOrCancellation(down.id) { change, _ ->
                        change.consume()
                    }
                    if (dragStart == null) return@awaitEachGesture

                    val slots = slotBounds.toList()
                    if (slots.size != count || slots.any { it.width <= 1f }) return@awaitEachGesture
                    val minCenter = slots.first().center
                    val maxCenter = slots.last().center
                    val firstWidth = slots.first().width
                    val lastWidth = slots.last().width

                    val onPill = abs(down.position.x - centerX.value) <= pillWidth.value * 0.58f
                    val grabOffset = if (onPill) down.position.x - centerX.value else 0f
                    isDragging = true
                    previewIndex = currentSelected

                    fun findNearest(x: Float): Int {
                        var bestIdx = 0
                        var bestDist = Float.POSITIVE_INFINITY
                        for (i in slots.indices) {
                            val dist = abs(x - slots[i].center)
                            if (dist < bestDist) {
                                bestDist = dist
                                bestIdx = i
                            }
                        }
                        return bestIdx
                    }

                    val finishedNormally = horizontalDrag(dragStart.id) { change ->
                        velocityTracker.addPosition(change.uptimeMillis, change.position)
                        val delta = change.positionChange().x
                        if (delta != 0f) change.consume()
                        val rawX = change.position.x - grabOffset
                        val boundedX = when {
                            rawX < minCenter -> minCenter - rubberband(minCenter - rawX, firstWidth * 0.65f)
                            rawX > maxCenter -> maxCenter + rubberband(rawX - maxCenter, lastWidth * 0.65f)
                            else -> rawX
                        }
                        val nearest = findNearest(boundedX.coerceIn(minCenter, maxCenter))
                        if (nearest != previewIndex) {
                            previewIndex = nearest
                            haptic.performHapticFeedback(HapticFeedbackType.SegmentTick)
                        }
                        val vx = velocityTracker.calculateVelocity().x.coerceIn(-2400f, 2400f)
                        dragVelocityNorm = if (reducedMotion) {
                            0f
                        } else {
                            (vx / max(size.width * 2.1f, 360f)).coerceIn(-1f, 1f)
                        }
                        scope.launch {
                            centerX.snapTo(boundedX)
                            pillWidth.snapTo(slots[nearest].width)
                        }
                    }

                    val releaseVx = if (finishedNormally) {
                        velocityTracker.calculateVelocity().x.coerceIn(-2600f, 2600f)
                    } else {
                        0f
                    }
                    val projectedX = (centerX.value + releaseVx * 0.085f).coerceIn(minCenter, maxCenter)
                    val finalIndex = if (finishedNormally) findNearest(projectedX) else currentSelected
                    if (finishedNormally && finalIndex != previewIndex) {
                        haptic.performHapticFeedback(HapticFeedbackType.SegmentTick)
                    }

                    isPressingPill = false
                    isDragging = false
                    previewIndex = -1
                    dragVelocityNorm = 0f

                    // 字体等选项可能只打开预览，松手后由已生效的选择决定指示器位置。
                    if (finalIndex != currentSelected) {
                        currentOnSelect(finalIndex)
                    }
                } finally {
                    isPressingPill = false
                    isDragging = false
                    previewIndex = -1
                    dragVelocityNorm = 0f
                }
            }
        }
    } else {
        Modifier
    }

    var trackOriginInRoot by remember { mutableStateOf(Offset.Zero) }

    val resolvedTrackBorder = if (isFloatingDock && !opaque) colors.pillTrackBorder else colors.border
    val drawFloatingShadow = isFloatingDock && !colors.isEditorial && !opaque

    Box(
        modifier = modifier
            .then(if (fillWidth) Modifier.fillMaxWidth() else Modifier)
            .onGloballyPositioned { coords ->
                val pos = coords.positionInRoot()
                if (abs(pos.x - trackOriginInRoot.x) > 0.5f || abs(pos.y - trackOriginInRoot.y) > 0.5f) {
                    trackOriginInRoot = pos
                }
            }
            .onSizeChanged { trackSize = it }
            .then(if (drawFloatingShadow) platform?.shadow(colors.isDark) ?: Modifier else Modifier)
            .then(dragModifier)
    ) {
        if (backdropBlurEffect != null && backdropLayer != null) {
            Box(
                modifier = Modifier
                    .matchParentSize()
                    .graphicsLayer {
                        clip = true
                        shape = CircleShape
                        renderEffect = backdropBlurEffect
                    }
                    .drawBehind {
                        if (backdropLayer.size.width > 0 && backdropLayer.size.height > 0) {
                            val dx = trackOriginInRoot.x - backdropOriginInRoot.x
                            val dy = trackOriginInRoot.y - backdropOriginInRoot.y
                            translate(left = -dx, top = -dy) {
                                drawLayer(backdropLayer)
                            }
                        }
                    }
            )
        }
        // RenderNode 扩展四周透明 bleed 区域，使液态玻璃膨大与浮空阴影超出轨道时不被裁切，同时外层占位与触控坐标保持原始轨道尺寸。
        Layout(
            content = {
                Box {
                    val surface = Modifier
                        .matchParentSize()
                        .graphicsLayer {
                            clip = false
                            renderEffect = effects?.surface
                        }
                        .drawBehind {
                            val trackLeft = bleedXPxF
                            val trackTop = bleedTopPx.toFloat()
                            val trackW = (size.width - bleedXPxF * 2f).coerceAtLeast(0f)
                            val trackH = (size.height - bleedHeightPx).coerceAtLeast(0f)
                            val trackRadius = trackH * 0.5f

                            if (trackW > 0f && trackH > 0f) {
                                if (resolvedTrackBg.alpha > 0f) {
                                    drawRoundRect(
                                        color = resolvedTrackBg,
                                        topLeft = Offset(trackLeft, trackTop),
                                        size = Size(trackW, trackH),
                                        cornerRadius = CornerRadius(trackRadius, trackRadius)
                                    )
                                }
                                if (canBlurLiveBackdrop) {
                                    val sheenAlpha = if (colors.isDark) 0.14f else 0.72f
                                    drawRoundRect(
                                        brush = Brush.verticalGradient(
                                            colors = listOf(
                                                Color.White.copy(alpha = sheenAlpha),
                                                Color.Transparent
                                            ),
                                            startY = trackTop + strokePx,
                                            endY = trackTop + trackH * 0.55f
                                        ),
                                        topLeft = Offset(trackLeft + strokePx, trackTop + strokePx),
                                        size = Size(
                                            width = (trackW - strokePx * 2f).coerceAtLeast(0f),
                                            height = (trackH - strokePx * 2f).coerceAtLeast(0f)
                                        ),
                                        cornerRadius = CornerRadius(
                                            (trackRadius - strokePx).coerceAtLeast(0f),
                                            (trackRadius - strokePx).coerceAtLeast(0f)
                                        ),
                                        style = Stroke(width = strokePx)
                                    )
                                }
                                drawRoundRect(
                                    color = resolvedTrackBorder,
                                    topLeft = Offset(trackLeft + strokePx * 0.5f, trackTop + strokePx * 0.5f),
                                    size = Size(
                                        width = (trackW - strokePx).coerceAtLeast(0f),
                                        height = (trackH - strokePx).coerceAtLeast(0f)
                                    ),
                                    cornerRadius = CornerRadius(
                                        (trackRadius - strokePx * 0.5f).coerceAtLeast(0f),
                                        (trackRadius - strokePx * 0.5f).coerceAtLeast(0f)
                                    ),
                                    style = Stroke(width = strokePx)
                                )

                                val restingHalfW = pillWidth.value * 0.5f
                                if (initialized && restingHalfW > 2f && restingHalfH > 2f) {
                                    val pillCenterX = centerX.value
                                    val absVel = abs(velocityNorm())
                                    if (colors.isEditorial) {
                                        val stretchX = if (reducedMotion) 1f else 1f + 0.16f * absVel + 0.022f * pressAnim.value
                                        val stretchY = if (reducedMotion) 1f else 1f - 0.045f * absVel - 0.025f * pressAnim.value
                                        val halfW = max(4f, restingHalfW * stretchX)
                                        val halfH = max(4f, restingHalfH * stretchY)
                                        val minLocalLeft = outerPaddingPx * 0.25f
                                        val maxLocalLeft = (trackW - halfW * 2f - minLocalLeft).coerceAtLeast(minLocalLeft)
                                        val localLeft = (pillCenterX - halfW).coerceIn(minLocalLeft, maxLocalLeft)
                                        val left = trackLeft + localLeft
                                        val top = trackTop + trackH * 0.5f - halfH
                                        val w = halfW * 2f
                                        val h = halfH * 2f
                                        val r = min(w, h) * 0.5f
                                        drawRoundRect(
                                            color = resolvedIndicatorColor,
                                            topLeft = Offset(left, top),
                                            size = Size(w, h),
                                            cornerRadius = CornerRadius(r, r)
                                        )
                                        if (colors.pillIndicatorBorder.alpha > 0f) {
                                            drawRoundRect(
                                                color = colors.pillIndicatorBorder,
                                                topLeft = Offset(left + strokePx * 0.5f, top + strokePx * 0.5f),
                                                size = Size((w - strokePx).coerceAtLeast(0f), (h - strokePx).coerceAtLeast(0f)),
                                                cornerRadius = CornerRadius(
                                                    (r - strokePx * 0.5f).coerceAtLeast(0f),
                                                    (r - strokePx * 0.5f).coerceAtLeast(0f)
                                                ),
                                                style = Stroke(width = strokePx)
                                            )
                                        }
                                    } else if (effects == null) {
                                        val fallbackScaleX = if (animateFallback) {
                                            1f + 0.08f * absVel + 0.02f * pressAnim.value
                                        } else {
                                            1f
                                        }
                                        val fallbackScaleY = if (animateFallback) {
                                            1f - 0.03f * absVel - 0.02f * pressAnim.value
                                        } else {
                                            1f
                                        }
                                        val halfW = max(4f, restingHalfW * fallbackScaleX)
                                        val halfH = max(4f, restingHalfH * fallbackScaleY)
                                        val minLocalLeft = outerPaddingPx * 0.25f
                                        val maxLocalLeft = (trackW - halfW * 2f - minLocalLeft).coerceAtLeast(minLocalLeft)
                                        val localLeft = (pillCenterX - halfW).coerceIn(minLocalLeft, maxLocalLeft)
                                        val left = trackLeft + localLeft
                                        val top = trackTop + trackH * 0.5f - halfH
                                        val w = halfW * 2f
                                        val h = halfH * 2f
                                        val r = min(w, h) * 0.5f
                                        drawRoundRect(
                                            color = resolvedIndicatorColor,
                                            topLeft = Offset(left, top),
                                            size = Size(w, h),
                                            cornerRadius = CornerRadius(r, r)
                                        )
                                    }
                                }
                            }
                        }
                    Box(surface)
                    // 前景与轨道共享折射坐标，文字和图标不参与高光、色散与阴影计算。
                    Box(
                        modifier = Modifier
                            .then(if (fillWidth) Modifier.fillMaxWidth() else Modifier)
                            .padding(start = bleedX, top = bleedTop, end = bleedX, bottom = bleedBottom)
                            .graphicsLayer { renderEffect = effects?.foreground }
                    ) {
                        Row(
                            modifier = Modifier
                                .then(if (fillWidth) Modifier.fillMaxWidth() else Modifier)
                                .padding(outerPadding),
                            horizontalArrangement = Arrangement.spacedBy(slotGap),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            for (index in 0 until count) {
                                val visuallyActive = index == activeDisplayIndex
                                Box(
                                    modifier = Modifier
                                        .then(if (fillWidth) Modifier.weight(1f) else Modifier)
                                        .onGloballyPositioned { coords ->
                                            val parentLeft = coords.positionInParent().x + outerPaddingPx
                                            val w = coords.size.width.toFloat()
                                            val prev = slotBounds[index]
                                            if (abs(prev.left - parentLeft) > 0.5f || abs(prev.width - w) > 0.5f) {
                                                slotBounds[index] = PillSlotBounds(left = parentLeft, width = w)
                                            }
                                        },
                                    contentAlignment = Alignment.Center
                                ) {
                                    itemContent(index, visuallyActive) {
                                        if (currentEnabled && !isDragging) {
                                            currentOnSelect(index)
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        ) { measurables, constraints ->
            val expandedConstraints = Constraints(
                minWidth = (constraints.minWidth + bleedXPx * 2).coerceAtLeast(0),
                maxWidth = if (constraints.hasBoundedWidth) {
                    (constraints.maxWidth + bleedXPx * 2).coerceAtLeast(0)
                } else {
                    Constraints.Infinity
                },
                minHeight = (constraints.minHeight + bleedHeightPx).coerceAtLeast(0),
                maxHeight = if (constraints.hasBoundedHeight) {
                    (constraints.maxHeight + bleedHeightPx).coerceAtLeast(0)
                } else {
                    Constraints.Infinity
                }
            )
            val placeable = measurables.first().measure(expandedConstraints)
            val trackW = (placeable.width - bleedXPx * 2).coerceAtLeast(0)
            val trackH = (placeable.height - bleedHeightPx).coerceAtLeast(0)
            layout(trackW, trackH) {
                placeable.placeRelative(-bleedXPx, -bleedTopPx)
            }
        }
    }
}
