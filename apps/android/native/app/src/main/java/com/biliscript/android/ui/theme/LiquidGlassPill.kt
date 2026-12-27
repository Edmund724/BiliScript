package com.biliscript.android.ui.theme

import android.graphics.BlurMaskFilter
import android.graphics.Paint as AndroidPaint
import android.graphics.RenderEffect as AndroidRenderEffect
import android.graphics.RuntimeShader
import android.graphics.Shader
import android.os.Build
import androidx.annotation.RequiresApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.RenderEffect
import androidx.compose.ui.graphics.asComposeRenderEffect
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.theme.PillEffects
import com.biliscript.mobile.theme.PillFrame
import com.biliscript.mobile.theme.PillLayers
import com.biliscript.mobile.theme.PillLens
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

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

@RequiresApi(Build.VERSION_CODES.TIRAMISU)
private fun PillFrame.render(shaders: PillLayers<RuntimeShader>): PillLayers<RenderEffect>? = runCatching {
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

internal object AndroidPillEffects : PillEffects {
    override val supportsLens = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU

    override fun createLens(): PillLens? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return null
        return runCatching {
            val shaders = PillLayers(
                surface = RuntimeShader(LIQUID_GLASS_PILL_AGSL).apply { setFloatUniform("u_foreground", 0f) },
                foreground = RuntimeShader(LIQUID_GLASS_PILL_AGSL).apply { setFloatUniform("u_foreground", 1f) }
            )
            PillLens { frame -> frame.render(shaders) }
        }.getOrNull()
    }

    override fun blur(radius: Float): RenderEffect? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return null
        return runCatching {
            AndroidRenderEffect.createBlurEffect(radius, radius, Shader.TileMode.CLAMP).asComposeRenderEffect()
        }.getOrNull()
    }

    override fun shadow(dark: Boolean): Modifier = Modifier.drawWithCache {
        val tint = if (dark) Color.Black else Color(0xFF0F172A)
        val ambient = shadowPaint(tint.copy(alpha = if (dark) 0.26f else 0.08f), 14.dp.toPx())
        val contact = shadowPaint(tint.copy(alpha = if (dark) 0.18f else 0.04f), 3.dp.toPx())
        onDrawBehind {
            drawSoftCapsuleShadow(6.dp.toPx(), ambient)
            drawSoftCapsuleShadow(1.5.dp.toPx(), contact)
        }
    }
}
