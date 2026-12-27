package com.biliscript.android.ui.theme

import android.graphics.BlurMaskFilter
import android.graphics.Paint as AndroidPaint
import android.graphics.RenderEffect as AndroidRenderEffect
import android.graphics.RuntimeShader
import android.graphics.Shader
import android.os.Build
import androidx.annotation.RequiresApi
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
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.RenderEffect
import androidx.compose.ui.graphics.asComposeRenderEffect
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.layer.GraphicsLayer
import androidx.compose.ui.graphics.layer.drawLayer
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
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

private const val LIQUID_GLASS_PILL_AGSL = """
uniform shader content;
uniform float2 u_res;
uniform float2 u_center;
uniform float2 u_halfSize;
uniform float u_vel;
uniform float u_scale;
uniform float u_dpr;
uniform float u_glyphHalfH;
uniform float u_press;
uniform float u_dark;
uniform float u_glass;
uniform float3 u_backdrop;
uniform float3 u_restColor;
uniform float u_foreground;

float sdRoundedBox(float2 p, float2 b, float r) {
    float2 q = abs(p) - b + float2(r);
    return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
}

float2 gradCapsule(float2 p, float halfLen) {
    float2 q = p;
    q.x -= clamp(q.x, -halfLen, halfLen);
    float len = length(q);
    return len > 0.0001 ? (q / len) : float2(0.0, -1.0);
}

float3 sampleComposed(float2 pos) {
    float2 clamped = clamp(pos, float2(1.0), max(u_res - float2(1.0), float2(1.0)));
    half4 src = content.eval(clamped);
    return float3(src.rgb) + u_backdrop * (1.0 - float(src.a));
}

half4 main(float2 fragCoord) {
    half4 orig = content.eval(fragCoord);
    if (u_glass <= 0.001 || u_halfSize.x < 2.0 || u_halfSize.y < 2.0) {
        return orig;
    }

    float g = clamp(u_glass, 0.0, 1.0);
    float2 p = fragCoord - u_center;
    float r = min(u_halfSize.x, u_halfSize.y);
    float halfLen = max(0.0, u_halfSize.x - r);
    float d = sdRoundedBox(p, u_halfSize, r);

    float aa = max(1.0, 1.15 * u_scale);
    float inside = 1.0 - smoothstep(-aa, aa, d);

    float speedAmt = clamp(abs(u_vel), 0.0, 1.0);
    float3 shadowColor = mix(float3(0.06, 0.09, 0.16), float3(0.0, 0.01, 0.03), u_dark);
    float4 outer = float4(orig);
    bool foreground = u_foreground > 0.5;
    if (!foreground) {
        float2 edgeDist = min(fragCoord, u_res - fragCoord);
        float canvasFade = smoothstep(0.0, max(6.0, 10.0 * u_dpr), min(edgeDist.x, edgeDist.y));
        float lift = max(0.0, 1.0 - u_press * 0.42);
        float2 shadowShift = float2(1.5, (8.0 + speedAmt * 4.0) * lift) * u_scale;
        float dShadow = sdRoundedBox(p - shadowShift, u_halfSize * float2(0.97, 0.94), r * 0.94);
        float softShadow = 1.0 - smoothstep(-5.0 * u_scale, (24.0 + speedAmt * 9.0) * u_scale, dShadow);
        float contactShadow = 1.0 - smoothstep(-2.0 * u_scale, 8.0 * u_scale, dShadow + 2.5 * u_scale);

        float lightShadowAmt = clamp(softShadow * 0.28 + contactShadow * 0.14, 0.0, 1.0);
        float shadowAlpha = mix(
            lightShadowAmt * 0.24,
            clamp(softShadow * 0.36 + contactShadow * 0.20, 0.0, 0.78),
            u_dark
        ) * canvasFade * g;
        outer = mix(outer, float4(shadowColor, 1.0), shadowAlpha);
    }
    if (inside <= 0.001) {
        return half4(outer);
    }

    float2 grad = gradCapsule(p, halfLen);
    float bezelW = max(1.0, r * 0.56);
    float bevelW = min(1.25 * u_dpr, bezelW * 0.25);
    float bevel = smoothstep(-bevelW, 0.0, d);
    float edgeT = clamp(1.0 + (d + bevelW) / bezelW, 0.0, 1.0);
    float rimProfile = pow(edgeT, 3.5) * (1.0 - 0.85 * bevel);
    float magnification = 0.065 * g * (1.0 - smoothstep(0.0, 1.0, edgeT));
    float dispersion = 0.04 * g;

    // 限制文字区域的横向压缩，并避免上下边缘重复采样字形。
    float2 core = p * (1.0 - magnification);
    float glyphBand = u_glyphHalfH + 3.5 * u_dpr;
    float maxDisp = (14.0 + speedAmt * 4.0) * u_scale * g;
    float horizDisp = maxDisp * mix(0.28, 1.0, smoothstep(0.0, glyphBand, abs(core.y)));
    float vertDisp = min(maxDisp, max(0.0, abs(core.y) - glyphBand) / (1.0 + dispersion));
    float2 rimRefract = -grad * rimProfile * float2(horizDisp, vertDisp);
    float2 pos = u_center + core + rimRefract;
    if (foreground) {
        // 双线性采样会软化笔画。对覆盖率做 smoothstep，并按相同比例调整预乘颜色。
        float4 label = float4(content.eval(pos));
        label *= mix(1.0, label.a * (3.0 - 2.0 * label.a), g);
        return half4(mix(float4(orig), label, inside));
    }

    float3 refracted = sampleComposed(pos);
    if (edgeT > 0.0) {
        float2 spread = rimRefract * dispersion;
        float2 fringe = float2(sampleComposed(pos + spread).r, sampleComposed(pos - spread).b);
        refracted.rb = mix(refracted.rb, fringe, 0.65);
    }

    float3 lightBody = refracted * float3(1.01, 1.015, 1.02) + float3(0.025, 0.028, 0.035);
    float3 darkBody = refracted * float3(1.06, 1.07, 1.09) + float3(0.035, 0.038, 0.045);
    float3 glass = mix(refracted, mix(lightBody, darkBody, u_dark), mix(0.24, 0.28, u_dark) * g);

    float innerShade = smoothstep(0.48, 1.0, edgeT) * (1.0 - bevel);
    glass = mix(glass, shadowColor, innerShade * mix(0.10, 0.12, u_dark) * g);

    float2 normP = p / max(u_halfSize, float2(1.0));
    float topSheen = (1.0 - smoothstep(-0.55, 0.85, normP.x * 0.35 + normP.y * 0.95)) * (1.0 - edgeT * 0.45);
    glass = mix(glass, float3(1.0), topSheen * mix(0.20, 0.12, u_dark) * g);

    float facing = dot(grad, float2(-0.60, -0.80));
    float rimBand = mix(0.38 * rimProfile, 1.0, bevel);
    float fresnelA = smoothstep(0.25, 1.0, facing) * rimBand;
    float fresnelB = smoothstep(0.25, 1.0, -facing) * rimBand;

    glass = mix(glass, float3(1.0), clamp(fresnelA * mix(0.95, 0.60, u_dark) * g, 0.0, 1.0));
    glass += mix(float3(0.88, 0.94, 1.0), float3(0.74, 0.84, 0.98), u_dark) * fresnelB * mix(0.32, 0.26, u_dark) * g;

    float lightBias = facing * 0.5 + 0.5;
    float3 contourLight = mix(float3(0.76, 0.80, 0.86), float3(1.0), lightBias);
    float3 contourDark = mix(float3(0.38, 0.42, 0.48), float3(0.90, 0.94, 0.99), lightBias);
    glass = mix(glass, mix(contourLight, contourDark, u_dark), bevel * mix(0.56, 0.48, u_dark) * g);

    glass = mix(glass, u_restColor, 1.0 - g);
    return half4(mix(outer, float4(clamp(glass, 0.0, 1.0), 1.0), inside));
}
"""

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

private class PillLayers<T>(val surface: T, val foreground: T)

@RequiresApi(Build.VERSION_CODES.TIRAMISU)
private fun buildLiquidGlassRenderEffects(
    shaders: PillLayers<RuntimeShader>,
    surfaceSize: Size,
    trackOrigin: Offset,
    trackHeightPx: Float,
    centerX: Float,
    halfWidth: Float,
    halfHeight: Float,
    velocityNorm: Float,
    dpr: Float,
    glyphHalfHPx: Float,
    pressAmount: Float,
    isDark: Boolean,
    glassProgress: Float,
    backdropColor: Color,
    restColor: Color
): PillLayers<RenderEffect>? = runCatching {
    fun RuntimeShader.effect(origin: Offset): RenderEffect {
        setFloatUniform("u_center", origin.x + centerX, origin.y + trackHeightPx * 0.5f)
        setFloatUniform("u_halfSize", halfWidth, halfHeight)
        setFloatUniform("u_vel", velocityNorm)
        setFloatUniform("u_scale", trackHeightPx / 86f)
        setFloatUniform("u_dpr", dpr)
        setFloatUniform("u_glyphHalfH", glyphHalfHPx)
        setFloatUniform("u_glass", glassProgress)
        return AndroidRenderEffect.createRuntimeShaderEffect(this, "content").asComposeRenderEffect()
    }
    shaders.surface.setFloatUniform("u_res", surfaceSize.width, surfaceSize.height)
    shaders.surface.setFloatUniform("u_press", pressAmount)
    shaders.surface.setFloatUniform("u_dark", if (isDark) 1f else 0f)
    shaders.surface.setFloatUniform("u_backdrop", backdropColor.red, backdropColor.green, backdropColor.blue)
    shaders.surface.setFloatUniform("u_restColor", restColor.red, restColor.green, restColor.blue)
    PillLayers(shaders.surface.effect(trackOrigin), shaders.foreground.effect(Offset.Zero))
}.getOrNull()

private fun shadowPaint(tint: Color, blurRadius: Float) = AndroidPaint().apply {
    isAntiAlias = true
    color = tint.toArgb()
    maskFilter = BlurMaskFilter(blurRadius, BlurMaskFilter.Blur.NORMAL)
}

private fun DrawScope.drawSoftCapsuleShadow(offsetY: Float, paint: AndroidPaint) {
    if (size.width <= 1f || size.height <= 1f) return
    val radius = size.minDimension * 0.5f
    drawIntoCanvas { canvas ->
        canvas.nativeCanvas.drawRoundRect(0f, offsetY, size.width, size.height + offsetY, radius, radius, paint)
    }
}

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
    val reducedMotion = rememberBiliReducedMotionEnabled()
    val opaque = rememberBiliReducedTransparencyEnabled() || rememberBiliHighContrastEnabled()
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

    val shaders = remember(allowGlass) {
        if (!allowGlass || Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return@remember null
        runCatching {
            PillLayers(
                surface = RuntimeShader(LIQUID_GLASS_PILL_AGSL).apply { setFloatUniform("u_foreground", 0f) },
                foreground = RuntimeShader(LIQUID_GLASS_PILL_AGSL).apply { setFloatUniform("u_foreground", 1f) }
            )
        }.getOrNull()
    }

    val animateFallback = !reducedMotion && (
        Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || (allowGlass && shaders == null)
    )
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
    val canBlurLiveBackdrop = isFloatingDock &&
        allowGlass &&
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
        backdropLayer != null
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
        shaders, colors.isDark, density, restingHalfH, contentHalfHeightPx, backdropColor, restColor
    ) {
        derivedStateOf {
            val glassProgress = glassAnim.value.coerceIn(0f, 1f)
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || shaders == null ||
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
            buildLiquidGlassRenderEffects(
                shaders = shaders,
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
    val blurRadiusPx = with(density) { 18.dp.toPx() }
    val backdropBlurEffect = remember(canBlurLiveBackdrop, blurRadiusPx) {
        if (canBlurLiveBackdrop && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            runCatching {
                AndroidRenderEffect.createBlurEffect(
                    blurRadiusPx,
                    blurRadiusPx,
                    Shader.TileMode.CLAMP
                ).asComposeRenderEffect()
            }.getOrNull()
        } else {
            null
        }
    }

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
            .drawWithCache {
                if (!drawFloatingShadow) return@drawWithCache onDrawBehind {}
                val tint = if (colors.isDark) Color.Black else Color(0xFF0F172A)
                val ambient = shadowPaint(tint.copy(alpha = if (colors.isDark) 0.26f else 0.08f), 14.dp.toPx())
                val contact = shadowPaint(tint.copy(alpha = if (colors.isDark) 0.18f else 0.04f), 3.dp.toPx())
                onDrawBehind {
                    drawSoftCapsuleShadow(6.dp.toPx(), ambient)
                    drawSoftCapsuleShadow(1.5.dp.toPx(), contact)
                }
            }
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
