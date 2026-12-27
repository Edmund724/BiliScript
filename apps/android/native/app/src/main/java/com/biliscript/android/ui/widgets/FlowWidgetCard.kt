package com.biliscript.android.ui.widgets

import com.biliscript.mobile.widgets.NativeWidgetKind
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliSlider
import kotlin.math.abs
import kotlin.math.roundToInt

@Composable
internal fun FlowWidgetCard(data: NativeFlowData, seekLimit: Double?, onJumpToTime: (Double) -> Unit) {
    var index by rememberSaveable(data) { mutableIntStateOf(0) }
    DiagramCard(data.title.ifBlank { NativeWidgetKind.FLOW.label }) { expanded ->
        val step = data.steps[index]
        val colors = BiliScriptTheme.colors
        val label = if (data.parameter.isBlank()) step.label else "${data.parameter} · ${step.label}"
        DiagramSelection(label, index, data.steps.size, step.timestamp, seekLimit, onJumpToTime) { index = it }
        if (data.parameter.isNotBlank() && data.steps.size > 1) {
            BiliSlider(
                value = index.toFloat(),
                onValueChange = { index = it.roundToInt() },
                valueRange = 0f..data.steps.lastIndex.toFloat(),
                steps = data.steps.size - 2,
                modifier = Modifier
                    .semantics {
                        contentDescription = data.parameter
                        stateDescription = step.label
                    }
                    .onPreviewKeyEvent { event ->
                        if (event.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
                        index = when (event.key) {
                            Key.DirectionLeft -> (index - 1).coerceAtLeast(0)
                            Key.DirectionRight -> (index + 1).coerceAtMost(data.steps.lastIndex)
                            else -> return@onPreviewKeyEvent false
                        }
                        true
                    }
            )
        }
        FlowPath(data, step, expanded)
        if (step.detail.isNotBlank()) {
            Text(
                step.detail, Modifier.padding(vertical = BiliScriptSpacing.related),
                style = MaterialTheme.typography.bodyMedium, color = colors.textSecondary
            )
        }
    }
}

@Composable
private fun FlowPath(data: NativeFlowData, step: FlowStep, expanded: Boolean) {
    val centers = remember(data.nodes) { mutableStateMapOf<Int, Float>() }
    val colors = BiliScriptTheme.colors
    val gutter = remember(data) {
        val span = data.steps.maxOf { it.path.zipWithNext { a, b -> abs(a - b) }.maxOrNull() ?: 0 }
        (16 + 5 * span).dp
    }
    Column(
        Modifier.fillMaxWidth()
            .semantics { contentDescription = step.path.joinToString(" → ") { data.nodes[it] } }
            .drawWithCache {
                val x = gutter.toPx()
                val arrow = 4.dp.toPx()
                val path = Path()
            for (index in 1 until step.path.size) {
                val from = step.path[index - 1]
                val to = step.path[index]
                val start = centers[from] ?: continue
                val end = centers[to] ?: continue
                    val lane = x - (12 + 5 * abs(from - to)).dp.toPx()
                    val tip = x - 7.dp.toPx()
                    path.moveTo(x, start)
                    path.lineTo(lane, start)
                    path.lineTo(lane, end)
                    path.lineTo(tip, end)
                    path.moveTo(tip - arrow, end - arrow)
                    path.lineTo(tip, end)
                    path.lineTo(tip - arrow, end + arrow)
                }
                val stroke = Stroke(width = 1.5.dp.toPx())
                onDrawBehind {
                    drawPath(path, colors.accent, style = stroke)
                    centers.forEach { (node, y) ->
                        val current = node == step.path.last()
                        val center = Offset(x, y)
                        if (current) drawCircle(colors.accentSoft, 11.dp.toPx(), center)
                        drawCircle(
                            if (node in step.path) colors.accent else colors.textFaint,
                            if (current) 6.dp.toPx() else 3.dp.toPx(), center
                        )
                    }
                }
            }
    ) {
        data.nodes.forEachIndexed { node, name ->
            val current = node == step.path.last()
            Text(
                name,
                modifier = Modifier.fillMaxWidth()
                    .onPlaced { centers[node] = it.positionInParent().y + it.size.height / 2f }
                    .padding(start = gutter + BiliScriptSpacing.group)
                    .padding(vertical = if (expanded) BiliScriptSpacing.item else BiliScriptSpacing.related)
                    .semantics { if (current) stateDescription = "当前节点" },
                style = if (expanded) MaterialTheme.typography.titleMedium else MaterialTheme.typography.bodyMedium,
                color = when {
                    current -> colors.tintedAccentText
                    node in step.path -> colors.textPrimary
                    else -> colors.textFaint
                }
            )
        }
    }
}
