package com.biliscript.harmony

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import com.biliscript.mobile.markdown.MarkdownView
import com.biliscript.mobile.richmedia.*
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.theme.*
import com.hrm.latex.renderer.font.rememberDefaultLatexFonts

private const val SERIES =
    """S_{10}=1+\frac{1}{2}+\frac{1}{4}+\frac{1}{8}+\frac{1}{16}+\frac{1}{32}+\frac{1}{64}+\frac{1}{128}+\frac{1}{256}+\frac{1}{512}=\frac{1023}{512}"""
private const val INVALID = """\unknown{x+1}"""

private val diagrams = """
    ~~~mermaid
    flowchart LR
      A[首项] --> B[乘公比] --> C[下一项]
    ~~~

    ~~~svg
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 280 68">
      <g fill="currentColor">
        <rect x="4" y="2" width="40" height="64"/>
        <rect x="62" y="34" width="40" height="32"/>
        <rect x="120" y="50" width="40" height="16"/>
        <rect x="178" y="58" width="40" height="8"/>
        <rect x="236" y="62" width="40" height="4"/>
      </g>
    </svg>
    ~~~
""".trimIndent()

private object FormulaRenderer : LatexRichMediaRenderer() {
    override val fullscreenProperties = DialogProperties()

    @Composable
    override fun snapshot(spec: RichMediaBlockSpec, widthPx: Int, theme: RichMediaThemeSnapshot) =
        RichMediaRenderState.Failed
}

@Composable
internal fun FormulaSample(mode: ReaderThemeMode) {
    SampleTheme(mode = mode) {
        CompositionLocalProvider(LocalRichMediaRenderer provides FormulaRenderer) {
            Box(Modifier.fillMaxSize().verticalScroll(rememberScrollState()), contentAlignment = Alignment.TopCenter) {
                Column(
                    Modifier.padding(BiliScriptTheme.pageGutter).widthIn(max = 280.dp).fillMaxWidth(),
                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.group)
                ) {
                    val colors = BiliScriptTheme.colors
                    val type = MaterialTheme.typography
                    Text("等比数列", style = type.headlineLarge, color = colors.textPrimary)
                    val fonts = rememberDefaultLatexFonts()
                    if (fonts.mainBytes?.let { fonts.matchesTextMetrics(fonts.main, it) } != true ||
                        fonts.mathBytes?.let { fonts.matchesTextMetrics(fonts.math, it) } != true) {
                        Text("等待 KaTeX 字体", style = type.bodyLarge, color = colors.textSecondary)
                        return@Column
                    }
                    val text = remember { parseInlineMathToAnnotatedString("公比为 \$q=\\frac{1}{2}\$ 时，后一项是前一项的一半。") }
                    var aligned by remember { mutableStateOf(false) }
                    MathText(text, style = type.bodyLarge, color = colors.textPrimary) { layout ->
                        val slot = layout.placeholderRects.singleOrNull()
                        aligned = slot != null && slot.width > 0 && layout.firstBaseline in slot.top..slot.bottom
                    }
                    Text("前十项的和", style = type.titleMedium, color = colors.textSecondary)
                    BoxWithConstraints(Modifier.fillMaxWidth()) {
                        val size = type.bodyLarge.fontSize * BiliType.MATH_SCALE
                        val color = colors.textPrimary
                        val natural = FormulaRenderer.formulaMeasurer(size, color, false)(SERIES)?.placeholder
                        val narrow = FormulaRenderer.formulaMeasurer(size, color, false, constraints.maxWidth)
                        val wrapped = narrow(SERIES)?.placeholder
                        val fits = with(LocalDensity.current) {
                            natural != null && wrapped != null && natural.width.toPx() > constraints.maxWidth &&
                                wrapped.width.toPx() <= constraints.maxWidth && wrapped.height > natural.height
                        }
                        Column(verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.group)) {
                            MathBlock(SERIES, Modifier)
                            Text("无法解析的公式", style = type.titleMedium, color = colors.textSecondary)
                            MathBlock(INVALID, Modifier)
                            val status = when {
                                !aligned -> "请检查行内公式的位置"
                                !fits -> "请检查公式宽度和换行"
                                narrow(INVALID) != null -> "请检查非法公式的源码回退"
                                BiliScriptTheme.isDark -> "KaTeX · 深色"
                                else -> "KaTeX · 浅色"
                            }
                            Text(status, style = type.labelMedium, color = colors.textSecondary)
                            MarkdownView(diagrams)
                        }
                    }
                }
            }
        }
    }
}
