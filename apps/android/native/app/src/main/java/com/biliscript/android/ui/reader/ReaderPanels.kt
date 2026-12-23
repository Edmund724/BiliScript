package com.biliscript.android.ui.reader

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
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
import com.biliscript.android.ui.settings.SettingsSection
import com.biliscript.android.ui.theme.BiliLazyColumn
import com.biliscript.android.ui.theme.BiliPrimaryButton
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.BiliSecondaryButton
import com.biliscript.android.ui.theme.tabularNumberStyle

internal fun formatNoSubtitleReason(reason: String?): String = when (reason?.trim()) {
    "bili-login-required" -> "需登录 B 站账号后读取该视频字幕"
    "upower-exclusive" -> "该视频为充电专属内容，无法公开读取字幕"
    "bili-preview-only" -> "当前视频仅可试看"
    null, "", "no-subtitles", "empty" -> "当前视频暂无可用字幕"
    else -> "当前视频暂不可读取字幕"
}

internal fun isBiliLoginRequiredForSubtitles(clip: VideoClip): Boolean =
    clip.noSubtitleReason?.trim() == "bili-login-required" ||
        clip.subtitleFetchState == "bili-login-required"

@Composable
internal fun AsrSetupPrompt(setup: AsrSetup, onOpenSettings: (SettingsSection) -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)) {
        Text(setup.message, style = MaterialTheme.typography.bodyMedium, color = BiliScriptTheme.colors.textSecondary)
        if (setup != AsrSetup.CHECKING) {
            val deepSeek = setup == AsrSetup.DEEPSEEK
            BiliPrimaryButton(
                text = if (deepSeek) "设置 AI 平台" else "设置语音转写",
                onClick = { onOpenSettings(if (deepSeek) SettingsSection.AI_PROVIDERS else SettingsSection.SUBTITLE_RECOGNITION) }
            )
        }
    }
}

internal enum class AsrSetup(val message: String) {
    CHECKING("正在检查语音转写设置…"),
    UNAVAILABLE("无法读取语音转写配置，请检查平台设置。"),
    PLATFORM("未找到公开字幕。使用语音转写需选择平台，并按要求填写 ASR Key。"),
    KEY("语音转写平台缺少 ASR Key，请在设置中填写后再转写。"),
    DEEPSEEK("DeepSeek 语音转写共用官方 AI 密钥，请先在 AI 模型平台填写并启用。")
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
