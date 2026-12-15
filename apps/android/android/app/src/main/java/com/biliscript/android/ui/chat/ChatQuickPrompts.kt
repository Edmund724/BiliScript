package com.biliscript.android.ui.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.NorthEast
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.biliSurfaceBorder
import com.biliscript.android.ui.theme.biliSurfaceShadow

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
    val imeVisible = imeVisibleOverride ?: (WindowInsets.ime.getBottom(density) > 0)

    if (imeVisible) {
        Row(
            modifier = modifier
                .fillMaxWidth()
                .background(colors.canvas)
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = BiliScriptSpacing.md, vertical = BiliScriptSpacing.xs)
                .testTag("chat_quick_prompts_row"),
            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.xs),
            verticalAlignment = Alignment.CenterVertically
        ) {
            prompts.forEachIndexed { index, item ->
                ChatQuickPromptChip(
                    item = item,
                    index = index,
                    busy = busy,
                    onSendQuickPrompt = onSendQuickPrompt
                )
            }
        }
    } else {
        Column(
            modifier = modifier
                .fillMaxWidth()
                .background(colors.canvas)
                .padding(horizontal = BiliScriptSpacing.md, vertical = BiliScriptSpacing.sm)
                .testTag("chat_quick_prompts_column"),
            horizontalAlignment = Alignment.Start,
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.xs)
        ) {
            prompts.forEachIndexed { index, item ->
                ChatQuickPromptChip(
                    item = item,
                    index = index,
                    busy = busy,
                    onSendQuickPrompt = onSendQuickPrompt
                )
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
            .biliSurfaceShadow(cornerRadius = 22.dp, subtle = true)
            .heightIn(min = BiliScriptTouchMin)
            .semantics { if (busy) stateDescription = "处理中" }
            .testTag("chat_quick_prompt_$index")
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            modifier = Modifier.padding(horizontal = BiliScriptSpacing.md)
        ) {
            Text(
                text = item.label,
                style = MaterialTheme.typography.labelMedium,
                color = colors.textPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            Icon(
                imageVector = Icons.Rounded.NorthEast,
                contentDescription = null,
                tint = colors.accent,
                modifier = Modifier.size(14.dp)
            )
        }
    }
}
