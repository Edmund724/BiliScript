package com.biliscript.android.ui.richmedia

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.window.DialogProperties
import com.biliscript.mobile.richmedia.RichMediaBlockSpec
import com.biliscript.mobile.richmedia.RichMediaRenderState
import com.biliscript.mobile.richmedia.RichMediaRenderer
import com.biliscript.mobile.richmedia.RichMediaThemeSnapshot
import com.hrm.latex.parser.LatexParser
import com.hrm.latex.parser.ParseDiagnostic
import com.hrm.latex.renderer.measure.LatexMeasurerState
import com.hrm.latex.renderer.measure.rememberLatexMeasurer
import com.hrm.latex.renderer.model.LatexConfig
import com.hrm.latex.renderer.model.LatexTheme
import com.hrm.latex.renderer.model.LineBreakingConfig
import kotlinx.coroutines.CancellationException

internal object AndroidRichMediaRenderer : RichMediaRenderer {
    override val fullscreenProperties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)

    @Composable
    override fun formulaMeasurer(
        fontSize: TextUnit,
        color: Color,
        inline: Boolean,
        maxWidthPx: Int?
    ): @Composable (String) -> InlineTextContent? {
        val measurer = rememberLatexMeasurer()
        val config = if (inline) {
            LatexConfig(fontSize = fontSize, theme = LatexTheme.light(color))
        } else {
            LatexConfig(
                fontSize = fontSize,
                theme = LatexTheme.light(color),
                lineBreaking = LineBreakingConfig(
                    enabled = maxWidthPx != null,
                    maxWidth = (maxWidthPx ?: Constraints.Infinity).toFloat()
                )
            )
        }
        return { tex -> measurer.formula(tex, config, inline) }
    }

    @Composable
    override fun snapshot(
        spec: RichMediaBlockSpec,
        widthPx: Int,
        theme: RichMediaThemeSnapshot
    ): RichMediaRenderState {
        val context = LocalContext.current
        val width = widthPx.coerceIn(120, RichMediaSandboxEngine.MAX_CAPTURE_WIDTH_PX)
        val cacheKey = remember(spec, width, theme) {
            RichMediaSandboxEngine.cache.buildCacheKey(spec, width, theme)
        }
        var state by remember(cacheKey) {
            val bitmap = RichMediaSandboxEngine.cache.get(cacheKey)
            mutableStateOf<RichMediaRenderState>(
                if (bitmap == null) RichMediaRenderState.Loading else RichMediaRenderState.Ready(bitmap.asImageBitmap())
            )
        }
        LaunchedEffect(cacheKey) {
            if (state is RichMediaRenderState.Ready) return@LaunchedEffect
            state = RichMediaSandboxEngine.renderSnapshot(context, spec, width, theme).fold(
                onSuccess = { RichMediaRenderState.Ready(it.asImageBitmap()) },
                onFailure = { RichMediaRenderState.Failed }
            )
        }
        return state
    }
}

// 渲染器可将未知指令画成局部红字。先检查诊断，确保错误时保留完整源码和参数。
@Composable
private fun LatexMeasurerState.formula(
    tex: String,
    config: LatexConfig,
    inline: Boolean
): InlineTextContent? {
    val dark = isSystemInDarkTheme()
    return remember(this, tex, config, inline, dark) {
        try {
            val parsed = LatexParser().parseWithDiagnostics(tex)
            if (parsed.diagnostics.any { it.severity == ParseDiagnostic.Severity.ERROR }) return@remember null
            inlineContent(if (inline) "\\textstyle $tex" else tex, config, dark)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            null
        }
    }
}
