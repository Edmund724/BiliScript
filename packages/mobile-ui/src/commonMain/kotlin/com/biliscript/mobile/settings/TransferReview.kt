package com.biliscript.mobile.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import com.biliscript.mobile.theme.BiliConfirmDialog
import com.biliscript.mobile.theme.BiliPrimaryButton
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliScriptTouchMin
import com.biliscript.mobile.theme.BiliSecondaryButton

@Immutable
internal data class TransferEntry(
    val index: Int,
    val kind: String,
    val name: String,
    val baseUrl: String,
    val previousBaseUrl: String,
    val status: String
)

@Composable
internal fun TransferReview(
    entries: List<TransferEntry>,
    selected: Set<Int>,
    pendingReplacement: TransferEntry?,
    onSelect: (TransferEntry, Boolean) -> Unit,
    onResolveReplacement: (Boolean) -> Unit,
    onConfirm: () -> Unit,
    onCancel: () -> Unit
) {
    entries.groupBy { it.kind }.forEach { (kind, group) ->
        val title = when (kind) {
            "ai" -> "AI 模型"
            "asr" -> "语音转写"
            "search" -> "联网搜索"
            "translation" -> "翻译"
            else -> error("未知凭据类别")
        }
        SettingsGroupCard(title) {
            group.forEachIndexed { index, entry ->
                if (index > 0) SettingsDivider()
                TransferEntryRow(entry, entry.index in selected) { checked -> onSelect(entry, checked) }
            }
        }
    }
    BiliPrimaryButton(
        "确认导入（${selected.size}）",
        onConfirm,
        Modifier.fillMaxWidth(),
        enabled = selected.isNotEmpty()
    )
    BiliSecondaryButton("取消导入", onCancel, Modifier.fillMaxWidth())
    pendingReplacement?.let { entry ->
        BiliConfirmDialog(
            title = "替换「${entry.name}」的凭据？",
            message = "确认导入后，本机平台配置和密钥将被替换。\n本机地址  ${entry.previousBaseUrl}\n导入地址  ${entry.baseUrl}",
            confirmLabel = "允许替换",
            destructive = true,
            onConfirm = { onResolveReplacement(true) },
            onDismiss = { onResolveReplacement(false) }
        )
    }
}

@Composable
private fun TransferEntryRow(entry: TransferEntry, selected: Boolean, onChange: (Boolean) -> Unit) {
    val colors = BiliScriptTheme.colors
    val status = when (entry.status) {
        "add" -> if (selected) "新增" else "跳过"
        "conflict" -> if (selected) "将替换" else "冲突，保留本机凭据"
        else -> "保留本机凭据"
    }
    Row(
        modifier = Modifier.fillMaxWidth().heightIn(min = BiliScriptTouchMin)
            .testTag("transfer_entry_${entry.index}")
            .toggleable(selected, enabled = entry.status != "keep", role = Role.Checkbox, onValueChange = onChange),
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Checkbox(
            checked = selected,
            onCheckedChange = null,
            enabled = entry.status != "keep",
            colors = CheckboxDefaults.colors(
                checkedColor = colors.accent,
                checkmarkColor = colors.onAccent,
                uncheckedColor = colors.textSecondary
            )
        )
        Column(verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)) {
            Text(entry.name, style = MaterialTheme.typography.titleMedium, color = colors.textPrimary)
            val changed = entry.previousBaseUrl.isNotEmpty() && entry.previousBaseUrl != entry.baseUrl
            if (changed) {
                Text("本机地址  ${entry.previousBaseUrl}", style = MaterialTheme.typography.bodyMedium, color = colors.textSecondary)
            }
            Text(
                if (changed) "导入地址  ${entry.baseUrl}" else entry.baseUrl,
                style = MaterialTheme.typography.bodyMedium,
                color = colors.textSecondary
            )
            Text(
                status,
                style = MaterialTheme.typography.labelLarge,
                color = if (entry.status == "conflict") colors.danger else colors.textSecondary
            )
        }
    }
}
