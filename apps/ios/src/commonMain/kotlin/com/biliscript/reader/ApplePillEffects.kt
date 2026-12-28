package com.biliscript.reader

import androidx.compose.foundation.shape.CircleShape
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.dropShadow
import androidx.compose.ui.graphics.BlurEffect
import androidx.compose.ui.graphics.RenderEffect
import androidx.compose.ui.graphics.TileMode
import androidx.compose.ui.graphics.asComposeRenderEffect
import androidx.compose.ui.graphics.shadow.Shadow
import com.biliscript.mobile.theme.PILL_SHADER
import com.biliscript.mobile.theme.PillEffects
import com.biliscript.mobile.theme.PillFrame
import com.biliscript.mobile.theme.PillLayers
import com.biliscript.mobile.theme.PillLens
import com.biliscript.mobile.theme.bindPillUniforms
import com.biliscript.mobile.theme.floatingPillShadows
import org.jetbrains.skia.ImageFilter
import org.jetbrains.skia.RuntimeEffect
import org.jetbrains.skia.RuntimeShaderBuilder

private fun RuntimeShaderBuilder.effect(frame: PillFrame, foreground: Boolean): RenderEffect {
    frame.bindPillUniforms(foreground, this::uniform, this::uniform, this::uniform)
    return ImageFilter.makeRuntimeShader(this, "content", null).asComposeRenderEffect()
}

internal object ApplePillEffects : PillEffects {
    override val supportsLens = true

    // 编译结果只读，可跨窗口复用。可变的 uniform 随每条胶囊轨道独立保留。
    private val program by lazy { runCatching { RuntimeEffect.makeForShader(PILL_SHADER) }.getOrNull() }

    override fun createLens(): PillLens? {
        val shader = program ?: return null
        return runCatching {
            val surface = RuntimeShaderBuilder(shader).apply { uniform("u_foreground", 0f) }
            val foreground = RuntimeShaderBuilder(shader).apply { uniform("u_foreground", 1f) }
            PillLens { frame ->
                runCatching {
                    PillLayers(surface.effect(frame, foreground = false), foreground.effect(frame, foreground = true))
                }.getOrNull()
            }
        }.getOrNull()
    }

    override fun blur(radius: Float): RenderEffect = BlurEffect(radius, radius, TileMode.Clamp)

    override fun shadow(dark: Boolean) = floatingPillShadows(dark).fold<Shadow, Modifier>(Modifier) { layer, shadow ->
        layer.dropShadow(CircleShape, shadow)
    }
}
