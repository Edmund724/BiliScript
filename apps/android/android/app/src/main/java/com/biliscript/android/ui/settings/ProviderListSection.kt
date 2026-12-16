package com.biliscript.android.ui.settings

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.DeleteOutline
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import com.biliscript.android.model.ProviderFamily
import com.biliscript.android.model.ProviderItem
import com.biliscript.android.ui.theme.BiliConfirmDialog
import com.biliscript.android.ui.theme.BiliMenuIconSize
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.BiliSecondaryButton
import com.biliscript.android.ui.theme.BiliStatusDot
import com.biliscript.android.ui.theme.BiliStatusTone
import com.biliscript.android.ui.theme.BiliSwitch
import com.biliscript.android.ui.theme.BiliTouchIconButton
import com.biliscript.android.ui.theme.cardRadius
import com.biliscript.android.ui.theme.codeTextStyle
import java.net.URI

internal const val PRESET_ROUTE_PREFIX: String = "preset:"

@Composable
internal fun ProviderListSection(
    title: String,
    family: ProviderFamily,
    providers: List<ProviderItem>,
    presets: List<ProviderItem>,
    onToggleEnabled: (ProviderItem, Boolean) -> Unit,
    onEditProvider: (providerId: String) -> Unit,
    onAddFromPreset: (presetId: String) -> Unit,
    onDeleteProvider: (ProviderItem) -> Unit,
    modifier: Modifier = Modifier,
    emptyHint: String = "暂未配置平台，点击右上角添加。"
) {
    val colors = BiliScriptTheme.colors
    var showAddDialog by remember { mutableStateOf(false) }
    var pendingDelete by remember { mutableStateOf<ProviderItem?>(null) }

    SettingsGroupCard(
        title = title,
        modifier = modifier.testTag("provider_section_${family.wireValue}"),
        contentPadding = PaddingValues(0.dp),
        trailing = {
            BiliSecondaryButton(
                text = "添加平台",
                onClick = {
                    val first = presets.firstOrNull()
                    if (family == ProviderFamily.AI && providers.isEmpty() && first != null) {
                        onAddFromPreset(first.id)
                    } else {
                        showAddDialog = true
                    }
                },
                leadingIcon = {
                    Icon(
                        imageVector = Icons.Outlined.Add,
                        contentDescription = null,
                        modifier = Modifier.size(16.dp)
                    )
                },
                modifier = Modifier.testTag("provider_add_${family.wireValue}")
            )
        }
    ) {
        if (providers.isEmpty()) {
            Text(
                text = emptyHint,
                style = MaterialTheme.typography.bodyMedium,
                color = colors.textSecondary,
                modifier = Modifier.padding(BiliScriptSpacing.group)
            )
        } else {
            providers.forEachIndexed { index, item ->
                if (index > 0) {
                    HorizontalDivider(
                        color = colors.border,
                        thickness = 1.dp,
                        modifier = Modifier.padding(horizontal = BiliScriptSpacing.group)
                    )
                }
                ProviderListRow(
                    family = family,
                    item = item,
                    onToggleEnabled = { enabled -> onToggleEnabled(item, enabled) },
                    onEdit = { onEditProvider(item.id) },
                    onRequestDelete = { pendingDelete = item }
                )
            }
        }
    }

    if (showAddDialog) {
        PresetPickerDialog(
            family = family,
            presets = presets,
            onSelectPreset = { presetId ->
                showAddDialog = false
                onAddFromPreset(presetId)
            },
            onDismiss = { showAddDialog = false }
        )
    }

    pendingDelete?.let { target ->
        BiliConfirmDialog(
            title = "删除平台「${target.name.ifBlank { target.id }}」？",
            message = "删除后该平台的配置与已保存密钥将被清除，且无法恢复。",
            confirmLabel = "确认删除",
            destructive = true,
            onConfirm = {
                pendingDelete = null
                onDeleteProvider(target)
            },
            onDismiss = { pendingDelete = null }
        )
    }
}

private fun providerHost(baseUrl: String): String =
    runCatching { URI(baseUrl).host }.getOrNull()?.takeIf { it.isNotBlank() } ?: baseUrl

@Composable
private fun ProviderListRow(
    family: ProviderFamily,
    item: ProviderItem,
    onToggleEnabled: (Boolean) -> Unit,
    onEdit: () -> Unit,
    onRequestDelete: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    val hostText = remember(item.baseUrl) { providerHost(item.baseUrl) }
    val (statusLabel, statusTone) = remember(item.enabled, item.requiresKey, item.hasSavedKey, item.type) {
        when {
            !item.enabled -> "已停用" to BiliStatusTone.NEUTRAL
            item.type == "deepseek-asr" -> if (item.hasSavedKey) {
                "已启用 · 复用 DeepSeek 密钥" to BiliStatusTone.SUCCESS
            } else {
                "已启用 · 需先配置 DeepSeek AI 密钥" to BiliStatusTone.WARN
            }
            !item.requiresKey -> "已启用 · 免密钥" to BiliStatusTone.SUCCESS
            item.hasSavedKey -> "已启用 · 已保存密钥" to BiliStatusTone.SUCCESS
            else -> "已启用 · 未配置密钥" to BiliStatusTone.WARN
        }
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("provider_row_${family.wireValue}_${item.id}")
            .clickable(role = Role.Button, onClick = onEdit)
            .padding(horizontal = BiliScriptSpacing.group, vertical = BiliScriptSpacing.item),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = item.name.ifBlank { item.id },
                    style = MaterialTheme.typography.titleMedium,
                    color = colors.textPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                if (hostText.isNotBlank()) {
                    Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
                    Text(
                        text = hostText,
                        style = codeTextStyle(MaterialTheme.typography.bodySmall),
                        color = colors.textFaint,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
            }
            BiliSwitch(
                checked = item.enabled,
                onCheckedChange = onToggleEnabled,
                modifier = Modifier.testTag("provider_switch_${family.wireValue}_${item.id}")
            )
        }

        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
            ) {
                BiliStatusDot(label = statusLabel, tone = statusTone)
                val metaSummary = when (family) {
                    ProviderFamily.AI -> if (item.models.isNotEmpty()) {
                        "${item.models.size} 个模型 · ${item.protocol ?: "openai"}"
                    } else {
                        "未添加模型 · ${item.protocol ?: "openai"}"
                    }
                    ProviderFamily.ASR -> listOfNotNull(
                        item.type?.takeIf { it.isNotBlank() },
                        item.model?.takeIf { it.isNotBlank() }
                    ).joinToString(" · ")
                    ProviderFamily.SEARCH -> item.type.orEmpty()
                }
                if (metaSummary.isNotBlank()) {
                    Text(
                        text = metaSummary,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.textSecondary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
            }

            Row(verticalAlignment = Alignment.CenterVertically) {
                BiliTouchIconButton(
                    onClick = onEdit,
                    contentDescription = "编辑 ${item.name.ifBlank { item.id }}",
                    tint = colors.textSecondary,
                    modifier = Modifier.testTag("provider_edit_${family.wireValue}_${item.id}")
                ) {
                    Icon(
                        imageVector = Icons.Outlined.Edit,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp)
                    )
                }
                BiliTouchIconButton(
                    onClick = onRequestDelete,
                    contentDescription = "删除 ${item.name.ifBlank { item.id }}",
                    tint = colors.danger,
                    modifier = Modifier.testTag("provider_delete_${family.wireValue}_${item.id}")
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

@Composable
private fun PresetPickerDialog(
    family: ProviderFamily,
    presets: List<ProviderItem>,
    onSelectPreset: (presetId: String) -> Unit,
    onDismiss: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    val title = when (family) {
        ProviderFamily.AI -> "添加 AI 平台"
        ProviderFamily.ASR -> "添加语音识别平台"
        ProviderFamily.SEARCH -> "添加搜索平台"
    }
    Dialog(onDismissRequest = onDismiss) {
        Surface(
            shape = RoundedCornerShape(colors.cardRadius),
            color = colors.elevated
        ) {
            Column(modifier = Modifier.fillMaxWidth()) {
                Row(
                    modifier = Modifier.padding(
                        start = BiliScriptSpacing.xl,
                        end = BiliScriptSpacing.related,
                        top = BiliScriptSpacing.related,
                        bottom = BiliScriptSpacing.related
                    ),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = title,
                        style = MaterialTheme.typography.titleLarge,
                        color = colors.textPrimary,
                        modifier = Modifier.weight(1f)
                    )
                    BiliTouchIconButton(
                        onClick = onDismiss,
                        contentDescription = "关闭",
                        tint = colors.textSecondary
                    ) {
                        Icon(Icons.Outlined.Close, contentDescription = null)
                    }
                }
                HorizontalDivider(color = colors.divider, thickness = 0.5.dp)
                Column(
                    modifier = Modifier
                        .weight(1f, fill = false)
                        .heightIn(max = 480.dp)
                        .verticalScroll(rememberScrollState())
                ) {
                    presets.forEach { preset ->
                        if (preset.id != "custom") {
                            PresetRowItem(preset, onClick = { onSelectPreset(preset.id) })
                        }
                    }
                }
                HorizontalDivider(color = colors.divider, thickness = 0.5.dp)
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable(role = Role.Button) { onSelectPreset("custom") }
                        .padding(BiliScriptSpacing.group),
                    horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related, Alignment.CenterHorizontally),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Icon(
                        imageVector = Icons.Outlined.Add,
                        contentDescription = null,
                        tint = colors.tintedAccentText,
                        modifier = Modifier.size(BiliMenuIconSize)
                    )
                    Text(
                        text = "自定义 HTTPS 端点",
                        style = MaterialTheme.typography.labelLarge,
                        color = colors.tintedAccentText
                    )
                }
            }
        }
    }
}

@Composable
private fun PresetRowItem(preset: ProviderItem, onClick: () -> Unit) {
    val colors = BiliScriptTheme.colors
    val host = remember(preset.baseUrl) { providerHost(preset.baseUrl) }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = BiliScriptTouchMin)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = BiliScriptSpacing.xl, vertical = BiliScriptSpacing.related),
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
        ) {
            Text(
                text = preset.name,
                style = MaterialTheme.typography.bodyLarge,
                fontWeight = FontWeight.Medium,
                color = colors.textPrimary
            )
            if (host.isNotBlank()) {
                Text(
                    text = host,
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.textSecondary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
        }
        Icon(
            imageVector = Icons.AutoMirrored.Outlined.KeyboardArrowRight,
            contentDescription = null,
            tint = colors.textFaint,
            modifier = Modifier.size(SettingsPickerChevronSize)
        )
    }
}
