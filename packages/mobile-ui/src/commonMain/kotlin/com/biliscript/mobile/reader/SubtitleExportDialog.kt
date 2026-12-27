package com.biliscript.mobile.reader

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.theme.BiliPrimaryButton
import com.biliscript.mobile.theme.BiliScriptRadius
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliSecondaryButton
import com.biliscript.mobile.theme.BiliSegmentOption
import com.biliscript.mobile.theme.BiliSegmentedControl
import com.biliscript.mobile.theme.ReaderIcons
import com.biliscript.mobile.theme.tabularMonospaceStyle

@Composable
internal fun <T> SubtitleExportDialog(
    formats: List<BiliSegmentOption<T>>,
    selected: T,
    onSelect: (T) -> Unit,
    onShare: () -> Unit,
    onDismiss: () -> Unit,
    fileName: String? = null,
    busy: Boolean = false,
    ready: Boolean = true,
    error: String? = null,
    onDownload: (() -> Unit)? = null,
    onSaveAs: (() -> Unit)? = null
) {
    val colors = BiliScriptTheme.colors
    AlertDialog(
        onDismissRequest = onDismiss,
        modifier = Modifier.testTag("subtitle_export_dialog"),
        shape = RoundedCornerShape(BiliScriptRadius.xl),
        containerColor = colors.elevated,
        titleContentColor = colors.textPrimary,
        textContentColor = colors.textSecondary,
        tonalElevation = 0.dp,
        title = {
            Text(
                text = "导出字幕",
                style = MaterialTheme.typography.titleLarge,
                color = colors.textPrimary
            )
        },
        text = {
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
            ) {
                BiliSegmentedControl(
                    options = formats,
                    selected = selected,
                    onSelect = onSelect,
                    enabled = !busy,
                    backdropColor = colors.elevated,
                    modifier = Modifier.testTag("subtitle_export_format_segment")
                )

                if (fileName != null) {
                    Text(
                        text = fileName,
                        style = tabularMonospaceStyle(MaterialTheme.typography.bodySmall),
                        color = colors.textSecondary,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.testTag("subtitle_export_filename")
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
                    modifier = Modifier.fillMaxWidth(),
                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                ) {
                    BiliPrimaryButton(
                        text = "系统分享",
                        enabled = ready,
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
                            .testTag("subtitle_export_share_button")
                    )

                    if (onDownload != null || onSaveAs != null) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                        ) {
                            if (onDownload != null) {
                                BiliSecondaryButton(
                                    text = "存入下载",
                                    enabled = ready && !busy,
                                    onClick = onDownload,
                                    modifier = Modifier
                                        .weight(1f)
                                        .testTag("subtitle_export_downloads_button")
                                )
                            }
                            if (onSaveAs != null) {
                                BiliSecondaryButton(
                                    text = "另存为",
                                    enabled = ready && !busy,
                                    onClick = onSaveAs,
                                    modifier = Modifier
                                        .weight(1f)
                                        .testTag("subtitle_export_save_as_button")
                                )
                            }
                        }
                    }
                }
            }
        },
        confirmButton = {
            BiliSecondaryButton(
                text = "取消",
                onClick = onDismiss
            )
        }
    )
}
