package com.biliscript.android.ui.chat

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imeAnimationSource
import androidx.compose.foundation.layout.imeAnimationTarget
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.constrainHeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.util.lerp
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ChatQuickPromptsBar(
    prompts: List<String>,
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

    Layout(
        modifier = modifier
            .fillMaxWidth()
            .background(colors.canvas)
            .testTag(if (imeVisible) "chat_quick_prompts_row" else "chat_quick_prompts_column"),
        content = {
            prompts.forEachIndexed { index, item ->
                ChatQuickPromptChip(item, index, imeVisible, busy, onSendQuickPrompt)
            }
        }
    ) { measurables, constraints ->
        val gap = BiliScriptSpacing.detail.roundToPx()
        val horizontal = (progress.value * 2f).coerceAtMost(1f)
        val vertical = (progress.value * 2f - 1f).coerceAtLeast(0f)
        val rowWidth = (constraints.maxWidth - gap * measurables.lastIndex).coerceAtLeast(0)
        val cellWidth = rowWidth / measurables.size
        val width = lerp(constraints.maxWidth, cellWidth, horizontal)
        val chips = measurables.map {
            it.measure(constraints.copy(minWidth = width, maxWidth = width, minHeight = 0))
        }
        val height = chips.maxOf { it.height }
        val step = lerp(height, 0, vertical)
        val padding = lerp(0, gap, progress.value)
        layout(
            constraints.maxWidth,
            constraints.constrainHeight(height + step * chips.lastIndex + padding * 2)
        ) {
            chips.forEachIndexed { index, chip ->
                val x = lerp(0, index * (cellWidth + gap), horizontal)
                chip.placeRelative(x, padding + index * step)
            }
        }
    }
}

@Composable
private fun ChatQuickPromptChip(
    item: String,
    index: Int,
    horizontal: Boolean,
    busy: Boolean,
    onSendQuickPrompt: (String) -> Unit
) {
    val colors = BiliScriptTheme.colors
    Text(
        text = item,
        style = MaterialTheme.typography.labelMedium,
        color = colors.textPrimary,
        textAlign = if (horizontal) TextAlign.Center else TextAlign.Start,
        maxLines = 2,
        overflow = TextOverflow.Ellipsis,
        modifier = Modifier
            .clip(RoundedCornerShape(if (horizontal) BiliScriptRadius.pill else BiliScriptRadius.sm))
            .then(if (horizontal) Modifier.background(colors.card) else Modifier)
            .clickable(enabled = !busy, role = Role.Button) { onSendQuickPrompt(item) }
            .semantics { if (busy) stateDescription = "处理中" }
            .testTag("chat_quick_prompt_$index")
            .heightIn(min = BiliScriptTouchMin)
            .padding(horizontal = if (horizontal) BiliScriptSpacing.related else 0.dp)
            .wrapContentHeight()
    )
}
