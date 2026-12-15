package com.biliscript.android.ui.theme

import android.graphics.BlurMaskFilter
import android.graphics.Paint as AndroidPaint
import android.graphics.RenderEffect as AndroidRenderEffect
import android.graphics.RuntimeShader
import android.os.Build
import android.provider.Settings
import androidx.annotation.RequiresApi
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.Spring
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
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asComposeRenderEffect
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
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
uniform float3 u_backdrop;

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

float3 sampleWithAura(float2 pos) {
    float3 base = sampleComposed(pos);
    float2 rel = (pos - u_center) / max(float2(u_halfSize.x * 1.9, u_halfSize.y * 2.5), float2(1.0));
    float aura = exp(-dot(rel, rel) * 1.15);
    float3 skyTint = mix(float3(0.376, 0.647, 0.980), float3(0.220, 0.741, 0.973), 0.55);
    float lum = dot(base, float3(0.299, 0.587, 0.114));
    float surfaceMask = mix(smoothstep(0.18, 0.88, lum), smoothstep(0.72, 0.14, lum), u_dark);
    float auraMix = mix(0.24, 0.20, u_dark);
    return mix(base, mix(base, skyTint, auraMix), aura * surfaceMask);
}

half4 main(float2 fragCoord) {
    half4 orig = content.eval(fragCoord);
    if (u_halfSize.x < 2.0 || u_halfSize.y < 2.0) {
        return orig;
    }

    float2 p = fragCoord - u_center;
    float r = min(u_halfSize.x, u_halfSize.y);
    float halfLen = max(0.0, u_halfSize.x - r);
    float d = sdRoundedBox(p, u_halfSize, r);

    float aa = max(1.0, 1.15 * u_scale);
    float inside = 1.0 - smoothstep(-aa, aa, d);

    float speedAmt = clamp(abs(u_vel), 0.0, 1.0);
    float lift = max(0.0, 1.0 - u_press * 0.42);
    float2 shadowShift = float2(2.0, (5.5 + speedAmt * 2.5) * lift) * u_scale;
    float dShadow = sdRoundedBox(p - shadowShift, u_halfSize * float2(0.97, 0.95), r * 0.95);
    float contactShadow = 1.0 - smoothstep(-2.0 * u_scale, 9.5 * u_scale, dShadow);
    float3 shadowColor = mix(float3(0.0, 0.375, 0.79), float3(0.0, 0.02, 0.06), u_dark);
    float shadowAlpha = contactShadow * mix(0.15, 0.30, u_dark) * (1.0 - inside);

    if (inside <= 0.001) {
        if (shadowAlpha <= 0.001) {
            return orig;
        }
        float outA = shadowAlpha + float(orig.a) * (1.0 - shadowAlpha);
        float3 outRgb = shadowColor * shadowAlpha + float3(orig.rgb) * (1.0 - shadowAlpha);
        return half4(clamp(outRgb, 0.0, 1.0), clamp(outA, 0.0, 1.0));
    }

    float2 grad = gradCapsule(p, halfLen);
    float bezelW = max(1.0, r * 0.78);
    float edgeT = clamp(1.0 + d / bezelW, 0.0, 1.0);

    float rimProfile = pow(edgeT, 2.05);
    float horizDisp = (24.0 + speedAmt * 6.0) * u_scale;
    float vertClear = max(0.0, r - u_glyphHalfH - 3.0 * u_dpr);
    float vertMaxDisp = max(0.0, vertClear / 1.12 - r * 0.075);
    float vertDisp = min(horizDisp, vertMaxDisp);
    float2 rimRefract = -grad * rimProfile * float2(horizDisp, vertDisp);
    float2 coreMag = -p * 0.07;

    float3 refracted;
    refracted.r = sampleWithAura(fragCoord + coreMag + rimRefract * 1.12).r;
    refracted.g = sampleWithAura(fragCoord + coreMag + rimRefract * 1.00).g;
    refracted.b = sampleWithAura(fragCoord + coreMag + rimRefract * 0.88).b;

    float3 lightBody = refracted * float3(0.95, 0.99, 1.03) + float3(0.015, 0.045, 0.075);
    float3 darkBody = refracted * float3(1.04, 1.09, 1.16) + float3(0.025, 0.045, 0.075);
    float3 glass = mix(refracted, mix(lightBody, darkBody, u_dark), mix(0.28, 0.30, u_dark));

    float2 normP = p / max(u_halfSize, float2(1.0));
    float topSheen = smoothstep(0.85, -0.55, normP.x * 0.35 + normP.y * 0.95) * (1.0 - edgeT * 0.45);
    glass = mix(glass, float3(1.0), topSheen * mix(0.19, 0.11, u_dark));

    float rimBand = pow(edgeT, 3.2);
    float2 dirA = normalize(float2(-0.60, -0.80));
    float2 dirB = normalize(float2(0.60, 0.80));
    float fresnelA = pow(max(0.0, dot(grad, dirA)), 1.45) * rimBand;
    float fresnelB = pow(max(0.0, dot(grad, dirB)), 1.75) * rimBand;

    glass = mix(glass, float3(0.99, 0.995, 1.0), clamp(fresnelA * mix(0.94, 0.56, u_dark), 0.0, 1.0));
    glass += mix(float3(0.220, 0.741, 0.973), float3(0.28, 0.72, 1.0), u_dark) * fresnelB * mix(0.58, 0.44, u_dark);

    float strokeBand = smoothstep(0.90, 0.99, edgeT);
    float lightBias = clamp(dot(grad, dirA) * 0.5 + 0.5, 0.0, 1.0);
    float3 contourLight = mix(float3(0.58, 0.74, 0.92), float3(1.0), lightBias);
    float3 contourDark = mix(float3(0.26, 0.44, 0.64), float3(0.86, 0.93, 1.0), lightBias);
    glass = mix(glass, mix(contourLight, contourDark, u_dark), strokeBand * mix(0.58, 0.48, u_dark));
    glass = clamp(glass, 0.0, 1.0);

    float3 outerRgb = shadowColor * shadowAlpha + float3(orig.rgb) * (1.0 - shadowAlpha);
    float outerA = shadowAlpha + float(orig.a) * (1.0 - shadowAlpha);
    float3 finalRgb = glass * inside + outerRgb * (1.0 - inside);
    float finalA = inside + outerA * (1.0 - inside);
    return half4(clamp(finalRgb, 0.0, 1.0), clamp(finalA, 0.0, 1.0));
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

@Composable
private fun rememberReducedMotionEnabled(): Boolean {
    val context = LocalContext.current
    return remember(context) {
        runCatching {
            Settings.Global.getFloat(
                context.contentResolver,
                Settings.Global.ANIMATOR_DURATION_SCALE,
                1f
            ) <= 0.01f
        }.getOrDefault(false)
    }
}

@RequiresApi(Build.VERSION_CODES.TIRAMISU)
private fun buildLiquidGlassRenderEffect(
    shader: RuntimeShader,
    widthPx: Float,
    heightPx: Float,
    centerX: Float,
    centerY: Float,
    halfWidth: Float,
    halfHeight: Float,
    velocityNorm: Float,
    dpr: Float,
    glyphHalfHPx: Float,
    pressAmount: Float,
    isDark: Boolean,
    backdropColor: Color
): androidx.compose.ui.graphics.RenderEffect? = runCatching {
    val scale = (heightPx / 86f).coerceIn(0.35f, 3.0f)
    shader.setFloatUniform("u_res", widthPx, heightPx)
    shader.setFloatUniform("u_center", centerX, centerY)
    shader.setFloatUniform("u_halfSize", halfWidth, halfHeight)
    shader.setFloatUniform("u_vel", velocityNorm)
    shader.setFloatUniform("u_scale", scale)
    shader.setFloatUniform("u_dpr", dpr)
    shader.setFloatUniform("u_glyphHalfH", glyphHalfHPx)
    shader.setFloatUniform("u_press", pressAmount)
    shader.setFloatUniform("u_dark", if (isDark) 1f else 0f)
    shader.setFloatUniform("u_backdrop", backdropColor.red, backdropColor.green, backdropColor.blue)
    AndroidRenderEffect.createRuntimeShaderEffect(shader, "content").asComposeRenderEffect()
}.getOrNull()

private fun DrawScope.drawSoftCapsuleShadow(
    left: Float,
    top: Float,
    width: Float,
    height: Float,
    offsetY: Float,
    blurRadius: Float,
    color: Color
) {
    if (width <= 1f || height <= 1f || blurRadius <= 0.5f) return
    val radius = min(width, height) * 0.5f
    drawIntoCanvas { canvas ->
        val paint = AndroidPaint().apply {
            isAntiAlias = true
            this.color = color.toArgb()
            maskFilter = BlurMaskFilter(blurRadius, BlurMaskFilter.Blur.NORMAL)
        }
        canvas.nativeCanvas.drawRoundRect(
            left,
            top + offsetY,
            left + width,
            top + height + offsetY,
            radius,
            radius,
            paint
        )
    }
}

@Composable
internal fun BiliLiquidGlassPillTrack(
    count: Int,
    selectedIndex: Int,
    onSelectIndex: (Int) -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    fillWidth: Boolean = true,
    outerPadding: Dp = 4.dp,
    slotGap: Dp = 2.dp,
    elevatedFloatingBar: Boolean = false,
    contentHalfHeight: Dp = 9.dp,
    backdropColor: Color = BiliScriptTheme.colors.canvas,
    itemContent: @Composable BoxScope.(index: Int, visuallyActive: Boolean, onTap: () -> Unit) -> Unit
) {
    val colors = BiliScriptTheme.colors
    val density = LocalDensity.current
    val scope = rememberCoroutineScope()
    val reducedMotion = rememberReducedMotionEnabled()

    val safeSelected = if (count > 0) selectedIndex.coerceIn(0, count - 1) else 0
    val currentSelected by rememberUpdatedState(safeSelected)
    val currentOnSelect by rememberUpdatedState(onSelectIndex)
    val currentEnabled by rememberUpdatedState(enabled)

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
    var isDragging by remember { mutableStateOf(false) }
    var previewIndex by remember { mutableIntStateOf(-1) }
    var dragVelocityNorm by remember { mutableFloatStateOf(0f) }
    var suppressTapUntilMs by remember { mutableLongStateOf(0L) }

    val runtimeShader = remember {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            runCatching { RuntimeShader(LIQUID_GLASS_PILL_AGSL) }.getOrNull()
        } else {
            null
        }
    }

    val outerPaddingPx = with(density) { outerPadding.toPx() }
    val strokePx = with(density) { 1.dp.toPx() }
    val contentHalfHeightPx = with(density) { contentHalfHeight.toPx() }
    val allSlotsMeasured = count > 0 && slotBounds.size == count && slotBounds.all { it.width > 1f }

    val targetSlot = if (allSlotsMeasured) slotBounds[safeSelected] else null

    LaunchedEffect(safeSelected, allSlotsMeasured, targetSlot?.center, targetSlot?.width, reducedMotion) {
        val target = targetSlot ?: return@LaunchedEffect
        if (isDragging) return@LaunchedEffect
        if (!initialized || reducedMotion) {
            centerX.snapTo(target.center)
            pillWidth.snapTo(target.width)
            initialized = true
        } else {
            val animSpec = spring<Float>(
                dampingRatio = 0.84f,
                stiffness = 460f,
                visibilityThreshold = 0.35f
            )
            launch { centerX.animateTo(target.center, animSpec) }
            launch { pillWidth.animateTo(target.width, animSpec) }
        }
    }

    val effectiveVelocityNorm = if (isDragging) {
        dragVelocityNorm
    } else if (reducedMotion || trackSize.width <= 0) {
        0f
    } else {
        ((centerX.velocity / max(trackSize.width * 2.1f, 360f)) * 0.42f).coerceIn(-1f, 1f)
    }

    val activeDisplayIndex = if (isDragging && previewIndex in 0 until count) previewIndex else safeSelected
    val canUseAgsl =
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            runtimeShader != null &&
            !colors.isEditorial &&
            !reducedMotion &&
            initialized &&
            trackSize.width > 4 &&
            trackSize.height > 4 &&
            pillWidth.value > 2f

    val absVel = abs(effectiveVelocityNorm)
    val stretchX = if (reducedMotion) 1f else 1f + 0.16f * absVel + 0.022f * pressAnim.value
    val stretchY = if (reducedMotion) 1f else 1f - 0.045f * absVel - 0.025f * pressAnim.value

    val pillHalfW = if (initialized && pillWidth.value > 2f) {
        val bleedX = if (canUseAgsl) min(with(density) { 1.5.dp.toPx() }, outerPaddingPx * 0.4f) else 0f
        max(4f, (pillWidth.value * 0.5f + bleedX) * stretchX)
    } else {
        0f
    }
    val pillHalfH = if (trackSize.height > 4) {
        val baseH = if (canUseAgsl) {
            max(4f, trackSize.height * 0.5f - with(density) { 1.dp.toPx() })
        } else {
            max(4f, trackSize.height * 0.5f - outerPaddingPx)
        }
        max(4f, baseH * stretchY)
    } else {
        0f
    }
    val pillCenterX = centerX.value
    val pillCenterY = trackSize.height * 0.5f

    val dragModifier = if (count > 1) {
        Modifier.pointerInput(count, allSlotsMeasured, reducedMotion) {
            if (!allSlotsMeasured) return@pointerInput
            awaitEachGesture {
                val down = awaitFirstDown(requireUnconsumed = false)
                if (!currentEnabled) return@awaitEachGesture
                val velocityTracker = VelocityTracker()
                velocityTracker.addPosition(down.uptimeMillis, down.position)
                var grabOffset = 0f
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
                grabOffset = if (onPill) down.position.x - centerX.value else 0f
                isDragging = true
                previewIndex = currentSelected
                if (!reducedMotion) {
                    scope.launch {
                        pressAnim.animateTo(1f, spring(dampingRatio = 0.85f, stiffness = 500f))
                    }
                }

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
                    previewIndex = nearest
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

                isDragging = false
                previewIndex = -1
                dragVelocityNorm = 0f
                suppressTapUntilMs = android.os.SystemClock.uptimeMillis() + 140L

                if (!reducedMotion) {
                    scope.launch {
                        pressAnim.animateTo(0f, spring(dampingRatio = 0.85f, stiffness = 500f))
                    }
                } else {
                    scope.launch { pressAnim.snapTo(0f) }
                }

                val finalSlot = slots[finalIndex]
                scope.launch {
                    if (reducedMotion) {
                        centerX.snapTo(finalSlot.center)
                        pillWidth.snapTo(finalSlot.width)
                    } else {
                        val releaseSpring = spring<Float>(
                            dampingRatio = 0.82f,
                            stiffness = 420f,
                            visibilityThreshold = 0.35f
                        )
                        launch {
                            centerX.animateTo(
                                targetValue = finalSlot.center,
                                animationSpec = releaseSpring,
                                initialVelocity = releaseVx
                            )
                        }
                        launch {
                            pillWidth.animateTo(
                                targetValue = finalSlot.width,
                                animationSpec = releaseSpring
                            )
                        }
                    }
                }

                if (finalIndex != currentSelected) {
                    currentOnSelect(finalIndex)
                }
            }
        }
    } else {
        Modifier
    }

    Box(
        modifier = modifier
            .then(if (fillWidth) Modifier.fillMaxWidth() else Modifier)
            .onSizeChanged { trackSize = it }
            .drawBehind {
                if (colors.pillTrackHasShadow) {
                    if (elevatedFloatingBar) {
                        drawSoftCapsuleShadow(
                            left = 0f,
                            top = 0f,
                            width = size.width,
                            height = size.height,
                            offsetY = 6.dp.toPx(),
                            blurRadius = 16.dp.toPx(),
                            color = Color(0xFF0F172A).copy(alpha = 0.10f)
                        )
                        drawSoftCapsuleShadow(
                            left = 0f,
                            top = 0f,
                            width = size.width,
                            height = size.height,
                            offsetY = 1.5.dp.toPx(),
                            blurRadius = 4.dp.toPx(),
                            color = Color(0xFF0F172A).copy(alpha = 0.05f)
                        )
                    } else {
                        drawSoftCapsuleShadow(
                            left = 0f,
                            top = 0f,
                            width = size.width,
                            height = size.height,
                            offsetY = 2.dp.toPx(),
                            blurRadius = 7.dp.toPx(),
                            color = Color(0xFF0F172A).copy(alpha = 0.06f)
                        )
                        drawSoftCapsuleShadow(
                            left = 0f,
                            top = 0f,
                            width = size.width,
                            height = size.height,
                            offsetY = 1.dp.toPx(),
                            blurRadius = 2.dp.toPx(),
                            color = Color(0xFF0F172A).copy(alpha = 0.04f)
                        )
                    }
                }

                if (!colors.isEditorial && initialized && pillHalfW > 2f && pillHalfH > 2f) {
                    val shadowLeft = pillCenterX - pillHalfW * 0.96f
                    val shadowTop = pillCenterY - pillHalfH * 0.92f
                    val shadowW = pillHalfW * 1.92f
                    val shadowH = pillHalfH * 1.84f
                    if (!colors.isDark) {
                        drawSoftCapsuleShadow(
                            left = shadowLeft,
                            top = shadowTop,
                            width = shadowW,
                            height = shadowH,
                            offsetY = 4.dp.toPx(),
                            blurRadius = 12.dp.toPx(),
                            color = Color(0xFF006CD8).copy(alpha = if (canUseAgsl) 0.16f else 0.14f)
                        )
                    } else {
                        drawSoftCapsuleShadow(
                            left = shadowLeft,
                            top = shadowTop,
                            width = shadowW,
                            height = shadowH,
                            offsetY = 4.dp.toPx(),
                            blurRadius = 12.dp.toPx(),
                            color = Color.Black.copy(alpha = 0.36f)
                        )
                    }
                }
            }
            .then(dragModifier)
    ) {
        val shaderEffect = if (canUseAgsl && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            runtimeShader?.let { shader ->
                buildLiquidGlassRenderEffect(
                    shader = shader,
                    widthPx = trackSize.width.toFloat(),
                    heightPx = trackSize.height.toFloat(),
                    centerX = pillCenterX,
                    centerY = pillCenterY,
                    halfWidth = pillHalfW,
                    halfHeight = pillHalfH,
                    velocityNorm = effectiveVelocityNorm,
                    dpr = density.density,
                    glyphHalfHPx = contentHalfHeightPx,
                    pressAmount = pressAnim.value,
                    isDark = colors.isDark,
                    backdropColor = backdropColor
                )
            }
        } else {
            null
        }
        val useAgslNow = shaderEffect != null

        Box(
            modifier = Modifier
                .then(if (fillWidth) Modifier.fillMaxWidth() else Modifier)
                .graphicsLayer {
                    shape = CircleShape
                    clip = false
                    renderEffect = shaderEffect
                }
                .drawWithContent {
                    val trackRadius = size.height * 0.5f
                    drawRoundRect(
                        color = colors.pillTrackBg,
                        cornerRadius = CornerRadius(trackRadius, trackRadius)
                    )
                    if (colors.pillTrackHasShadow) {
                        drawRoundRect(
                            brush = Brush.verticalGradient(
                                colors = listOf(
                                    Color.White.copy(alpha = 0.92f),
                                    Color.Transparent
                                ),
                                startY = strokePx,
                                endY = size.height * 0.35f
                            ),
                            topLeft = Offset(strokePx, strokePx),
                            size = Size(
                                width = (size.width - strokePx * 2f).coerceAtLeast(0f),
                                height = (size.height - strokePx * 2f).coerceAtLeast(0f)
                            ),
                            cornerRadius = CornerRadius(
                                (trackRadius - strokePx).coerceAtLeast(0f),
                                (trackRadius - strokePx).coerceAtLeast(0f)
                            ),
                            style = Stroke(width = strokePx)
                        )
                    }
                    drawRoundRect(
                        color = colors.pillTrackBorder,
                        topLeft = Offset(strokePx * 0.5f, strokePx * 0.5f),
                        size = Size(
                            width = (size.width - strokePx).coerceAtLeast(0f),
                            height = (size.height - strokePx).coerceAtLeast(0f)
                        ),
                        cornerRadius = CornerRadius(
                            (trackRadius - strokePx * 0.5f).coerceAtLeast(0f),
                            (trackRadius - strokePx * 0.5f).coerceAtLeast(0f)
                        ),
                        style = Stroke(width = strokePx)
                    )

                    if (!useAgslNow && initialized && pillHalfW > 2f && pillHalfH > 2f) {
                        val left = (pillCenterX - pillHalfW).coerceIn(
                            outerPaddingPx * 0.25f,
                            (size.width - pillHalfW * 2f - outerPaddingPx * 0.25f).coerceAtLeast(0f)
                        )
                        val top = pillCenterY - pillHalfH
                        val w = pillHalfW * 2f
                        val h = pillHalfH * 2f
                        val r = min(w, h) * 0.5f

                        if (colors.isEditorial) {
                            drawRoundRect(
                                color = colors.pillIndicatorTop,
                                topLeft = Offset(left, top),
                                size = Size(w, h),
                                cornerRadius = CornerRadius(r, r)
                            )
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
                        } else {
                            drawRoundRect(
                                brush = Brush.verticalGradient(
                                    colors = listOf(colors.pillIndicatorTop, colors.pillIndicatorBottom),
                                    startY = top,
                                    endY = top + h
                                ),
                                topLeft = Offset(left, top),
                                size = Size(w, h),
                                cornerRadius = CornerRadius(r, r)
                            )
                            drawRoundRect(
                                brush = Brush.linearGradient(
                                    colors = if (colors.isDark) {
                                        listOf(
                                            Color.White.copy(alpha = 0.26f),
                                            Color(0xFF5CB3FF).copy(alpha = 0.22f)
                                        )
                                    } else {
                                        listOf(
                                            Color.White.copy(alpha = 0.96f),
                                            Color(0xFF38BDF8).copy(alpha = 0.34f)
                                        )
                                    },
                                    start = Offset(left, top),
                                    end = Offset(left + w, top + h)
                                ),
                                topLeft = Offset(left + strokePx, top + strokePx),
                                size = Size((w - strokePx * 2f).coerceAtLeast(0f), (h - strokePx * 2f).coerceAtLeast(0f)),
                                cornerRadius = CornerRadius(
                                    (r - strokePx).coerceAtLeast(0f),
                                    (r - strokePx).coerceAtLeast(0f)
                                ),
                                style = Stroke(width = strokePx)
                            )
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
                    }

                    drawContent()
                }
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
                            if (currentEnabled && android.os.SystemClock.uptimeMillis() >= suppressTapUntilMs) {
                                currentOnSelect(index)
                            }
                        }
                    }
                }
            }
        }
    }
}
