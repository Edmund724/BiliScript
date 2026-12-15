package com.biliscript.android.ui.theme

import android.graphics.BlurMaskFilter
import android.graphics.Paint as AndroidPaint
import android.graphics.RenderEffect as AndroidRenderEffect
import android.graphics.RuntimeShader
import android.graphics.Shader
import android.os.Build
import android.provider.Settings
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
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.layer.GraphicsLayer
import androidx.compose.ui.graphics.layer.drawLayer
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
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
    float lift = max(0.0, 1.0 - u_press * 0.35);

    float edgeDist = min(min(fragCoord.x, u_res.x - fragCoord.x), min(fragCoord.y, u_res.y - fragCoord.y));
    float canvasFade = smoothstep(0.0, max(2.5, 4.0 * u_dpr), edgeDist);

    float2 softShift = float2(0.0, (4.5 + speedAmt * 2.0) * lift) * u_scale;
    float dSoftShadow = sdRoundedBox(p - softShift, u_halfSize * float2(0.98, 0.96), r * 0.96);
    float softShadow = 1.0 - smoothstep(-2.0 * u_scale, 13.0 * u_scale, dSoftShadow);

    float2 contactShift = float2(0.0, (2.0 + speedAmt * 1.0) * lift) * u_scale;
    float dContactShadow = sdRoundedBox(p - contactShift, u_halfSize * float2(0.99, 0.97), r * 0.97);
    float contactShadow = 1.0 - smoothstep(-1.5 * u_scale, 5.5 * u_scale, dContactShadow);

    float3 shadowColor = mix(float3(0.06, 0.09, 0.16), float3(0.0, 0.01, 0.03), u_dark);
    float shadowAlpha = (softShadow * mix(0.11, 0.24, u_dark) + contactShadow * mix(0.08, 0.18, u_dark))
        * (1.0 - inside) * g * canvasFade;
    shadowAlpha = clamp(shadowAlpha, 0.0, 0.55);

    if (inside <= 0.001) {
        if (shadowAlpha <= 0.001) {
            return orig;
        }
        float outA = shadowAlpha + float(orig.a) * (1.0 - shadowAlpha);
        float3 outRgb = shadowColor * shadowAlpha + float3(orig.rgb) * (1.0 - shadowAlpha);
        return half4(clamp(outRgb, 0.0, 1.0), clamp(outA, 0.0, 1.0));
    }

    float2 grad = gradCapsule(p, halfLen);
    float bezelW = max(1.0, r * 0.56);
    float edgeT = clamp(1.0 + d / bezelW, 0.0, 1.0);

    float rimProfile = pow(edgeT, 2.75);
    float horizDisp = (14.0 + speedAmt * 4.0) * u_scale * g;
    float vertClear = max(0.0, r - u_glyphHalfH - 3.0 * u_dpr);
    float vertMaxDisp = max(0.0, vertClear / 1.04 - r * 0.065);
    float vertDisp = min(horizDisp, vertMaxDisp * g);
    float2 rimRefract = -grad * rimProfile * float2(horizDisp, vertDisp);
    float2 coreMag = -p * (0.065 * g);

    float3 refracted;
    refracted.r = sampleComposed(fragCoord + coreMag + rimRefract * (1.0 + 0.036 * g)).r;
    refracted.g = sampleComposed(fragCoord + coreMag + rimRefract).g;
    refracted.b = sampleComposed(fragCoord + coreMag + rimRefract * (1.0 - 0.036 * g)).b;

    float3 lightBody = refracted * float3(1.01, 1.02, 1.03) + float3(0.025, 0.030, 0.040);
    float3 darkBody = refracted * float3(1.07, 1.09, 1.13) + float3(0.030, 0.035, 0.045);
    float3 glass = mix(refracted, mix(lightBody, darkBody, u_dark), mix(0.24, 0.28, u_dark) * g);

    float strokeBand = smoothstep(0.90, 0.99, edgeT);
    float innerShade = smoothstep(0.55, 0.92, edgeT) * (1.0 - strokeBand);
    glass *= 1.0 - innerShade * mix(0.045, 0.0, u_dark) * g;

    float2 normP = p / max(u_halfSize, float2(1.0));
    float topSheen = (1.0 - smoothstep(-0.55, 0.85, normP.x * 0.35 + normP.y * 0.95)) * (1.0 - edgeT * 0.45);
    glass = mix(glass, float3(1.0), topSheen * mix(0.22, 0.12, u_dark) * g);

    float rimBand = pow(edgeT, 3.1);
    float2 dirA = normalize(float2(-0.60, -0.80));
    float2 dirB = normalize(float2(0.60, 0.80));
    float fresnelA = pow(max(0.0, dot(grad, dirA)), 1.45) * rimBand;
    float fresnelB = pow(max(0.0, dot(grad, dirB)), 1.75) * rimBand;

    glass = mix(glass, float3(1.0), clamp(fresnelA * mix(0.92, 0.62, u_dark) * g, 0.0, 1.0));
    glass = mix(
        glass,
        mix(float3(0.95, 0.97, 1.0), float3(0.86, 0.91, 0.98), u_dark),
        clamp(fresnelB * mix(0.55, 0.40, u_dark) * g, 0.0, 1.0)
    );

    float lightBias = clamp(dot(grad, dirA) * 0.5 + 0.5, 0.0, 1.0);
    float3 contourLight = mix(float3(0.76, 0.80, 0.86), float3(1.0), lightBias);
    float3 contourDark = mix(float3(0.42, 0.47, 0.56), float3(0.92, 0.95, 1.0), lightBias);
    glass = mix(glass, mix(contourLight, contourDark, u_dark), strokeBand * mix(0.62, 0.52, u_dark) * g);
    glass = clamp(glass, 0.0, 1.0);

    float blendIn = inside * smoothstep(0.0, 0.15, g);
    float3 outerRgb = shadowColor * shadowAlpha + float3(orig.rgb) * (1.0 - shadowAlpha);
    float outerA = shadowAlpha + float(orig.a) * (1.0 - shadowAlpha);
    float3 finalRgb = glass * blendIn + outerRgb * (1.0 - blendIn);
    float finalA = blendIn + outerA * (1.0 - blendIn);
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
    trackHeightPx: Float,
    centerX: Float,
    centerY: Float,
    halfWidth: Float,
    halfHeight: Float,
    velocityNorm: Float,
    dpr: Float,
    glyphHalfHPx: Float,
    pressAmount: Float,
    isDark: Boolean,
    glassProgress: Float,
    backdropColor: Color
): androidx.compose.ui.graphics.RenderEffect? = runCatching {
    val scale = (trackHeightPx / 86f).coerceIn(0.35f, 3.0f)
    shader.setFloatUniform("u_res", widthPx, heightPx)
    shader.setFloatUniform("u_center", centerX, centerY)
    shader.setFloatUniform("u_halfSize", halfWidth, halfHeight)
    shader.setFloatUniform("u_vel", velocityNorm)
    shader.setFloatUniform("u_scale", scale)
    shader.setFloatUniform("u_dpr", dpr)
    shader.setFloatUniform("u_glyphHalfH", glyphHalfHPx)
    shader.setFloatUniform("u_press", pressAmount)
    shader.setFloatUniform("u_dark", if (isDark) 1f else 0f)
    shader.setFloatUniform("u_glass", glassProgress)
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
    outerPadding: Dp = 4.dp,
    slotGap: Dp = 2.dp,
    elevatedFloatingBar: Boolean = false,
    variant: LiquidGlassTrackVariant = if (elevatedFloatingBar) {
        LiquidGlassTrackVariant.FLOATING_DOCK
    } else {
        LiquidGlassTrackVariant.INLINE_PILL
    },
    contentHalfHeight: Dp = 9.dp,
    backdropColor: Color = BiliScriptTheme.colors.canvas,
    backdropLayer: GraphicsLayer? = null,
    backdropOriginInRoot: Offset = Offset.Zero,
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
    val currentIsEditorial by rememberUpdatedState(colors.isEditorial)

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
    val bleedX = 14.dp
    val bleedY = 8.dp
    val bleedXPx = with(density) { bleedX.roundToPx() }
    val bleedYPx = with(density) { bleedY.roundToPx() }
    val bleedXPxF = bleedXPx.toFloat()
    val bleedYPxF = bleedYPx.toFloat()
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
                stiffness = 380f,
                visibilityThreshold = 0.35f
            )
            launch { centerX.animateTo(target.center, animSpec) }
            launch { pillWidth.animateTo(target.width, animSpec) }
        }
    }

    val targetCenter = targetSlot?.center ?: centerX.value
    val targetWidth = targetSlot?.width ?: pillWidth.value
    val isTraveling = initialized && !reducedMotion &&
        abs(centerX.value - targetCenter) > max(targetWidth * 0.08f, 8f)
    val wantGlass = !colors.isEditorial && !reducedMotion && initialized &&
        (isPressingPill || isDragging || isTraveling)

    LaunchedEffect(wantGlass, reducedMotion, colors.isEditorial) {
        if (reducedMotion || colors.isEditorial) {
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

    val effectiveVelocityNorm = if (isDragging) {
        dragVelocityNorm
    } else if (reducedMotion || trackSize.width <= 0) {
        0f
    } else {
        ((centerX.velocity / max(trackSize.width * 2.1f, 360f)) * 0.42f).coerceIn(-1f, 1f)
    }

    val activeDisplayIndex = if (isDragging && previewIndex in 0 until count) previewIndex else safeSelected
    val glassProgress = glassAnim.value.coerceIn(0f, 1f)
    val supportsAgslRuntime = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && runtimeShader != null
    val canUseAgslNow =
        supportsAgslRuntime &&
            !colors.isEditorial &&
            !reducedMotion &&
            initialized &&
            trackSize.width > 4 &&
            trackSize.height > 4 &&
            pillWidth.value > 2f &&
            glassProgress > 0.004f

    val absVel = abs(effectiveVelocityNorm)
    val restingHalfW = if (initialized && pillWidth.value > 2f) pillWidth.value * 0.5f else 0f
    val restingHalfH = if (trackSize.height > 4) {
        max(4f, trackSize.height * 0.5f - outerPaddingPx)
    } else {
        0f
    }

    val lensHalfW = if (restingHalfW > 2f) {
        max(4f, restingHalfW * (1f + 0.10f * glassProgress) * (1f + 0.12f * absVel * glassProgress))
    } else {
        0f
    }
    val lensHalfH = if (restingHalfH > 2f) {
        max(4f, restingHalfH * (1f + 0.22f * glassProgress) * (1f - 0.04f * absVel * glassProgress))
    } else {
        0f
    }
    val pillCenterX = centerX.value
    val lensCenterX = bleedXPxF + pillCenterX
    val lensCenterY = bleedYPxF + trackSize.height * 0.5f

    val dragModifier = if (count > 1) {
        Modifier.pointerInput(count, allSlotsMeasured, reducedMotion) {
            if (!allSlotsMeasured) return@pointerInput
            awaitEachGesture {
                val down = awaitFirstDown(requireUnconsumed = false)
                if (!currentEnabled) return@awaitEachGesture
                val velocityTracker = VelocityTracker()
                velocityTracker.addPosition(down.uptimeMillis, down.position)
                val onPillDown = initialized &&
                    !reducedMotion &&
                    !currentIsEditorial &&
                    abs(down.position.x - centerX.value) <= pillWidth.value * 0.58f
                if (onPillDown) {
                    isPressingPill = true
                }
                var startedDrag = false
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
                    startedDrag = true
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

                    isPressingPill = false
                    isDragging = false
                    previewIndex = -1
                    dragVelocityNorm = 0f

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
                } finally {
                    isPressingPill = false
                    isDragging = false
                    previewIndex = -1
                    dragVelocityNorm = 0f
                    if (startedDrag) {
                        if (!reducedMotion) {
                            scope.launch {
                                pressAnim.animateTo(0f, spring(dampingRatio = 0.85f, stiffness = 500f))
                            }
                        } else {
                            scope.launch { pressAnim.snapTo(0f) }
                        }
                    }
                }
            }
        }
    } else {
        Modifier
    }

    val isFloatingDock = variant == LiquidGlassTrackVariant.FLOATING_DOCK
    val canBlurLiveBackdrop = isFloatingDock &&
        !colors.isEditorial &&
        !reducedMotion &&
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
        backdropLayer != null
    var trackOriginInRoot by remember { mutableStateOf(Offset.Zero) }

    val resolvedTrackBg = when {
        !isFloatingDock -> Color.Transparent
        colors.isEditorial -> colors.pillTrackBg
        canBlurLiveBackdrop -> colors.pillTrackBg
        colors.isDark -> Color(0xFF181B1F).copy(alpha = 0.86f)
        else -> Color(0xFFFFFFFF).copy(alpha = 0.84f)
    }
    val resolvedTrackBorder = if (isFloatingDock) colors.pillTrackBorder else colors.border
    val resolvedIndicatorColor = if (isFloatingDock) colors.pillIndicatorTop else colors.accentSoft
    val drawFloatingShadow = isFloatingDock && !colors.isEditorial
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
            .drawBehind {
                if (drawFloatingShadow) {
                    val ambientAlpha = if (colors.isDark) 0.34f else 0.10f
                    val contactAlpha = if (colors.isDark) 0.22f else 0.05f
                    val shadowTint = if (colors.isDark) Color.Black else Color(0xFF0F172A)
                    drawSoftCapsuleShadow(
                        left = 0f,
                        top = 0f,
                        width = size.width,
                        height = size.height,
                        offsetY = 6.dp.toPx(),
                        blurRadius = 16.dp.toPx(),
                        color = shadowTint.copy(alpha = ambientAlpha)
                    )
                    drawSoftCapsuleShadow(
                        left = 0f,
                        top = 0f,
                        width = size.width,
                        height = size.height,
                        offsetY = 1.5.dp.toPx(),
                        blurRadius = 4.dp.toPx(),
                        color = shadowTint.copy(alpha = contactAlpha)
                    )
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
        val shaderEffect = if (canUseAgslNow && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            runtimeShader?.let { shader ->
                buildLiquidGlassRenderEffect(
                    shader = shader,
                    widthPx = trackSize.width.toFloat() + bleedXPxF * 2f,
                    heightPx = trackSize.height.toFloat() + bleedYPxF * 2f,
                    trackHeightPx = trackSize.height.toFloat(),
                    centerX = lensCenterX,
                    centerY = lensCenterY,
                    halfWidth = lensHalfW,
                    halfHeight = lensHalfH,
                    velocityNorm = effectiveVelocityNorm,
                    dpr = density.density,
                    glyphHalfHPx = contentHalfHeightPx,
                    pressAmount = pressAnim.value,
                    isDark = colors.isDark,
                    glassProgress = glassProgress,
                    backdropColor = backdropColor
                )
            }
        } else {
            null
        }
        val useAgslNow = shaderEffect != null

        // RenderNode 扩展四周透明 bleed 区域，使液态玻璃膨大与浮空阴影超出轨道时不被裁切，同时外层占位与触控坐标保持原始轨道尺寸。
        Layout(
            content = {
                Box(
                    modifier = Modifier
                        .then(if (fillWidth) Modifier.fillMaxWidth() else Modifier)
                        .graphicsLayer {
                            clip = false
                            renderEffect = shaderEffect
                        }
                        .drawWithContent {
                            val trackLeft = bleedXPxF
                            val trackTop = bleedYPxF
                            val trackW = (size.width - bleedXPxF * 2f).coerceAtLeast(0f)
                            val trackH = (size.height - bleedYPxF * 2f).coerceAtLeast(0f)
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
                                if (drawFloatingShadow) {
                                    val sheenAlpha = if (colors.isDark) 0.18f else 0.85f
                                    drawRoundRect(
                                        brush = Brush.verticalGradient(
                                            colors = listOf(
                                                Color.White.copy(alpha = sheenAlpha),
                                                Color.Transparent
                                            ),
                                            startY = trackTop + strokePx,
                                            endY = trackTop + trackH * 0.38f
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

                                if (initialized && restingHalfW > 2f && restingHalfH > 2f) {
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
                                    } else {
                                        val flatAlpha = if (useAgslNow) (1f - glassProgress).coerceIn(0f, 1f) else 1f
                                        if (flatAlpha > 0.004f) {
                                            val fallbackScaleX = if (!supportsAgslRuntime && !reducedMotion) {
                                                1f + 0.08f * absVel + 0.02f * pressAnim.value
                                            } else {
                                                1f
                                            }
                                            val fallbackScaleY = if (!supportsAgslRuntime && !reducedMotion) {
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
                                                color = resolvedIndicatorColor.copy(
                                                    alpha = resolvedIndicatorColor.alpha * flatAlpha
                                                ),
                                                topLeft = Offset(left, top),
                                                size = Size(w, h),
                                                cornerRadius = CornerRadius(r, r)
                                            )
                                        }
                                    }
                                }
                            }

                            drawContent()
                        }
                ) {
                    Box(
                        modifier = Modifier
                            .then(if (fillWidth) Modifier.fillMaxWidth() else Modifier)
                            .padding(horizontal = bleedX, vertical = bleedY)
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
                minHeight = (constraints.minHeight + bleedYPx * 2).coerceAtLeast(0),
                maxHeight = if (constraints.hasBoundedHeight) {
                    (constraints.maxHeight + bleedYPx * 2).coerceAtLeast(0)
                } else {
                    Constraints.Infinity
                }
            )
            val placeable = measurables.first().measure(expandedConstraints)
            val trackW = (placeable.width - bleedXPx * 2).coerceAtLeast(0)
            val trackH = (placeable.height - bleedYPx * 2).coerceAtLeast(0)
            layout(trackW, trackH) {
                placeable.placeRelative(-bleedXPx, -bleedYPx)
            }
        }
    }
}
