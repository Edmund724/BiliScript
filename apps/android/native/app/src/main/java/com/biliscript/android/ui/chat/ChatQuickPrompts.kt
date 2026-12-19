package com.biliscript.android.ui.chat

import androidx.compose.foundation.LocalOverscrollFactory
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.NorthEast
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.biliHorizontalScroll

@Composable
internal fun ChatQuickPromptsColumn(prompts: List<String>, onSend: (String) -> Unit) {
    Column(Modifier.fillMaxWidth().testTag("chat_quick_prompts_column")) {
        prompts.forEachIndexed { index, prompt ->
            ChatQuickPromptChip(prompt, index, onSend, horizontal = false, modifier = Modifier.fillMaxWidth())
        }
    }
}

@Composable
internal fun ChatQuickPromptsRow(
    prompts: List<String>,
    onSend: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    BoxWithConstraints(modifier.fillMaxWidth().testTag("chat_quick_prompts_row")) {
        val gap = BiliScriptSpacing.detail
        val width = with(LocalDensity.current) {
            if (prompts.size == 1) maxWidth else ((constraints.maxWidth - gap.roundToPx()).coerceAtLeast(0) / 2).toDp()
        }
        CompositionLocalProvider(LocalOverscrollFactory provides null) {
            Row(
                modifier = Modifier.biliHorizontalScroll().height(IntrinsicSize.Min),
                horizontalArrangement = Arrangement.spacedBy(gap)
            ) {
                prompts.forEachIndexed { index, prompt ->
                    ChatQuickPromptChip(
                        prompt, index, onSend, horizontal = true,
                        modifier = Modifier.width(width).fillMaxHeight()
                    )
                }
            }
        }
    }
}

@Composable
private fun ChatQuickPromptChip(
    prompt: String,
    index: Int,
    onSend: (String) -> Unit,
    horizontal: Boolean,
    modifier: Modifier
) {
    val colors = BiliScriptTheme.colors
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail),
        modifier = modifier
            .clip(RoundedCornerShape(if (horizontal) BiliScriptRadius.xl else BiliScriptRadius.sm))
            .then(if (horizontal) Modifier.background(colors.card) else Modifier)
            .clickable(role = Role.Button, onClickLabel = "发送问题") { onSend(prompt) }
            .testTag("chat_quick_prompt_$index")
            .heightIn(min = BiliScriptTouchMin)
            .padding(
                horizontal = if (horizontal) BiliScriptSpacing.related else 0.dp,
                vertical = BiliScriptSpacing.detail
            )
    ) {
        Text(
            text = prompt,
            style = MaterialTheme.typography.labelMedium,
            color = colors.textPrimary,
            textAlign = if (horizontal) TextAlign.Center else TextAlign.Start,
            modifier = Modifier.weight(1f)
        )
        Icon(
            imageVector = Icons.Outlined.NorthEast,
            contentDescription = null,
            tint = colors.tintedAccentText,
            modifier = Modifier.size(if (horizontal) 16.dp else 18.dp)
        )
    }
}
