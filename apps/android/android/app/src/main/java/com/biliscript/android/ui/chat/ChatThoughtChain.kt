package com.biliscript.android.ui.chat

import android.os.SystemClock
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material.icons.outlined.Schedule
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.dp
import com.biliscript.android.model.ChatToolStep
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.rememberBiliReducedMotionEnabled
import com.biliscript.android.ui.theme.tabularNumberStyle
import kotlinx.coroutines.delay

private fun toolGroups(steps: List<ChatToolStep>): List<List<ChatToolStep>> =
    buildList<MutableList<ChatToolStep>> {
        for (step in steps) {
            if (step.name == "web_search" && lastOrNull()?.first()?.name == step.name) {
                last().add(step)
            } else {
                add(mutableListOf(step))
            }
        }
    }

@Composable
private fun processSeconds(startedAtMs: Long?, elapsedMs: Long?): String? {
    if (elapsedMs != null) {
        val tenths = (elapsedMs + 50) / 100
        return if (tenths % 10 == 0L) "${tenths / 10}" else "${tenths / 10}.${tenths % 10}"
    }
    if (startedAtMs == null) return null
    var seconds by remember(startedAtMs) { mutableLongStateOf((SystemClock.elapsedRealtime() - startedAtMs) / 1000) }
    LaunchedEffect(startedAtMs) {
        while (true) {
            delay(1000L)
            seconds = (SystemClock.elapsedRealtime() - startedAtMs) / 1000
        }
    }
    return seconds.toString()
}

private val rollEasing = CubicBezierEasing(0.2f, 0f, 0f, 1f)
private const val ROLL_MS = 320

@Composable
internal fun ChatProcessDuration(seconds: String, running: Boolean) {
    val style = tabularNumberStyle(MaterialTheme.typography.bodySmall)
    val color = BiliScriptTheme.colors.textSecondary
    val prefix = if (running) "已用" else "用时"
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    val digitWidth = remember(style, measurer, density) {
        with(density) { measurer.measure("0", style).size.width.toDp() }
    }
    val animate = remember { running } && !rememberBiliReducedMotionEnabled()
    Row(
        modifier = Modifier
            .testTag("chat_process_duration")
            .clearAndSetSemantics { text = AnnotatedString("$prefix $seconds 秒") },
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(prefix, style = style, color = color)
        Box(Modifier.width(digitWidth * 5.5f), contentAlignment = Alignment.Center) {
            if (!animate) {
                Text(seconds, style = style, color = color, softWrap = false)
            } else {
                // 按数位对齐，进位时只让发生变化的数字滚动。
                val fraction = if ('.' in seconds) seconds.takeLast(2) else "  "
                val digits = seconds.substringBefore('.').padStart(4) + fraction
                Row(Modifier.clipToBounds(), verticalAlignment = Alignment.CenterVertically) {
                    digits.forEach { digit ->
                        AnimatedContent(
                            targetState = digit,
                            transitionSpec = {
                                val enter = slideInVertically(tween(ROLL_MS, easing = rollEasing)) { it } +
                                    fadeIn(tween(ROLL_MS, easing = rollEasing))
                                val exit = slideOutVertically(tween(ROLL_MS, easing = rollEasing)) { -it } +
                                    fadeOut(tween(ROLL_MS, easing = rollEasing))
                                (enter togetherWith exit).using(SizeTransform { _, _ -> tween(ROLL_MS, easing = rollEasing) })
                            },
                            label = "chat_duration_digit"
                        ) { glyph ->
                            if (glyph != ' ') {
                                Box(
                                    Modifier.width(if (glyph == '.') digitWidth / 2 else digitWidth),
                                    contentAlignment = Alignment.Center
                                ) {
                                    Text(glyph.toString(), style = style, color = color, softWrap = false)
                                }
                            }
                        }
                    }
                }
            }
        }
        Text("秒", style = style, color = color)
    }
}

@Composable
internal fun ChatProcess(
    thinking: String,
    toolSteps: List<ChatToolStep>,
    isStreaming: Boolean,
    hasBody: Boolean,
    notice: String?,
    startedAtMs: Long?,
    elapsedMs: Long?,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    if (notice != null) {
        Text(
            text = notice,
            style = MaterialTheme.typography.bodySmall,
            color = colors.textSecondary,
            modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite }
        )
    }
    val hasThought = thinking.isNotBlank()
    if (!hasThought && toolSteps.isEmpty()) {
        if (isStreaming && !hasBody && notice == null) {
            Text("等待回复", style = MaterialTheme.typography.bodySmall, color = colors.textSecondary)
        }
        return
    }

    val seconds = processSeconds(startedAtMs, elapsedMs)
    var expanded by rememberSaveable { mutableStateOf(false) }
    Column(modifier.fillMaxWidth().testTag("chat_thought_chain")) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = BiliScriptTouchMin)
                .clip(RoundedCornerShape(BiliScriptRadius.sm))
                .clickable(
                    role = Role.Button,
                    onClickLabel = if (expanded) "收起过程" else "展开过程"
                ) { expanded = !expanded }
                .semantics { stateDescription = if (expanded) "已展开" else "已收起" }
                .testTag("chat_thought_chain_toggle"),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
        ) {
            if (seconds != null) {
                ChatProcessDuration(seconds, running = elapsedMs == null)
            } else {
                Icon(
                    imageVector = Icons.Outlined.Schedule,
                    contentDescription = "处理过程",
                    tint = colors.textSecondary,
                    modifier = Modifier.size(16.dp)
                )
            }
            Icon(
                imageVector = if (expanded) Icons.Outlined.ExpandMore else Icons.AutoMirrored.Outlined.KeyboardArrowRight,
                contentDescription = null,
                tint = colors.textSecondary,
                modifier = Modifier.size(16.dp)
            )
        }
        AnimatedVisibility(visible = expanded) {
            Column(
                modifier = Modifier.fillMaxWidth().padding(bottom = BiliScriptSpacing.related),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
            ) {
                val groups = remember(toolSteps) { toolGroups(toolSteps) }
                groups.forEach { group ->
                    if (group.size > 1) {
                        Text(
                            text = "联网搜索 ${group.size} 次",
                            style = tabularNumberStyle(MaterialTheme.typography.labelMedium),
                            color = colors.textSecondary
                        )
                    }
                    group.forEach { step -> ToolDetail(step, group.size > 1, isStreaming) }
                }
                if (hasThought) {
                    Text(
                        text = thinking.trim(),
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.textSecondary,
                        modifier = Modifier.testTag("chat_thought_chain_body")
                    )
                }
            }
        }
    }
}

@Composable
private fun ToolDetail(step: ChatToolStep, grouped: Boolean, isStreaming: Boolean) {
    val colors = BiliScriptTheme.colors
    val (status, tint) = when (step.status) {
        "done" -> "完成" to colors.textSecondary
        "cancelled" -> "已取消" to colors.textSecondary
        "failed" -> "失败" to colors.danger
        "searching" -> if (isStreaming) "进行中" to colors.accent else "未完成" to colors.textSecondary
        else -> "状态未知" to colors.textSecondary
    }
    val query = step.query?.takeIf { it.isNotBlank() }
    val detail = when {
        query == null -> step.displayName
        grouped -> query
        else -> "${step.displayName} · $query"
    }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(start = if (grouped) BiliScriptSpacing.item else 0.dp)
            .testTag("chat_tool_step_${step.id}"),
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related),
        verticalAlignment = Alignment.Top
    ) {
        Text(
            text = detail,
            style = MaterialTheme.typography.bodyMedium,
            color = colors.textSecondary,
            modifier = Modifier.weight(1f)
        )
        Text(text = status, style = MaterialTheme.typography.labelMedium, color = tint)
    }
}
