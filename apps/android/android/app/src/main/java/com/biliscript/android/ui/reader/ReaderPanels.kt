package com.biliscript.android.ui.reader

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.android.model.VideoClip
import com.biliscript.android.model.VideoPageItem
import com.biliscript.android.ui.theme.BiliLazyColumn
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.BiliSecondaryButton
import com.biliscript.android.ui.theme.tabularNumberStyle

internal fun formatNoSubtitleReason(reason: String?): String = when (reason?.trim()) {
    "bili-login-required" -> "需登录 B 站账号后读取该视频字幕"
    "upower-exclusive" -> "该视频为充电专属内容，无法公开读取字幕"
    null, "", "no-subtitles", "empty" -> "当前视频暂无可用字幕"
    else -> "当前视频暂不可读取字幕"
}

internal fun isBiliLoginRequiredForSubtitles(clip: VideoClip): Boolean =
    clip.noSubtitleReason?.trim() == "bili-login-required" ||
        clip.subtitleFetchState == "bili-login-required"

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
