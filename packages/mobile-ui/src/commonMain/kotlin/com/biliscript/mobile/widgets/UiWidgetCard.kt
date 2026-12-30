package com.biliscript.mobile.widgets

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.theme.BiliScriptColors
import com.biliscript.mobile.theme.BiliScriptRadius
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliScriptTouchMin
import com.biliscript.mobile.theme.BiliSlider
import com.biliscript.mobile.theme.BiliSwitch
import com.biliscript.mobile.theme.ReaderIcons
import com.biliscript.mobile.theme.biliSurfaceBorder
import com.biliscript.mobile.theme.biliSurfaceShadow
import com.biliscript.mobile.theme.cardRadius
import com.biliscript.mobile.theme.performToggleFeedback
import com.biliscript.mobile.theme.tabularNumberStyle
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlin.math.round

internal const val TAG_WIDGET_UI_CARD = "widget_ui_card"
internal const val TAG_WIDGET_UI_RESET = "widget_ui_reset"

@Composable
internal fun UiWidgetCard(
    data: NativeUiData,
    diagramSeekLimit: Double?,
    onJumpToTime: (Double) -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    val haptic = LocalHapticFeedback.current
    val initialState = remember(data) { createInitialUiState(data) }
    val stateMap = remember(data) {
        mutableStateMapOf<String, UiValue>().apply { putAll(initialState) }
    }
    val env: Map<String, UiValue> = stateMap
    val modified = initialState.any { (key, initVal) -> stateMap[key] != initVal }

    val cardRadius = colors.cardRadius
    Surface(
        modifier = modifier
            .fillMaxWidth()
            .biliSurfaceShadow(cornerRadius = cardRadius)
            .testTag(TAG_WIDGET_UI_CARD),
        shape = RoundedCornerShape(cardRadius),
        color = colors.card,
        contentColor = colors.textPrimary,
        border = biliSurfaceBorder(colors = colors),
        tonalElevation = 0.dp,
        shadowElevation = 0.dp
    ) {
        Column(modifier = Modifier.fillMaxWidth()) {
            if (!data.title.isNullOrBlank() || !data.subtitle.isNullOrBlank() || initialState.isNotEmpty()) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.related),
                    horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = data.title?.takeIf { it.isNotBlank() } ?: NativeWidgetKind.UI.label,
                            style = MaterialTheme.typography.titleSmall,
                            color = colors.textPrimary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                        if (!data.subtitle.isNullOrBlank()) {
                            Text(
                                text = data.subtitle,
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.textSecondary,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                    }
                    if (modified) {
                        Box(
                            contentAlignment = Alignment.Center,
                            modifier = Modifier
                                .heightIn(min = BiliScriptTouchMin)
                                .clip(RoundedCornerShape(BiliScriptRadius.sm))
                                .clickable(
                                    role = Role.Button,
                                    onClick = {
                                        haptic.performHapticFeedback(HapticFeedbackType.Confirm)
                                        stateMap.clear()
                                        stateMap.putAll(initialState)
                                    }
                                )
                                .padding(horizontal = BiliScriptSpacing.related)
                                .testTag(TAG_WIDGET_UI_RESET)
                        ) {
                            Text(
                                text = "重置",
                                style = MaterialTheme.typography.labelMedium,
                                color = colors.textSecondary
                            )
                        }
                    }
                }
                HorizontalDivider(thickness = 1.dp, color = colors.border)
            }

            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(BiliScriptSpacing.item),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
            ) {
                data.body.forEach { node ->
                    UiNodeView(
                        node = node,
                        env = env,
                        onUpdate = { key, next -> stateMap[key] = next },
                        diagramSeekLimit = diagramSeekLimit,
                        onJumpToTime = onJumpToTime
                    )
                }
            }
        }
    }
}

private fun gapDp(gap: String?): Dp = when (gap) {
    "sm" -> BiliScriptSpacing.detail
    "lg" -> BiliScriptSpacing.group
    else -> BiliScriptSpacing.related
}

private fun toneColor(tone: String?, colors: BiliScriptColors, defaultColor: Color): Color = when (tone) {
    "accent" -> colors.accent
    "success" -> colors.success
    "warning" -> colors.warn
    "danger" -> colors.danger
    else -> defaultColor
}

private fun toneBgColor(tone: String?, colors: BiliScriptColors): Color = when (tone) {
    "accent" -> colors.accentSoft
    "success" -> colors.success.copy(alpha = 0.14f)
    "warning" -> colors.warnSoft
    "danger" -> colors.dangerSoft
    else -> colors.surface3
}

private fun resolveText(expr: String?, fallbackText: String?, env: Map<String, UiValue>): String {
    if (!expr.isNullOrBlank()) {
        return when (val res = evaluateUiExpression(expr, env)) {
            is UiEvalResult.Ok -> res.display
            UiEvalResult.Invalid -> UI_EXPR_FALLBACK
        }
    }
    return interpolateUiTemplate(fallbackText.orEmpty(), env)
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun UiNodeView(
    node: NativeUiNode,
    env: Map<String, UiValue>,
    onUpdate: (String, UiValue) -> Unit,
    diagramSeekLimit: Double?,
    onJumpToTime: (Double) -> Unit
) {
    val colors = BiliScriptTheme.colors
    val haptic = LocalHapticFeedback.current

    when (node.type) {
        "stack" -> {
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(gapDp(node.gap))
            ) {
                node.children.forEach { child ->
                    UiNodeView(child, env, onUpdate, diagramSeekLimit, onJumpToTime)
                }
            }
        }

        "row" -> {
            FlowRow(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = when (node.justify) {
                    "between" -> Arrangement.SpaceBetween
                    "end" -> Arrangement.End
                    else -> Arrangement.spacedBy(gapDp(node.gap))
                },
                verticalArrangement = Arrangement.spacedBy(gapDp(node.gap))
            ) {
                node.children.forEach { child ->
                    UiNodeView(child, env, onUpdate, diagramSeekLimit, onJumpToTime)
                }
            }
        }

        "grid" -> {
            val requestedCols = (node.columns as? JsonPrimitive)?.intOrNull?.coerceIn(2, 4) ?: 2
            val spacing = gapDp(node.gap)
            BoxWithConstraints(modifier = Modifier.fillMaxWidth()) {
                val effectiveCols = when {
                    maxWidth < 280.dp -> 1
                    maxWidth < 420.dp -> minOf(requestedCols, 2)
                    else -> requestedCols
                }
                Column(
                    modifier = Modifier.fillMaxWidth(),
                    verticalArrangement = Arrangement.spacedBy(spacing)
                ) {
                    node.children.chunked(effectiveCols).forEach { rowChildren ->
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(spacing)
                        ) {
                            rowChildren.forEach { child ->
                                Box(modifier = Modifier.weight(1f)) {
                                    UiNodeView(child, env, onUpdate, diagramSeekLimit, onJumpToTime)
                                }
                            }
                            repeat(effectiveCols - rowChildren.size) {
                                Box(modifier = Modifier.weight(1f))
                            }
                        }
                    }
                }
            }
        }

        "section" -> {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(BiliScriptRadius.sm))
                    .background(colors.surface2)
                    .border(1.dp, colors.border, RoundedCornerShape(BiliScriptRadius.sm))
                    .padding(BiliScriptSpacing.item),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
            ) {
                if (!node.title.isNullOrBlank() || !node.subtitle.isNullOrBlank()) {
                    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        if (!node.title.isNullOrBlank()) {
                            Text(
                                text = node.title,
                                style = MaterialTheme.typography.titleSmall,
                                color = colors.textPrimary
                            )
                        }
                        if (!node.subtitle.isNullOrBlank()) {
                            Text(
                                text = node.subtitle,
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.textSecondary
                            )
                        }
                    }
                }
                node.children.forEach { child ->
                    UiNodeView(child, env, onUpdate, diagramSeekLimit, onJumpToTime)
                }
            }
        }

        "text" -> {
            val content = resolveText(node.expr, node.content, env)
            val baseColor = if (node.emphasis == "muted") colors.textSecondary else colors.textPrimary
            val style = when (node.emphasis) {
                "muted" -> MaterialTheme.typography.bodySmall
                "strong" -> MaterialTheme.typography.titleSmall
                else -> MaterialTheme.typography.bodyMedium
            }
            Text(
                text = content,
                style = style,
                color = toneColor(node.tone, colors, baseColor)
            )
        }

        "metric" -> {
            val displayValue = when {
                !node.expr.isNullOrBlank() -> when (val res = evaluateUiExpression(node.expr, env)) {
                    is UiEvalResult.Ok -> when (val v = res.value) {
                        is UiValue.Num -> formatUiNumber(v.value, node.format, node.decimals, node.unit)
                        else -> if (!node.unit.isNullOrBlank()) "${res.display} ${node.unit}" else res.display
                    }
                    UiEvalResult.Invalid -> UI_EXPR_FALLBACK
                }
                node.value is JsonPrimitive && node.value.doubleOrNull != null && !node.value.isString ->
                    formatUiNumber(node.value.doubleOrNull!!, node.format, node.decimals, node.unit)
                else -> {
                    val raw = interpolateUiTemplate((node.value as? JsonPrimitive)?.content.orEmpty(), env)
                    if (!node.unit.isNullOrBlank() && raw.isNotEmpty()) "$raw ${node.unit}" else raw
                }
            }
            val deltaText = if (!node.deltaExpr.isNullOrBlank() || !node.delta.isNullOrBlank()) {
                resolveText(node.deltaExpr, node.delta, env)
            } else {
                null
            }
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(BiliScriptRadius.sm))
                    .background(colors.surface2)
                    .border(1.dp, colors.border, RoundedCornerShape(BiliScriptRadius.sm))
                    .padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.related),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
            ) {
                Text(
                    text = node.label.orEmpty(),
                    style = MaterialTheme.typography.labelMedium,
                    color = colors.textSecondary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                Text(
                    text = displayValue,
                    style = tabularNumberStyle(MaterialTheme.typography.titleMedium),
                    color = toneColor(node.tone, colors, colors.textPrimary)
                )
                if (!deltaText.isNullOrBlank()) {
                    Text(
                        text = deltaText,
                        style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                        color = colors.textSecondary
                    )
                }
            }
        }

        "table" -> {
            val cols = (node.columns as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.content }.orEmpty()
            if (cols.isNotEmpty() && node.rows.isNotEmpty()) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(BiliScriptRadius.sm))
                        .border(1.dp, colors.border, RoundedCornerShape(BiliScriptRadius.sm))
                        .horizontalScroll(rememberScrollState())
                ) {
                    Row(
                        modifier = Modifier
                            .background(colors.surface2)
                            .padding(horizontal = BiliScriptSpacing.related, vertical = BiliScriptSpacing.detail),
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
                    ) {
                        cols.forEach { col ->
                            Text(
                                text = col,
                                style = MaterialTheme.typography.labelMedium,
                                color = colors.textSecondary,
                                modifier = Modifier.widthIn(min = 72.dp)
                            )
                        }
                    }
                    node.rows.forEach { row ->
                        HorizontalDivider(thickness = 1.dp, color = colors.border)
                        Row(
                            modifier = Modifier.padding(
                                horizontal = BiliScriptSpacing.related,
                                vertical = BiliScriptSpacing.detail
                            ),
                            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
                        ) {
                            row.forEach { cell ->
                                val cellText = resolveText(cell.expr, cell.text, env)
                                Text(
                                    text = cellText,
                                    style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                                    color = toneColor(cell.tone, colors, colors.textPrimary),
                                    modifier = Modifier.widthIn(min = 72.dp)
                                )
                            }
                        }
                    }
                }
            }
        }

        "badge" -> {
            val label = resolveText(node.expr, node.label, env)
            Box(
                modifier = Modifier
                    .clip(RoundedCornerShape(BiliScriptRadius.pill))
                    .background(toneBgColor(node.tone, colors))
                    .padding(horizontal = BiliScriptSpacing.related, vertical = 2.dp)
            ) {
                Text(
                    text = label,
                    style = MaterialTheme.typography.labelSmall,
                    color = toneColor(node.tone, colors, colors.textSecondary)
                )
            }
        }

        "progress" -> {
            val currentVal: Double? = if (!node.expr.isNullOrBlank()) {
                when (val res = evaluateUiExpression(node.expr, env)) {
                    is UiEvalResult.Ok -> when (val v = res.value) {
                        is UiValue.Num -> v.value
                        is UiValue.Checklist -> v.value.size.toDouble()
                        is UiValue.Bool -> if (v.value) 1.0 else 0.0
                        is UiValue.Str -> null
                    }
                    UiEvalResult.Invalid -> null
                }
            } else {
                (node.value as? JsonPrimitive)?.doubleOrNull
            }
            val maxVal: Double? = if (!node.maxExpr.isNullOrBlank()) {
                when (val res = evaluateUiExpression(node.maxExpr, env)) {
                    is UiEvalResult.Ok -> (res.value as? UiValue.Num)?.value?.takeIf { it > 0.0 }
                    UiEvalResult.Invalid -> null
                }
            } else {
                node.max ?: 100.0
            }
            val valid = currentVal != null && maxVal != null && maxVal > 0.0
            val ratio = if (valid) (currentVal / maxVal).coerceIn(0.0, 1.0).toFloat() else 0f
            val readout = if (!valid) {
                UI_EXPR_FALLBACK
            } else if (node.showPercent == false || !node.unit.isNullOrBlank()) {
                "${formatUiNumber(currentVal, unit = node.unit)} / ${formatUiNumber(maxVal, unit = node.unit)}"
            } else {
                "${round(ratio * 100.0).toInt()}%"
            }
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = node.label.orEmpty(),
                        style = MaterialTheme.typography.labelMedium,
                        color = colors.textPrimary
                    )
                    Text(
                        text = readout,
                        style = tabularNumberStyle(MaterialTheme.typography.labelMedium),
                        color = colors.textSecondary
                    )
                }
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(8.dp)
                        .clip(RoundedCornerShape(BiliScriptRadius.pill))
                        .background(colors.surface3)
                ) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth(ratio)
                            .height(8.dp)
                            .clip(RoundedCornerShape(BiliScriptRadius.pill))
                            .background(toneColor(node.tone, colors, colors.accent))
                    )
                }
            }
        }

        "timestamp" -> {
            val sec = node.seconds ?: return
            val clock = formatPlayerClock(sec)
            val label = if (!node.label.isNullOrBlank()) "$clock · ${node.label}" else clock
            val outOfRange = diagramSeekLimit != null && diagramSeekLimit > 0.0 && sec > diagramSeekLimit
            if (outOfRange) {
                Box(
                    modifier = Modifier
                        .alpha(0.45f)
                        .clip(RoundedCornerShape(BiliScriptRadius.xs))
                        .background(colors.surface3)
                        .padding(horizontal = BiliScriptSpacing.related, vertical = BiliScriptSpacing.detail)
                        .semantics { contentDescription = "$label（超出当前视频时长）" }
                ) {
                    Text(
                        text = label,
                        style = tabularNumberStyle(MaterialTheme.typography.labelSmall),
                        color = colors.textSecondary,
                        maxLines = 1
                    )
                }
            } else {
                WidgetTimestampPill(
                    seconds = sec,
                    onJumpToTime = onJumpToTime,
                    label = label
                )
            }
        }

        "slider" -> {
            val bind = node.bind ?: return
            val minVal = node.min ?: 0.0
            val maxVal = node.max ?: 100.0
            if (maxVal <= minVal) return
            val step = (node.step ?: 1.0).takeIf { it > 0.0 } ?: 1.0
            val current = (env[bind] as? UiValue.Num)?.value?.coerceIn(minVal, maxVal) ?: minVal
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(2.dp)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = node.label.orEmpty(),
                        style = MaterialTheme.typography.labelMedium,
                        color = colors.textPrimary
                    )
                    Text(
                        text = formatUiNumber(current, unit = node.unit),
                        style = tabularNumberStyle(MaterialTheme.typography.labelMedium),
                        color = colors.textSecondary
                    )
                }
                BiliSlider(
                    value = current.toFloat(),
                    onValueChange = { raw ->
                        val snapped = (round((raw.toDouble() - minVal) / step) * step + minVal)
                            .coerceIn(minVal, maxVal)
                        onUpdate(bind, UiValue.Num(snapped))
                    },
                    valueRange = minVal.toFloat()..maxVal.toFloat(),
                    modifier = Modifier.semantics { contentDescription = node.label ?: bind }
                )
            }
        }

        "toggle" -> {
            val bind = node.bind ?: return
            val checked = (env[bind] as? UiValue.Bool)?.value == true
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column(modifier = Modifier.weight(1f).padding(end = BiliScriptSpacing.related)) {
                    Text(
                        text = node.label.orEmpty(),
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.textPrimary
                    )
                    if (!node.description.isNullOrBlank()) {
                        Text(
                            text = node.description,
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.textSecondary
                        )
                    }
                }
                BiliSwitch(
                    checked = checked,
                    onCheckedChange = { onUpdate(bind, UiValue.Bool(it)) }
                )
            }
        }

        "select" -> {
            val bind = node.bind ?: return
            val selectedVal = (env[bind] as? UiValue.Str)?.value ?: node.options.firstOrNull()?.value.orEmpty()
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
            ) {
                if (!node.label.isNullOrBlank()) {
                    Text(
                        text = node.label,
                        style = MaterialTheme.typography.labelMedium,
                        color = colors.textPrimary
                    )
                }
                FlowRow(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail),
                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                ) {
                    node.options.forEach { option ->
                        val isSelected = option.value == selectedVal
                        val shape = RoundedCornerShape(BiliScriptRadius.sm)
                        Box(
                            contentAlignment = Alignment.Center,
                            modifier = Modifier
                                .heightIn(min = BiliScriptTouchMin)
                                .clip(shape)
                                .background(if (isSelected) colors.accentSoft else colors.surface2)
                                .border(
                                    1.dp,
                                    if (isSelected) colors.accent else colors.border,
                                    shape
                                )
                                .clickable(
                                    role = Role.RadioButton,
                                    onClick = {
                                        haptic.performHapticFeedback(HapticFeedbackType.SegmentTick)
                                        onUpdate(bind, UiValue.Str(option.value))
                                    }
                                )
                                .semantics { selected = isSelected }
                                .padding(horizontal = BiliScriptSpacing.item)
                        ) {
                            Text(
                                text = option.label,
                                style = MaterialTheme.typography.labelMedium,
                                color = if (isSelected) colors.accent else colors.textPrimary
                            )
                        }
                    }
                }
            }
        }

        "checklist" -> {
            val bind = node.bind ?: return
            val checkedSet = (env[bind] as? UiValue.Checklist)?.value?.toSet().orEmpty()
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = node.label.orEmpty(),
                        style = MaterialTheme.typography.labelMedium,
                        color = colors.textPrimary
                    )
                    Text(
                        text = "${checkedSet.size} / ${node.items.size}",
                        style = tabularNumberStyle(MaterialTheme.typography.labelSmall),
                        color = colors.textSecondary
                    )
                }
                node.items.forEach { item ->
                    val isChecked = item.id in checkedSet
                    val shape = RoundedCornerShape(BiliScriptRadius.sm)
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = BiliScriptTouchMin)
                            .clip(shape)
                            .background(if (isChecked) colors.accentSoft else colors.surface2)
                            .border(
                                1.dp,
                                if (isChecked) colors.accent else colors.border,
                                shape
                            )
                            .clickable(
                                role = Role.Checkbox,
                                onClick = {
                                    haptic.performToggleFeedback(!isChecked)
                                    val next = if (isChecked) {
                                        node.items.map { it.id }.filter { it in checkedSet && it != item.id }
                                    } else {
                                        node.items.map { it.id }.filter { it in checkedSet || it == item.id }
                                    }
                                    onUpdate(bind, UiValue.Checklist(next))
                                }
                            )
                            .padding(horizontal = BiliScriptSpacing.related, vertical = BiliScriptSpacing.detail),
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Box(
                            contentAlignment = Alignment.Center,
                            modifier = Modifier
                                .size(20.dp)
                                .clip(RoundedCornerShape(4.dp))
                                .background(if (isChecked) colors.accent else Color.Transparent)
                                .border(
                                    1.5.dp,
                                    if (isChecked) colors.accent else colors.textFaint,
                                    RoundedCornerShape(4.dp)
                                )
                        ) {
                            if (isChecked) {
                                Icon(
                                    imageVector = ReaderIcons.check,
                                    contentDescription = null,
                                    tint = colors.onAccent,
                                    modifier = Modifier.size(14.dp)
                                )
                            }
                        }
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = item.label,
                                style = MaterialTheme.typography.bodyMedium.copy(
                                    textDecoration = if (isChecked) TextDecoration.LineThrough else TextDecoration.None
                                ),
                                color = if (isChecked) colors.textSecondary else colors.textPrimary
                            )
                            if (!item.detail.isNullOrBlank()) {
                                Text(
                                    text = item.detail,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.textSecondary
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}
