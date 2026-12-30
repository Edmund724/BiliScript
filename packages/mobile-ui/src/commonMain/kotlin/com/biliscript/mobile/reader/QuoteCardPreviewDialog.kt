package com.biliscript.mobile.reader

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import com.biliscript.mobile.theme.BiliPrimaryButton
import com.biliscript.mobile.theme.BiliScriptRadius
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliSecondaryButton
import com.biliscript.mobile.theme.MediumButtonHeight
import com.biliscript.mobile.theme.ReaderIcons
import com.biliscript.mobile.theme.biliVerticalScroll

@Composable
internal fun QuoteCardPreviewDialog(
    preview: ImageBitmap?,
    busy: Boolean,
    error: String?,
    onShare: () -> Unit,
    onSaveAs: (() -> Unit)?,
    onSaveGallery: (() -> Unit)?,
    onDismiss: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    val window = LocalWindowInfo.current.containerSize
    val horizontal = with(LocalDensity.current) {
        window.width.toDp() >= WIDE_SCREEN_MIN_WIDTH_DP.dp && window.height.toDp() < ULTRA_SHORT_MAX_HEIGHT_DP.dp
    }
    val actionHeight = MediumButtonHeight * 2 + BiliScriptSpacing.detail
    AlertDialog(
        onDismissRequest = { if (!busy) onDismiss() },
        properties = DialogProperties(usePlatformDefaultWidth = !horizontal),
        modifier = Modifier.testTag("quote_card_preview_dialog"),
        shape = RoundedCornerShape(BiliScriptRadius.xl),
        containerColor = colors.elevated,
        titleContentColor = colors.textPrimary,
        textContentColor = colors.textSecondary,
        tonalElevation = 0.dp,
        title = {
            Text(
                text = "字幕金句卡",
                style = MaterialTheme.typography.titleLarge,
                color = colors.textPrimary
            )
        },
        text = {
            val card: @Composable (Modifier) -> Unit = { modifier ->
                if (preview == null && error == null) {
                    Box(
                        modifier = modifier
                            .fillMaxWidth()
                            .height(180.dp)
                            .clip(RoundedCornerShape(BiliScriptRadius.md))
                            .background(colors.surface2),
                        contentAlignment = Alignment.Center
                    ) {
                        CircularProgressIndicator(
                            modifier = Modifier.size(22.dp),
                            strokeWidth = 2.dp,
                            color = colors.accent
                        )
                    }
                } else if (preview != null) {
                    val ratio = (preview.width.toFloat() / preview.height.coerceAtLeast(1).toFloat()).coerceIn(0.45f, 2.2f)
                    Image(
                        bitmap = preview,
                        contentDescription = "金句卡预览图",
                        contentScale = ContentScale.Fit,
                        modifier = modifier
                            .heightIn(max = 320.dp)
                            .aspectRatio(ratio)
                            .clip(RoundedCornerShape(BiliScriptRadius.md))
                            .border(1.dp, colors.border, RoundedCornerShape(BiliScriptRadius.md))
                            .testTag("quote_card_preview_image")
                    )
                }
            }
            val controls: @Composable (Modifier) -> Unit = { modifier ->
                // 鸿蒙横屏弹窗可能按无限高度测量正文，滚动视口最多容纳两行操作。
                Column(
                    modifier = modifier.heightIn(max = actionHeight).biliVerticalScroll(),
                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                ) {
                    if (!error.isNullOrBlank()) {
                        Text(
                            text = error,
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.danger
                        )
                    }

                    BiliPrimaryButton(
                        text = "系统分享",
                        enabled = preview != null,
                        busy = busy,
                        leadingIcon = {
                            Icon(
                                imageVector = ReaderIcons.share,
                                contentDescription = null,
                                modifier = Modifier.size(18.dp)
                            )
                        },
                        onClick = onShare,
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("quote_card_share_button")
                    )

                    if (onSaveGallery != null || onSaveAs != null) Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                    ) {
                        if (onSaveGallery != null) BiliSecondaryButton(
                            text = "存入相册",
                            enabled = preview != null && !busy,
                            onClick = onSaveGallery,
                            modifier = Modifier
                                .weight(1f)
                                .testTag("quote_card_save_gallery_button")
                        )

                        if (onSaveAs != null) BiliSecondaryButton(
                            text = "另存为",
                            enabled = preview != null && !busy,
                            onClick = onSaveAs,
                            modifier = Modifier
                                .weight(1f)
                                .testTag("quote_card_save_as_button")
                        )
                    }
                }
            }
            if (horizontal) {
                Row(
                    Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.group),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    card(Modifier.weight(1f, fill = false).heightIn(max = actionHeight))
                    controls(Modifier.weight(1f))
                }
            } else {
                Column(
                    Modifier.fillMaxWidth(),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
                ) {
                    card(Modifier.weight(1f, fill = false))
                    controls(Modifier.fillMaxWidth())
                }
            }
        },
        confirmButton = {
            BiliSecondaryButton(
                text = "关闭",
                enabled = !busy,
                onClick = onDismiss
            )
        }
    )
}
