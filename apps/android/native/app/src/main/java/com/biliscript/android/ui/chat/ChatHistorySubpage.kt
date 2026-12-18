package com.biliscript.android.ui.chat

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.DeleteOutline
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.biliscript.android.model.ConversationSummaryModel
import com.biliscript.android.ui.navigation.LocalBottomOverlayPadding
import com.biliscript.android.ui.theme.BiliLazyColumn
import com.biliscript.android.ui.theme.BiliPrimaryButton
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliSurfaceCard
import com.biliscript.android.ui.theme.BiliTouchIconButton
import com.biliscript.android.ui.theme.biliSurfaceBorder
import com.biliscript.android.ui.theme.biliSurfaceShadow
import com.biliscript.android.ui.theme.cardRadius
import com.biliscript.android.ui.theme.tabularNumberStyle
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

@Composable
internal fun ChatHistorySubpage(
    conversations: List<ConversationSummaryModel>,
    activeConversationId: String,
    loading: Boolean,
    onSelectConversation: (ConversationSummaryModel) -> Unit,
    onNewConversation: () -> Unit,
    onDeleteConversation: (String) -> Unit,
    modifier: Modifier = Modifier,
    topOverlayPadding: Dp = 0.dp,
    listState: LazyListState = rememberLazyListState()
) {
    val colors = BiliScriptTheme.colors

    BiliLazyColumn(
        state = listState,
        modifier = modifier
            .fillMaxSize()
            .testTag("reader_conversation_history_panel"),
        contentPadding = PaddingValues(
            start = BiliScriptTheme.pageGutter,
            end = BiliScriptTheme.pageGutter,
            top = topOverlayPadding + BiliScriptSpacing.group,
            bottom = LocalBottomOverlayPadding.current + BiliScriptSpacing.group
        ),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
    ) {
        item(key = "history_new_action") {
            BiliPrimaryButton(
                text = "新建对话",
                onClick = onNewConversation,
                leadingIcon = {
                    Icon(
                        imageVector = Icons.Outlined.Add,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp)
                    )
                },
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("reader_history_new_button")
            )
        }

        if (loading) {
            item(key = "history_loading") {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(vertical = BiliScriptSpacing.section),
                    contentAlignment = Alignment.Center
                ) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(22.dp),
                        strokeWidth = 2.dp,
                        color = colors.accent
                    )
                }
            }
        } else if (conversations.isEmpty()) {
            item(key = "history_empty") {
                BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                    Text(
                        text = "当前视频暂无历史对话。",
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.textSecondary
                    )
                }
            }
        } else {
            items(
                items = conversations,
                key = { it.id }
            ) { item ->
                val isSelected = item.id == activeConversationId
                val updatedLabel = remember(item.updatedAtMs) { formatConversationTime(item.updatedAtMs) }
                val cardRadius = colors.cardRadius
                Surface(
                    onClick = { onSelectConversation(item) },
                    modifier = Modifier
                        .fillMaxWidth()
                        .then(
                            if (isSelected) Modifier else Modifier.biliSurfaceShadow(cornerRadius = cardRadius)
                        )
                        .testTag("reader_conversation_item_${item.id}"),
                    shape = RoundedCornerShape(cardRadius),
                    color = if (isSelected) colors.accentSoft else colors.card,
                    border = if (isSelected) {
                        if (colors.isEditorial) BorderStroke(1.dp, colors.accent.copy(alpha = 0.25f)) else null
                    } else {
                        biliSurfaceBorder(colors = colors)
                    },
                    tonalElevation = 0.dp,
                    shadowElevation = 0.dp
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(
                                start = BiliScriptSpacing.item,
                                end = BiliScriptSpacing.detail,
                                top = BiliScriptSpacing.related,
                                bottom = BiliScriptSpacing.related
                            ),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(
                            modifier = Modifier.weight(1f),
                            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                        ) {
                            Text(
                                text = item.title.ifBlank { "未命名对话" },
                                style = MaterialTheme.typography.titleSmall.copy(
                                    fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Medium
                                ),
                                color = if (isSelected) colors.accent else colors.textPrimary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                            val meta = buildList {
                                add("${item.messageCount} 条消息")
                                if (updatedLabel.isNotBlank()) add(updatedLabel)
                            }.joinToString(" · ")
                            Text(
                                text = meta,
                                style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                                color = colors.textFaint
                            )
                        }
                        BiliTouchIconButton(
                            onClick = { onDeleteConversation(item.id) },
                            contentDescription = "删除对话：${item.title.ifBlank { item.id }}",
                            tint = colors.textSecondary,
                            modifier = Modifier.testTag("reader_conversation_delete_${item.id}")
                        ) {
                            Icon(
                                imageVector = Icons.Outlined.DeleteOutline,
                                contentDescription = null,
                                modifier = Modifier.size(18.dp)
                            )
                        }
                    }
                }
            }
        }
    }
}

private fun formatConversationTime(epochMs: Long): String {
    if (epochMs <= 0L) return ""
    return runCatching {
        SimpleDateFormat("MM-dd HH:mm", Locale.getDefault()).format(Date(epochMs))
    }.getOrDefault("")
}
