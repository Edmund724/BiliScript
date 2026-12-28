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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.RenderEffect
import androidx.compose.ui.graphics.asComposeRenderEffect
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import com.biliscript.mobile.theme.PILL_SHADER
import com.biliscript.mobile.theme.PillEffects
import com.biliscript.mobile.theme.PillFrame
import com.biliscript.mobile.theme.PillLayers
import com.biliscript.mobile.theme.PillLens
import com.biliscript.mobile.theme.bindPillUniforms
import com.biliscript.mobile.theme.floatingPillShadows

@RequiresApi(Build.VERSION_CODES.TIRAMISU)
private fun PillFrame.render(shaders: PillLayers<RuntimeShader>): PillLayers<RenderEffect>? = runCatching {
    fun RuntimeShader.effect(foreground: Boolean): RenderEffect {
        bindPillUniforms(foreground, this::setFloatUniform, this::setFloatUniform, this::setFloatUniform)
        return AndroidRenderEffect.createRuntimeShaderEffect(this, "content").asComposeRenderEffect()
    }
    PillLayers(shaders.surface.effect(foreground = false), shaders.foreground.effect(foreground = true))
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
                surface = RuntimeShader(PILL_SHADER).apply { setFloatUniform("u_foreground", 0f) },
                foreground = RuntimeShader(PILL_SHADER).apply { setFloatUniform("u_foreground", 1f) }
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
        val layers = floatingPillShadows(dark).map { it.offset.y.toPx() to shadowPaint(it.color, it.radius.toPx()) }
        onDrawBehind {
            for ((offset, paint) in layers) drawSoftCapsuleShadow(offset, paint)
        }
    }
}
