package com.biliscript.android.ui.widgets

import com.biliscript.mobile.widgets.NativeWidgetKind
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.MutableIntState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.IntOffset
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliScriptTouchMin
import com.biliscript.mobile.theme.tabularNumberStyle
import java.math.BigDecimal
import kotlin.math.abs
import kotlin.math.roundToInt

private fun Double.readout(): String {
    val number = BigDecimal.valueOf(this).stripTrailingZeros()
    return if (number.scale() in -8..8) number.toPlainString() else number.toString()
}

@Composable
internal fun ChartWidgetCard(data: NativeChartData, seekLimit: Double?, onJumpToTime: (Double) -> Unit) {
    val selected = rememberSaveable(data) { mutableIntStateOf(0) }
    var visible by rememberSaveable(data) { mutableIntStateOf((1 shl data.series.size) - 1) }
    val heading = listOfNotNull(
        data.title.ifBlank { NativeWidgetKind.CHART.label },
        "示例数据".takeIf { data.sample }
    ).joinToString(" · ")
    DiagramCard(heading) { expanded ->
        ChartPlot(data, visible, selected, expanded)
        val index = selected.intValue
        DiagramSelection(
            data.labels[index], index, data.labels.size, data.timestamps[index], seekLimit, onJumpToTime
        ) { selected.intValue = it }
        data.series.forEachIndexed { slot, series ->
            val bit = 1 shl slot
            val shown = visible and bit != 0
            val colors = BiliScriptTheme.colors
            Row(
                Modifier.fillMaxWidth().heightIn(min = BiliScriptTouchMin)
                    .toggleable(
                        value = shown,
                        enabled = visible != bit,
                        role = Role.Checkbox,
                        onValueChange = { visible = visible xor bit }
                    ),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
            ) {
                Spacer(Modifier.size(10.dp).background(if (shown) colors.chartSeries[slot] else colors.border, CircleShape))
                Text(
                    series.name,
                    modifier = Modifier.weight(1f),
                    style = MaterialTheme.typography.bodySmall,
                    color = if (shown) colors.textPrimary else colors.textFaint
                )
                Text(
                    if (shown) series.values[index]?.let { "${it.readout()} ${data.unit}".trimEnd() } ?: "缺失" else "已隐藏",
                    modifier = Modifier.weight(1f),
                    textAlign = TextAlign.End,
                    style = tabularNumberStyle(MaterialTheme.typography.labelLarge),
                    color = if (shown) colors.textPrimary else colors.textSecondary
                )
            }
        }
    }
}

@Composable
private fun ChartPlot(data: NativeChartData, visible: Int, selected: MutableIntState, expanded: Boolean) {
    val colors = BiliScriptTheme.colors
    val haptic = LocalHapticFeedback.current
    val height = if (expanded) 312.dp else 164.dp
    val axisStyle = tabularNumberStyle(MaterialTheme.typography.labelSmall)
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)) {
        Box(Modifier.height(height).widthIn(max = 96.dp), contentAlignment = Alignment.CenterEnd) {
            data.ticks.forEach { tick ->
                Text(
                    tick.label,
                    modifier = Modifier.offset {
                        IntOffset(0, (data.y(tick.value, height.toPx()) - height.toPx() / 2).roundToInt())
                    },
                    style = axisStyle, color = colors.textSecondary,
                    maxLines = 1, overflow = TextOverflow.Ellipsis
                )
            }
        }
        Column(Modifier.weight(1f)) {
            fun nearestIndex(x: Float, width: Int): Int {
                val fraction = x / width.coerceAtLeast(1)
                return data.positions.indices.minBy { abs(data.positions[it] - fraction) }
            }
            Box(
                Modifier.fillMaxWidth().height(height).testTag("diagram_chart_plot")
                    .pointerInput(data) { detectTapGestures { selected.intValue = nearestIndex(it.x, size.width) } }
                    .pointerInput(data) {
                        detectHorizontalDragGestures { change, _ ->
                            change.consume()
                            val next = nearestIndex(change.position.x, size.width)
                            if (next != selected.intValue) {
                                selected.intValue = next
                                haptic.performHapticFeedback(HapticFeedbackType.SegmentFrequentTick)
                            }
                        }
                    }
                    .drawWithCache {
                        val layers = buildChartLayers(data, visible, size, colors.chartSeries)
                        val line = Stroke(width = 2.dp.toPx())
                        val rule = Stroke(
                            width = 1.5.dp.toPx(),
                            pathEffect = PathEffect.dashPathEffect(floatArrayOf(6.dp.toPx(), 4.dp.toPx()))
                        )
                        onDrawBehind {
                            data.ticks.forEach { tick ->
                                val y = data.y(tick.value, size.height)
                                val color = if (tick.value == 0.0) colors.textFaint else colors.border
                                drawLine(color, Offset(0f, y), Offset(size.width, y))
                            }
                            layers.forEach { layer -> layer.fill?.let { drawPath(it, layer.color) } }
                            val x = size.width * data.positions[selected.intValue].toFloat()
                            drawLine(colors.card, Offset(x, 0f), Offset(x, size.height), 3.dp.toPx())
                            drawLine(colors.textPrimary, Offset(x, 0f), Offset(x, size.height), 1.dp.toPx())
                            layers.forEach { layer ->
                                layer.edge?.let { drawPath(it, layer.color, style = if (layer.rule) rule else line) }
                                layer.points.forEach { (index, point) ->
                                    val active = index == selected.intValue
                                    drawCircle(layer.color, if (active) 5.dp.toPx() else 2.5.dp.toPx(), point)
                                    if (active) drawCircle(colors.card, 2.dp.toPx(), point)
                                }
                            }
                        }
                    }
            )
            if (data.labels.size > 1) Row(Modifier.fillMaxWidth().padding(top = BiliScriptSpacing.detail)) {
                Text(
                    data.labels.first(), Modifier.weight(1f), style = axisStyle, color = colors.textSecondary,
                    maxLines = 1, overflow = TextOverflow.Ellipsis
                )
                Text(
                    data.labels.last(), Modifier.weight(1f), style = axisStyle, color = colors.textSecondary,
                    textAlign = TextAlign.End, maxLines = 1, overflow = TextOverflow.Ellipsis
                )
            }
        }
    }
}

private data class ChartLayer(
    val color: Color,
    val fill: Path? = null,
    val edge: Path? = null,
    val points: List<Pair<Int, Offset>> = emptyList(),
    val rule: Boolean = false
)

private fun NativeChartData.y(value: Double, height: Float): Float =
    ((max - value.coerceIn(min, max)) / (max - min) * height).toFloat()

private fun buildChartLayers(
    data: NativeChartData,
    visible: Int,
    size: Size,
    colors: List<Color>
): List<ChartLayer> {
    val slots = data.series.indices.filter { visible and (1 shl it) != 0 }
    val bars = slots.filter { data.series[it].type == ChartMark.BAR }
    val positive = DoubleArray(data.labels.size)
    val negative = DoubleArray(data.labels.size)
    val groupWidth = size.width * data.barWidth.toFloat()
    val baseline = data.y(0.0, size.height)
    val fills = mutableListOf<ChartLayer>()
    val strokes = mutableListOf<ChartLayer>()
    for (slot in slots) {
        val series = data.series[slot]
        val color = colors[slot]
        val path = Path()
        when (series.type) {
            ChartMark.BAR -> {
                val width = if (data.stacked) groupWidth else groupWidth / bars.size
                val offset = if (data.stacked) 0f else bars.indexOf(slot) * width
                series.values.forEachIndexed { i, value ->
                    if (value == null) return@forEachIndexed
                    val totals = if (value < 0) negative else positive
                    val from = if (data.stacked) totals[i] else 0.0
                    val to = from + value
                    totals[i] = to
                    val left = size.width * data.positions[i].toFloat() - groupWidth / 2 + offset
                    val top = data.y(maxOf(from, to), size.height)
                    val bottom = data.y(minOf(from, to), size.height)
                    path.addRect(Rect(left, top, left + width, bottom))
                }
                fills.add(ChartLayer(color, fill = path))
            }
            ChartMark.RULE -> {
                val y = data.y(series.values.first() ?: continue, size.height)
                path.moveTo(0f, y)
                path.lineTo(size.width, y)
                strokes.add(ChartLayer(color, edge = path, rule = true))
            }
            ChartMark.AREA, ChartMark.LINE, ChartMark.POINT -> {
                val area = if (series.type == ChartMark.AREA) Path() else null
                val points = mutableListOf<Pair<Int, Offset>>()
                series.values.forEachIndexed { i, value ->
                    if (value == null) return@forEachIndexed
                    val x = size.width * data.positions[i].toFloat()
                    val y = data.y(value, size.height)
                    points.add(i to Offset(x, y))
                    if (series.type == ChartMark.POINT) return@forEachIndexed
                    if (series.values.getOrNull(i - 1) == null) {
                        path.moveTo(x, y)
                        area?.moveTo(x, baseline)
                    } else {
                        path.lineTo(x, y)
                    }
                    area?.lineTo(x, y)
                    if (series.values.getOrNull(i + 1) == null) {
                        area?.lineTo(x, baseline)
                        area?.close()
                    }
                }
                if (area != null) fills.add(0, ChartLayer(color.copy(alpha = 0.16f), fill = area))
                strokes.add(ChartLayer(color, edge = path, points = points))
            }
        }
    }
    return fills + strokes
}
