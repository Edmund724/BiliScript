package com.biliscript.android.ui.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.biliscript.android.OcrModelPhase
import com.biliscript.android.OcrModelSnapshot
import com.biliscript.android.OcrModelSource
import com.biliscript.android.formatOcrModelSize
import com.biliscript.android.formatOcrModelSpeed
import com.biliscript.android.ui.theme.BiliConfirmDialog
import com.biliscript.android.ui.theme.BiliDangerButton
import com.biliscript.android.ui.theme.BiliPrimaryButton
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliSecondaryButton
import com.biliscript.android.ui.theme.BiliStatusDot
import com.biliscript.android.ui.theme.BiliStatusTone
import com.biliscript.android.ui.theme.tabularNumberStyle

@Composable
internal fun OcrModelSettings(
    model: OcrModelSnapshot,
    actionError: String?,
    onDownload: (String) -> Unit,
    onCancel: () -> Unit,
    onDelete: () -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    var selectedSourceId by remember(model.sourceId, model.phase) { mutableStateOf(model.sourceId) }
    val selectedSource = OcrModelSource.fromId(selectedSourceId)
    var showDeleteDialog by remember { mutableStateOf(false) }
    val busySource = model.phase == OcrModelPhase.DOWNLOADING || model.phase == OcrModelPhase.VERIFYING
    val statusText = when (model.phase) {
        OcrModelPhase.NOT_INSTALLED -> if (model.totalBytes > 0) {
            "未下载（约 ${formatOcrModelSize(model.totalBytes)}）"
        } else {
            "未下载"
        }
        OcrModelPhase.DOWNLOADING -> "下载中"
        OcrModelPhase.VERIFYING -> "校验中"
        OcrModelPhase.READY -> "已就绪 · ${formatOcrModelSize(model.installedBytes.takeIf { it > 0 } ?: model.totalBytes)}"
        OcrModelPhase.ERROR -> "下载失败"
    }
    val statusTone = when (model.phase) {
        OcrModelPhase.NOT_INSTALLED -> BiliStatusTone.NEUTRAL
        OcrModelPhase.DOWNLOADING, OcrModelPhase.VERIFYING -> BiliStatusTone.ACCENT
        OcrModelPhase.READY -> BiliStatusTone.SUCCESS
        OcrModelPhase.ERROR -> BiliStatusTone.DANGER
    }
    val alternateSource = OcrModelSource.alternateTo(selectedSource)

    SettingsGroupCard(
        title = "画面字幕（本机）",
        modifier = modifier.settingsSearchAnchor("ocr.model")
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
        ) {
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
            ) {
                Text(
                    text = model.name.ifBlank { "画面字幕模型" },
                    style = MaterialTheme.typography.bodyLarge,
                    color = colors.textPrimary
                )
                Text(
                    text = "在本机识别画面中的中文字幕，首次使用需下载约 6.3 MB 模型，读取视频会消耗流量。",
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.textSecondary
                )
            }
            BiliStatusDot(
                label = statusText,
                tone = statusTone,
                modifier = Modifier.testTag("settings_ocr_status")
            )
        }

        if (model.phase != OcrModelPhase.READY) {
            Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
            SettingsPickerRow(
                title = "下载源",
                options = OcrModelSource.fallbackOrder.map { SettingsOption(it.id, it.label) },
                selected = selectedSourceId,
                valueBelowTitle = selectedSource.label,
                enabled = !busySource,
                onSelect = { selectedSourceId = it },
                testTag = "settings_ocr_source_picker"
            )
        }

        if (model.phase == OcrModelPhase.DOWNLOADING || model.phase == OcrModelPhase.VERIFYING) {
            Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("settings_ocr_progress"),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
            ) {
                val fraction = model.progress.coerceIn(0f, 1f)
                LinearProgressIndicator(
                    progress = { fraction },
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(4.dp)
                        .clip(RoundedCornerShape(BiliScriptRadius.pill)),
                    color = colors.accent,
                    trackColor = colors.surface3
                )
                if (model.phase == OcrModelPhase.VERIFYING) {
                    Text(
                        text = "校验文件完整性…",
                        style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                        color = colors.textSecondary
                    )
                } else {
                    val percent = (fraction * 100f).toInt()
                    val speed = formatOcrModelSpeed(model.speedBytesPerSec)
                    val progressText = buildString {
                        append(formatOcrModelSize(model.downloadedBytes))
                        append(" / ")
                        append(formatOcrModelSize(model.totalBytes))
                        append(" · ")
                        append(percent)
                        append("%")
                        if (speed.isNotEmpty()) {
                            append(" · ")
                            append(speed)
                        }
                    }
                    Text(
                        text = progressText,
                        style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                        color = colors.textSecondary
                    )
                }
            }
        }

        if (model.phase == OcrModelPhase.ERROR && !model.error.isNullOrBlank()) {
            Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
            OcrModelErrorText(model.error, "settings_ocr_error")
        }
        if (!actionError.isNullOrBlank()) {
            Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
            OcrModelErrorText(actionError, "settings_ocr_action_error")
        }

        Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
        when (model.phase) {
            OcrModelPhase.NOT_INSTALLED -> BiliPrimaryButton(
                text = "下载模型",
                onClick = { onDownload(selectedSourceId) },
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("settings_ocr_download_button")
            )
            OcrModelPhase.DOWNLOADING -> BiliSecondaryButton(
                text = "取消下载",
                onClick = onCancel,
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("settings_ocr_cancel_button")
            )
            OcrModelPhase.VERIFYING -> BiliPrimaryButton(
                text = "校验中…",
                onClick = {},
                enabled = false,
                busy = true,
                modifier = Modifier.fillMaxWidth()
            )
            OcrModelPhase.READY -> BiliDangerButton(
                text = "删除本地模型",
                onClick = { showDeleteDialog = true },
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("settings_ocr_delete_button")
            )
            OcrModelPhase.ERROR -> Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
            ) {
                BiliPrimaryButton(
                    text = "重试下载",
                    onClick = { onDownload(selectedSourceId) },
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("settings_ocr_retry_button")
                )
                if (alternateSource != null) {
                    BiliSecondaryButton(
                        text = "切换至 ${alternateSource.label}",
                        onClick = { onDownload(alternateSource.id) },
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("settings_ocr_switch_source_button")
                    )
                }
            }
        }
    }

    if (showDeleteDialog) {
        BiliConfirmDialog(
            title = "删除本地画面字幕模型？",
            message = "删除后再次识别画面字幕需要重新下载约 6.3 MB 模型。",
            confirmLabel = "确认删除",
            destructive = true,
            onConfirm = {
                showDeleteDialog = false
                onDelete()
            },
            onDismiss = { showDeleteDialog = false }
        )
    }
}

@Composable
private fun OcrModelErrorText(message: String, testTag: String) {
    val colors = BiliScriptTheme.colors
    Text(
        text = message,
        style = MaterialTheme.typography.bodySmall,
        color = colors.danger,
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(BiliScriptRadius.md))
            .background(colors.dangerSoft)
            .padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.detail)
            .testTag(testTag)
    )
}
