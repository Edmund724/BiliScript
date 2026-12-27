package com.biliscript.android.ui.richmedia

import com.biliscript.mobile.richmedia.INLINE_MATH_TAG
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Density
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliType
import com.biliscript.android.ui.theme.biliHorizontalScroll
import com.biliscript.mobile.theme.codeTextStyle
import com.hrm.latex.parser.LatexParser
import com.hrm.latex.parser.ParseDiagnostic
import com.hrm.latex.renderer.measure.LatexMeasurerState
import com.hrm.latex.renderer.measure.rememberLatexMeasurer
import com.hrm.latex.renderer.model.LatexConfig
import com.hrm.latex.renderer.model.LatexTheme
import com.hrm.latex.renderer.model.LineBreakingConfig
import kotlinx.coroutines.CancellationException

internal const val TAG_MATH_BLOCK = "math_block"
internal const val TAG_MATH_INLINE = "math_inline"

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

@Composable
private fun Modifier.formulaViewport(overflow: Boolean): Modifier {
    if (!overflow) return this
    return biliHorizontalScroll().padding(bottom = BiliScriptSpacing.related)
}

@Composable
internal fun MathBlock(source: String, modifier: Modifier) {
    val colors = BiliScriptTheme.colors
    val measurer = rememberLatexMeasurer()
    BoxWithConstraints(modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
        val config = LatexConfig(
            fontSize = MaterialTheme.typography.bodyLarge.fontSize * BiliType.MATH_SCALE,
            theme = LatexTheme.light(colors.textPrimary),
            lineBreaking = LineBreakingConfig(enabled = constraints.hasBoundedWidth, maxWidth = constraints.maxWidth.toFloat())
        )
        val content = measurer.formula(source, config, inline = false)
        if (content == null) {
            Text(
                source,
                style = codeTextStyle(MaterialTheme.typography.bodyMedium),
                color = colors.textSecondary,
                modifier = Modifier.testTag(TAG_RICH_MEDIA_FALLBACK)
            )
            return@BoxWithConstraints
        }
        // 换行只在运算符处生效，矩阵等不可拆分的元素需要保留自然宽度。
        val overflow = with(LocalDensity.current) { content.placeholder.width.toPx() > constraints.maxWidth }
        val viewport = Modifier.fillMaxWidth().testTag(TAG_MATH_BLOCK).semantics {
            contentDescription = "公式 $source"
        }
        Box(
            modifier = viewport.formulaViewport(overflow),
            contentAlignment = Alignment.Center
        ) {
            content.children(source)
        }
    }
}

@Composable
internal fun MathText(
    text: AnnotatedString,
    modifier: Modifier = Modifier,
    style: TextStyle,
    color: Color,
    textAlign: TextAlign? = null,
    onTextLayout: (TextLayoutResult) -> Unit = {}
) {
    val formulas = remember(text) { text.getStringAnnotations(INLINE_MATH_TAG, 0, text.length).map { it.item }.distinct() }
    if (formulas.isEmpty()) {
        Text(text, modifier, color = color, style = style, textAlign = textAlign, onTextLayout = onTextLayout)
        return
    }
    val measurer = rememberLatexMeasurer()
    val config = LatexConfig(fontSize = style.fontSize * BiliType.MATH_SCALE, theme = LatexTheme.light(color))
    BoxWithConstraints(modifier, propagateMinConstraints = true) {
        val density = LocalDensity.current
        val inline = buildMap {
            for (tex in formulas) {
                val content = measurer.formula(tex, config, inline = true) ?: continue
                put(tex, content.inParagraph(density, constraints.maxWidth))
            }
        }
        Text(text, color = color, style = style, textAlign = textAlign, onTextLayout = onTextLayout, inlineContent = inline)
    }
}

private fun InlineTextContent.inParagraph(density: Density, maxWidthPx: Int): InlineTextContent {
    // Text 会丢弃放不下一行的占位符。将占位宽度限制在行内，保留内部公式的原始尺寸。
    val overflow = with(density) { placeholder.width.toPx() > maxWidthPx }
    val slot = if (overflow) {
        with(density) {
            placeholder.copy(
                width = maxWidthPx.toFloat().toSp(),
                height = (placeholder.height.toDp() + BiliScriptSpacing.related).toSp()
            )
        }
    } else placeholder
    return InlineTextContent(slot) { source ->
        val modifier = Modifier.testTag(TAG_MATH_INLINE)
        Box(modifier.formulaViewport(overflow)) { children(source) }
    }
}
