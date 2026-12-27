package com.biliscript.mobile.reader

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.theme.BiliLazyColumn
import com.biliscript.mobile.theme.BiliScriptRadius
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliScriptTouchMin
import com.biliscript.mobile.theme.BiliSecondaryButton
import com.biliscript.mobile.theme.ReaderIcons
import com.biliscript.mobile.theme.tabularNumberStyle

@Immutable
internal data class VideoPageItem(
    val title: String,
    val input: String,
    val pageIndex: Int = 0,
    val cid: Long = 0L
)

@Composable
internal fun MultiPageChip(
    label: String,
    enabled: Boolean = true,
    onClick: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    val shape = RoundedCornerShape(BiliScriptRadius.pill)
    val accent = if (enabled) colors.accent else colors.textFaint
    Surface(
        modifier = Modifier
            .heightIn(min = BiliScriptTouchMin)
            .clip(shape)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .semantics { contentDescription = "选择分 P：$label" }
            .testTag("reader_multip_button"),
        shape = shape,
        color = colors.accentSoft,
        border = BorderStroke(1.dp, colors.accent.copy(alpha = 0.24f)),
        tonalElevation = 0.dp
    ) {
        Row(
            modifier = Modifier.padding(horizontal = BiliScriptSpacing.related),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
        ) {
            Text(
                text = label,
                style = tabularNumberStyle(MaterialTheme.typography.labelMedium),
                color = accent,
                maxLines = 1
            )
            Icon(
                imageVector = ReaderIcons.keyboardArrowDown,
                contentDescription = null,
                tint = accent,
                modifier = Modifier.size(16.dp)
            )
        }
    }
}

@Composable
internal fun MultiPagePickerDialog(
    pages: List<VideoPageItem>,
    currentPageIndex: Int,
    currentCid: Long,
    onSelectPage: (VideoPageItem) -> Unit,
    onDismiss: () -> Unit
) {
    val colors = BiliScriptTheme.colors

    AlertDialog(
        onDismissRequest = onDismiss,
        modifier = Modifier.testTag("reader_multip_picker"),
        shape = RoundedCornerShape(BiliScriptRadius.xl),
        containerColor = colors.elevated,
        titleContentColor = colors.textPrimary,
        textContentColor = colors.textSecondary,
        tonalElevation = 0.dp,
        title = {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Text(
                    text = "分 P 选集",
                    style = MaterialTheme.typography.titleLarge,
                    color = colors.textPrimary
                )
                Text(
                    text = "${pages.size} P",
                    style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                    color = colors.textFaint
                )
            }
        },
        text = {
            BiliLazyColumn(
                compact = true,
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(max = 320.dp),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
            ) {
                itemsIndexed(
                    items = pages,
                    key = { index, page -> "${page.pageIndex}_${page.cid}_$index" }
                ) { index, page ->
                    val effectiveIndex = if (page.pageIndex > 0) page.pageIndex else index + 1
                    val selected = (currentCid > 0L && page.cid == currentCid) ||
                        (effectiveIndex == currentPageIndex)
                    val shape = RoundedCornerShape(BiliScriptRadius.md)
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = BiliScriptTouchMin)
                            .clip(shape)
                            .background(if (selected) colors.accentSoft else colors.surface2)
                            .clickable { onSelectPage(page) }
                            .padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.related)
                            .testTag("reader_multip_item_$effectiveIndex"),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                    ) {
                        Text(
                            text = "P$effectiveIndex",
                            style = tabularNumberStyle(MaterialTheme.typography.labelLarge),
                            color = if (selected) colors.accent else colors.textSecondary
                        )
                        Text(
                            text = page.title.ifBlank { "第 $effectiveIndex 部分" },
                            style = MaterialTheme.typography.bodyMedium,
                            color = if (selected) colors.accent else colors.textPrimary,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f)
                        )
                    }
                }
            }
        },
        confirmButton = {
            BiliSecondaryButton(
                text = "关闭",
                onClick = onDismiss
            )
        }
    )
}
