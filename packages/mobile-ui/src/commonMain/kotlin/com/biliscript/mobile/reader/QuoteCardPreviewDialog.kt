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
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.theme.BiliPrimaryButton
import com.biliscript.mobile.theme.BiliScriptRadius
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliSecondaryButton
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
    AlertDialog(
        onDismissRequest = { if (!busy) onDismiss() },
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
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
            ) {
                if (preview == null && error == null) {
                    Box(
                        modifier = Modifier
                            .weight(1f, fill = false)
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
                        modifier = Modifier
                            .weight(1f, fill = false)
                            .align(Alignment.CenterHorizontally)
                            .heightIn(max = 320.dp)
                            .aspectRatio(ratio)
                            .clip(RoundedCornerShape(BiliScriptRadius.md))
                            .border(1.dp, colors.border, RoundedCornerShape(BiliScriptRadius.md))
                            .testTag("quote_card_preview_image")
                    )
                }

                if (!error.isNullOrBlank()) {
                    Text(
                        text = error,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.danger
                    )
                }

                Column(
                    modifier = Modifier.fillMaxWidth().biliVerticalScroll(),
                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                ) {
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
