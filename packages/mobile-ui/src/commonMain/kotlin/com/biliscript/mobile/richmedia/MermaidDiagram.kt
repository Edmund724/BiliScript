package com.biliscript.mobile.richmedia

import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Density
import com.biliscript.mobile.theme.BiliScriptTheme
import dev.maradona.layout.LayoutOptions
import dev.maradona.layout.SequenceLayoutOptions
import dev.maradona.parse.FlowchartParser
import dev.maradona.parse.MindmapParser
import dev.maradona.parse.SequenceParser
import dev.maradona.parse.StateParser
import dev.maradona.render.MaradonaLayout
import dev.maradona.render.MaradonaMindmapLayout
import dev.maradona.render.MaradonaSequenceLayout
import dev.maradona.render.MaradonaStateLayout
import dev.maradona.render.MaradonaTheme
import dev.maradona.render.measureFlowchartLayoutForExport
import dev.maradona.render.measureMindmapLayoutForExport
import dev.maradona.render.measureSequenceLayoutForExport
import dev.maradona.render.measureStateLayoutForExport

private const val MAX_SOURCE_LENGTH = 12_000
private const val MAX_NODES = 80
private const val MAX_EDGES = 128

@Composable
internal fun rememberMermaidDiagram(source: String): NativeDiagram? {
    val colors = BiliScriptTheme.colors
    val font = BiliScriptTheme.typography.material.bodyMedium
    val theme = remember(colors, font) {
        MaradonaTheme.fromHost(
            background = colors.card,
            surface = colors.surface2,
            border = colors.textFaint,
            text = colors.textPrimary,
            mutedText = colors.textSecondary,
            accent = colors.accent,
            onAccent = colors.onAccent,
            secondaryAccent = colors.success,
            warning = colors.warn,
            error = colors.danger,
            seriesPalette = colors.chartSeries,
            baseFontSize = font.fontSize
        )
    }
    val density = LocalDensity.current
    val measurer = rememberTextMeasurer()
    return remember(source, theme, density, measurer) {
        try {
            prepareDiagram(source, theme, density, measurer)
        } catch (_: Exception) {
            null
        }
    }
}

private fun prepareDiagram(
    source: String,
    theme: MaradonaTheme,
    density: Density,
    measurer: TextMeasurer
): NativeDiagram? {
    if (source.length !in 1..MAX_SOURCE_LENGTH) return null
    if (source.lineSequence().sumOf { 1 + it.count { c -> c == ';' } } > 192) return null
    val lines = FlowchartParser.stripDirectives(source).lineSequence()
        .map { it.substringBefore("%%").trim() }.filter { it.isNotEmpty() }
    val header = lines.firstOrNull()?.takeWhile { it.isLetterOrDigit() || it == '-' }?.lowercase()
    return when (header) {
        "graph", "flowchart" -> {
            val chart = FlowchartParser.parse(source)
            if (chart.nodes.size !in 1..MAX_NODES || chart.edges.size > MAX_EDGES ||
                chart.subgraphs.size > MAX_NODES || chart.nodes.any { it.action != null }
            ) return null
            val layout = measureFlowchartLayoutForExport(chart, theme, LayoutOptions(), density, measurer)
            diagram("流程图", layout.width, layout.height) {
                MaradonaLayout(chart, theme, autoDirection = false)
            }
        }
        "sequencediagram" -> {
            val chart = SequenceParser.parse(source)
            if (chart.participants.size !in 1..MAX_NODES || chart.participants.any { it.links.isNotEmpty() }) return null
            val layout = measureSequenceLayoutForExport(chart, theme, SequenceLayoutOptions(), density, measurer)
            diagram("时序图", layout.width, layout.height) { MaradonaSequenceLayout(chart, theme) }
        }
        "mindmap" -> {
            val chart = MindmapParser.parse(source)
            if (chart.nodes.size !in 1..MAX_NODES) return null
            val options = LayoutOptions(nodeGap = 18f, layerGap = 54f)
            val layout = measureMindmapLayoutForExport(chart, theme, options, density, measurer)
            diagram("思维导图", layout.width, layout.height) { MaradonaMindmapLayout(chart, theme, layoutOptions = options) }
        }
        "statediagram", "statediagram-v2" -> {
            val chart = StateParser.parse(source)
            if (chart.states.size !in 1..MAX_NODES || chart.states.any { it.id.isBlank() } ||
                chart.transitions.size > MAX_EDGES
            ) return null
            val options = LayoutOptions(nodeGap = 44f, layerGap = 48f)
            val layout = measureStateLayoutForExport(chart, theme, options, density, measurer)
            diagram("状态图", layout.width, layout.height) {
                MaradonaStateLayout(chart, theme, autoDirection = false, layoutOptions = options)
            }
        }
        else -> null
    }
}

private fun diagram(label: String, width: Float, height: Float, content: @Composable () -> Unit): NativeDiagram? {
    // Compose 测量约束需要同时表示两个方向的像素尺寸。
    if (width !in 1f..16_000f || height !in 1f..16_000f) return null
    return NativeDiagram(label, width / height) { modifier ->
        FitDiagram(modifier, content)
    }
}

@Composable
private fun FitDiagram(modifier: Modifier, content: @Composable () -> Unit) {
    Layout(content, modifier) { children, constraints ->
        val child = children.single().measure(Constraints())
        val width = if (constraints.hasBoundedWidth) constraints.maxWidth else child.width
        val height = if (constraints.hasBoundedHeight) constraints.maxHeight else child.height
        val scale = minOf(width.toFloat() / child.width, height.toFloat() / child.height)
        layout(width, height) {
            child.placeWithLayer((width - child.width) / 2, (height - child.height) / 2) {
                scaleX = scale
                scaleY = scale
            }
        }
    }
}
