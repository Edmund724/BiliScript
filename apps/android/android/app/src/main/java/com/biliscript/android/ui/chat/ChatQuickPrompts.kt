package com.biliscript.android.ui.chat

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imeAnimationSource
import androidx.compose.foundation.layout.imeAnimationTarget
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.NorthEast
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.drawscope.inset
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.constrainHeight
import androidx.compose.ui.unit.constrainWidth
import androidx.compose.ui.unit.dp
import androidx.compose.ui.util.lerp
import com.biliscript.android.ui.theme.biliHorizontalScroll
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.biliSurfaceBorder
import com.biliscript.android.ui.theme.rememberBiliHighContrastEnabled

internal val FEATURED_VIDEO_QUICK_PROMPTS: List<ChatQuickPromptItem> = listOf(
    ChatQuickPromptItem(
        label = "总结核心观点",
        prompt = "用 3 句话总结这个视频，并提炼最关键的观点与结论。"
    ),
    ChatQuickPromptItem(
        label = "提取关键片段",
        prompt = "请按时间顺序提取这期视频最值得回看的关键片段，并附带时间戳与 biliscript-clips 卡片。"
    ),
    ChatQuickPromptItem(
        label = "出几道测验题",
        prompt = "请围绕这期视频的核心知识点出 3 道自测题，使用 biliscript-quiz 卡片格式输出。"
    )
)

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ChatQuickPromptsBar(
    prompts: List<ChatQuickPromptItem> = FEATURED_VIDEO_QUICK_PROMPTS,
    busy: Boolean,
    onSendQuickPrompt: (String) -> Unit,
    imeVisibleOverride: Boolean? = null,
    modifier: Modifier = Modifier
) {
    if (prompts.isEmpty()) return
    val colors = BiliScriptTheme.colors
    val density = LocalDensity.current
    val source = WindowInsets.imeAnimationSource.getBottom(density)
    val target = WindowInsets.imeAnimationTarget.getBottom(density)
    val imeVisible = imeVisibleOverride ?: (target > 0)
    val tracking = imeVisibleOverride == null && (source == 0) != (target == 0)
    val progress = animateFloatAsState(
        targetValue = when {
            tracking -> (WindowInsets.ime.getBottom(density).toFloat() / maxOf(source, target)).coerceIn(0f, 1f)
            imeVisible -> 1f
            else -> 0f
        },
        animationSpec = if (tracking) snap() else tween(240),
        label = "quick_prompt_reflow"
    )

    val scroll = rememberScrollState()
    val highContrast = rememberBiliHighContrastEnabled()
    Layout(
        modifier = modifier
            .fillMaxWidth()
            .background(colors.canvas)
            .drawWithCache {
                val fadeWidth = minOf(BiliScriptSpacing.section.toPx(), size.width / 2)
                val transparent = colors.canvas.copy(alpha = 0f)
                val leftFade = Brush.horizontalGradient(listOf(colors.canvas, transparent))
                val rightFade = Brush.horizontalGradient(listOf(transparent, colors.canvas))
                val rtl = layoutDirection == LayoutDirection.Rtl
                onDrawWithContent {
                    drawContent()
                    if (highContrast || scroll.maxValue == 0) return@onDrawWithContent
                    val start = minOf(scroll.value.toFloat(), fadeWidth)
                    val end = minOf((scroll.maxValue - scroll.value).toFloat(), fadeWidth)
                    val left = if (rtl) end else start
                    val right = if (rtl) start else end
                    if (left > 0f) inset(0f, 0f, size.width - left, 0f) { drawRect(leftFade) }
                    if (right > 0f) inset(size.width - right, 0f, 0f, 0f) { drawRect(rightFade) }
                }
            }
            .biliHorizontalScroll(scroll)
            .padding(horizontal = BiliScriptSpacing.item)
            .testTag(if (imeVisible) "chat_quick_prompts_row" else "chat_quick_prompts_column"),
        content = {
            prompts.forEachIndexed { index, item ->
                ChatQuickPromptChip(item, index, busy, onSendQuickPrompt)
            }
        }
    ) { measurables, constraints ->
        val chips = measurables.map { it.measure(constraints.copy(minWidth = 0, minHeight = 0)) }
        val gap = BiliScriptSpacing.detail.roundToPx()
        val height = chips.maxOf { it.height }
        // 先横向错开再压缩行距，让每个问题在换位时保持可读。
        val horizontal = (progress.value * 2f).coerceAtMost(1f)
        val vertical = (progress.value * 2f - 1f).coerceAtLeast(0f)
        val step = lerp(height + gap, 0, vertical)
        val padding = lerp(BiliScriptSpacing.related.roundToPx(), gap, progress.value)
        val width = chips.dropLast(1).sumOf { it.width + gap }
        layout(
            constraints.constrainWidth(lerp(0, width, horizontal) + chips.last().width),
            constraints.constrainHeight(height + step * chips.lastIndex + padding * 2)
        ) {
            var x = 0
            chips.forEachIndexed { index, chip ->
                chip.placeRelative(lerp(0, x, horizontal), padding + index * step)
                x += chip.width + gap
            }
        }
    }
}

@Composable
private fun ChatQuickPromptChip(
    item: ChatQuickPromptItem,
    index: Int,
    busy: Boolean,
    onSendQuickPrompt: (String) -> Unit
) {
    val colors = BiliScriptTheme.colors
    Surface(
        onClick = { if (!busy) onSendQuickPrompt(item.prompt) },
        shape = RoundedCornerShape(BiliScriptRadius.pill),
        color = colors.card,
        border = biliSurfaceBorder(colors = colors),
        tonalElevation = 0.dp,
        shadowElevation = 0.dp,
        modifier = Modifier
            .heightIn(min = BiliScriptTouchMin)
            .semantics { if (busy) stateDescription = "处理中" }
            .testTag("chat_quick_prompt_$index")
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related),
            modifier = Modifier.padding(horizontal = BiliScriptSpacing.item)
        ) {
            Text(
                text = item.label,
                style = MaterialTheme.typography.labelMedium,
                color = colors.textPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            Icon(
                imageVector = Icons.Outlined.NorthEast,
                contentDescription = null,
                tint = colors.tintedAccentText,
                modifier = Modifier.size(14.dp)
            )
        }
    }
}
