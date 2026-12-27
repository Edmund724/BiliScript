package com.biliscript.mobile.richmedia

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
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliType
import com.biliscript.mobile.theme.biliHorizontalScroll
import com.biliscript.mobile.theme.codeTextStyle

internal const val TAG_MATH_BLOCK = "math_block"
internal const val TAG_MATH_INLINE = "math_inline"

@Composable
private fun Modifier.formulaViewport(overflow: Boolean): Modifier {
    if (!overflow) return this
    return biliHorizontalScroll().padding(bottom = BiliScriptSpacing.related)
}

@Composable
internal fun MathBlock(source: String, modifier: Modifier) {
    val colors = BiliScriptTheme.colors
    val renderer = LocalRichMediaRenderer.current
    BoxWithConstraints(modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
        val measure = renderer?.formulaMeasurer(
            fontSize = MaterialTheme.typography.bodyLarge.fontSize * BiliType.MATH_SCALE,
            color = colors.textPrimary,
            inline = false,
            maxWidthPx = constraints.maxWidth.takeIf { constraints.hasBoundedWidth }
        )
        val content = measure?.invoke(source)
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
    val renderer = LocalRichMediaRenderer.current
    if (formulas.isEmpty() || renderer == null) {
        Text(text, modifier, color = color, style = style, textAlign = textAlign, onTextLayout = onTextLayout)
        return
    }
    val measure = renderer.formulaMeasurer(style.fontSize * BiliType.MATH_SCALE, color, inline = true)
    BoxWithConstraints(modifier, propagateMinConstraints = true) {
        val density = LocalDensity.current
        val inline = buildMap {
            for (tex in formulas) {
                val content = measure(tex) ?: continue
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
