package com.biliscript.mobile.reader

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.theme.BiliScriptRadius
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliScriptTouchMin
import com.biliscript.mobile.theme.BiliTouchIconButton
import com.biliscript.mobile.theme.ReaderIcons
import com.biliscript.mobile.theme.tabularNumberStyle

@Composable
internal fun SubtitleSelectionCapsule(
    selectedCount: Int,
    read: @Composable () -> Unit = {},
    multiSelectMode: Boolean,
    allHighlighted: Boolean,
    onToggleHighlight: (() -> Unit)? = null,
    onQuoteToChat: () -> Unit,
    onCopySubtitle: () -> Unit,
    onCopyTimestampUrl: (() -> Unit)? = null,
    onOpenQuoteCard: (() -> Unit)? = null,
    onShare: (() -> Unit)? = null,
    onClearSelection: () -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    val shape = RoundedCornerShape(BiliScriptRadius.xl)
    val elevation = if (colors.isEditorial || colors.isDark) 0.dp else 4.dp

    Surface(
        modifier = modifier
            .fillMaxWidth()
            .testTag("subtitle_selection_capsule"),
        shape = shape,
        color = colors.elevated,
        contentColor = colors.textPrimary,
        border = BorderStroke(1.dp, colors.border),
        tonalElevation = 0.dp,
        shadowElevation = elevation
    ) {
        Column(modifier = Modifier.fillMaxWidth()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = BiliScriptSpacing.item, end = BiliScriptSpacing.detail),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Text(
                    text = if (multiSelectMode) "连选 · 已选 $selectedCount 条" else "已选 $selectedCount 条",
                    style = tabularNumberStyle(MaterialTheme.typography.labelMedium),
                    color = colors.textSecondary,
                    modifier = Modifier.testTag("subtitle_selection_count")
                )
                Row(verticalAlignment = Alignment.CenterVertically) {
                    read()
                    if (onCopyTimestampUrl != null) Row(
                        modifier = Modifier
                            .heightIn(min = BiliScriptTouchMin)
                            .clip(RoundedCornerShape(BiliScriptRadius.sm))
                            .clickable(role = Role.Button, onClick = onCopyTimestampUrl)
                            .padding(horizontal = BiliScriptSpacing.related)
                            .testTag("subtitle_action_copy_url"),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                    ) {
                        Icon(
                            imageVector = ReaderIcons.link,
                            contentDescription = null,
                            tint = colors.accent,
                            modifier = Modifier.size(16.dp)
                        )
                        Text(
                            text = "复制链接",
                            style = MaterialTheme.typography.labelMedium,
                            color = colors.accent,
                            maxLines = 1
                        )
                    }
                    BiliTouchIconButton(
                        onClick = onClearSelection,
                        contentDescription = "退出选择",
                        tint = colors.textSecondary,
                        modifier = Modifier.testTag("subtitle_selection_clear")
                    ) {
                        Icon(
                            imageVector = ReaderIcons.close,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp)
                        )
                    }
                }
            }
            HorizontalDivider(color = colors.border, thickness = 1.dp)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(BiliScriptSpacing.detail),
                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail),
                verticalAlignment = Alignment.CenterVertically
            ) {
                if (onToggleHighlight != null) CapsuleActionButton(
                    icon = if (allHighlighted) ReaderIcons.bookmarkRemove else ReaderIcons.bookmarkAdd,
                    label = if (allHighlighted) "取消高亮" else "高亮",
                    highlighted = allHighlighted,
                    onClick = onToggleHighlight,
                    modifier = Modifier
                        .weight(1f)
                        .testTag("subtitle_action_highlight")
                )
                CapsuleActionButton(
                    icon = ReaderIcons.autoAwesome,
                    label = "引用问 AI",
                    highlighted = false,
                    onClick = onQuoteToChat,
                    modifier = Modifier
                        .weight(1f)
                        .testTag("subtitle_action_ask_ai")
                )
                CapsuleActionButton(
                    icon = ReaderIcons.contentCopy,
                    label = "复制",
                    highlighted = false,
                    onClick = onCopySubtitle,
                    modifier = Modifier
                        .weight(1f)
                        .testTag("subtitle_action_copy")
                )
                if (onShare != null) CapsuleActionButton(
                    icon = ReaderIcons.share,
                    label = "分享",
                    highlighted = false,
                    onClick = onShare,
                    modifier = Modifier.weight(1f).testTag("subtitle_action_share")
                )
                if (onOpenQuoteCard != null) CapsuleActionButton(
                    icon = ReaderIcons.image,
                    label = "金句卡",
                    highlighted = false,
                    onClick = onOpenQuoteCard,
                    modifier = Modifier
                        .weight(1f)
                        .testTag("subtitle_action_quote_card")
                )
            }
        }
    }
}

@Composable
private fun CapsuleActionButton(
    icon: ImageVector,
    label: String,
    highlighted: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    val shape = RoundedCornerShape(BiliScriptRadius.md)
    val contentColor = if (highlighted) colors.accent else colors.textPrimary
    val bgColor = if (highlighted) colors.accentSoft else Color.Transparent

    Column(
        modifier = modifier
            .heightIn(min = BiliScriptTouchMin)
            .clip(shape)
            .background(bgColor, shape)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = BiliScriptSpacing.detail, vertical = BiliScriptSpacing.related),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = contentColor,
            modifier = Modifier.size(18.dp)
        )
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall,
            color = contentColor,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}
