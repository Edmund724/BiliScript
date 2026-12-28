package com.biliscript.mobile.settings

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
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
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import com.biliscript.mobile.theme.BiliConfirmDialog
import com.biliscript.mobile.theme.BiliMenuIconSize
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliSwitch
import com.biliscript.mobile.theme.BiliTouchIconButton
import com.biliscript.mobile.theme.ReaderIcons
import com.biliscript.mobile.theme.biliVerticalScroll
import com.biliscript.mobile.theme.cardRadius

internal const val SILICONFLOW_ASR_PRESET_ID = "siliconflow-sensevoice"
internal const val SILICONFLOW_SENSEVOICE_MODEL_ID = "FunAudioLLM/SenseVoiceSmall"
internal const val SILICONFLOW_SENSEVOICE_BADGE_LABEL = "免费 · VAD 辅助时间戳"
internal const val SILICONFLOW_ASR_FREE_HINT = "硅基流动的 $SILICONFLOW_SENSEVOICE_MODEL_ID 模型免费（VAD 辅助时间戳）。"
internal const val SILICONFLOW_ASR_MODEL_NOTE =
    "$SILICONFLOW_SENSEVOICE_MODEL_ID（$SILICONFLOW_SENSEVOICE_BADGE_LABEL）：免费模型，自动通过前端 VAD 切片生成句级时间轴。"
internal const val SILICONFLOW_ASR_PRESET_NOTE =
    "XingChenAGI/* 系列语音转写模型已按量计费（¥0.000168/秒），需先填写硅基流动 API Key。免费模型可选 $SILICONFLOW_SENSEVOICE_MODEL_ID（$SILICONFLOW_SENSEVOICE_BADGE_LABEL）。"

internal sealed interface ProviderEditorTarget {
    val family: ProviderFamily

    data class Existing(override val family: ProviderFamily, val providerId: String) : ProviderEditorTarget
    data class New(override val family: ProviderFamily, val presetId: String) : ProviderEditorTarget

    val section: SettingsSection get() = when (family) {
        ProviderFamily.AI -> SettingsSection.AI_PROVIDERS
        ProviderFamily.ASR -> SettingsSection.SUBTITLE_RECOGNITION
        ProviderFamily.SEARCH -> SettingsSection.OVERVIEW_CHAT
    }
}

internal class ProviderActions(
    val providerHost: (String) -> String,
    val onToggleEnabled: (ProviderFamily, ProviderItem, Boolean) -> Unit,
    val onOpenEditor: (ProviderEditorTarget) -> Unit,
    val onDeleteProvider: (ProviderFamily, ProviderItem) -> Unit
)

@Composable
internal fun ProviderListSection(
    title: String,
    family: ProviderFamily,
    providers: List<ProviderItem>,
    presets: List<ProviderItem>,
    actions: ProviderActions,
    modifier: Modifier = Modifier,
    emptyHint: String = "暂未配置平台，点击右上角添加。",
    addSearchKey: String? = null,
    footnote: String? = null
) {
    var showAddDialog by remember { mutableStateOf(false) }
    var pendingDelete by remember { mutableStateOf<ProviderItem?>(null) }

    ProviderGroup(
        title = title,
        items = providers,
        emptyHint = emptyHint,
        addLabel = "添加平台",
        onAdd = {
            if (family == ProviderFamily.AI) {
                actions.onOpenEditor(ProviderEditorTarget.New(family, presets.firstOrNull()?.id ?: "custom"))
            } else {
                showAddDialog = true
            }
        },
        addModifier = Modifier
            .testTag("provider_add_${family.wireValue}")
            .then(if (addSearchKey != null) Modifier.settingsSearchAnchor(addSearchKey) else Modifier),
        modifier = modifier.testTag("provider_section_${family.wireValue}"),
        footnote = footnote
    ) { _, item ->
        ProviderListRow(
            family = family,
            item = item,
            providerHost = actions.providerHost,
            onToggleEnabled = { enabled -> actions.onToggleEnabled(family, item, enabled) },
            onEdit = { actions.onOpenEditor(ProviderEditorTarget.Existing(family, item.id)) },
            onRequestDelete = { pendingDelete = item }
        )
    }

    if (showAddDialog) {
        PresetPickerDialog(
            family = family,
            presets = presets,
            providerHost = actions.providerHost,
            onSelectPreset = { presetId ->
                showAddDialog = false
                actions.onOpenEditor(ProviderEditorTarget.New(family, presetId))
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
                actions.onDeleteProvider(family, target)
            },
            onDismiss = { pendingDelete = null }
        )
    }
}

internal fun ProviderItem.modelLabel(model: String): String = modelLabels[model] ?: model

internal fun ProviderItem.asrModelLabel(): String? =
    model?.takeUnless { type == "bcut-asr" || it.isBlank() }?.let { modelLabel(it) }

@Composable
private fun ProviderListRow(
    family: ProviderFamily,
    item: ProviderItem,
    providerHost: (String) -> String,
    onToggleEnabled: (Boolean) -> Unit,
    onEdit: () -> Unit,
    onRequestDelete: () -> Unit
) {
    val name = item.name.ifBlank { item.id }
    val host = remember(item.baseUrl, item.streamingUrl) { providerHost(item.baseUrl.ifBlank { item.streamingUrl }) }
    val keyStatus = when {
        !item.enabled -> null
        item.type == "deepseek-asr" -> if (item.hasSavedKey) "复用 DeepSeek 密钥" else "请先配置 DeepSeek AI 密钥"
        item.type == "custom-streaming" -> if (item.hasSavedKey) "已保存密钥" else null
        !item.requiresKey -> "免密钥"
        item.hasSavedKey -> "已保存密钥"
        else -> "未配置密钥"
    }
    val modelInfo = when (family) {
        ProviderFamily.AI -> if (item.models.isEmpty()) "未添加模型" else "${item.models.size} 个模型"
        ProviderFamily.ASR -> if (item.type == "custom-streaming") "仅实时字幕" else item.asrModelLabel()
        ProviderFamily.SEARCH -> null
    }
    val summary = listOfNotNull(keyStatus, modelInfo).joinToString(" · ")
    val missingKey = item.enabled && !item.hasSavedKey && (item.requiresKey || item.type == "deepseek-asr")

    ProviderRow(
        name = name,
        host = host,
        presetId = item.presetId,
        summary = summary,
        missingKey = missingKey,
        modifier = Modifier
            .testTag("provider_row_${family.wireValue}_${item.id}")
            .clickable(role = Role.Button, onClickLabel = "编辑 $name", onClick = onEdit)
    ) {
        BiliSwitch(
            checked = item.enabled,
            onCheckedChange = onToggleEnabled,
            modifier = Modifier
                .testTag("provider_switch_${family.wireValue}_${item.id}")
                .semantics { contentDescription = name }
        )
        ProviderMenu(
            name = name,
            editTag = "provider_edit_${family.wireValue}_${item.id}",
            deleteTag = "provider_delete_${family.wireValue}_${item.id}",
            onEdit = onEdit,
            onRequestDelete = onRequestDelete
        )
    }
}

@Composable
internal fun ProviderMenu(
    name: String,
    editTag: String,
    deleteTag: String,
    onEdit: () -> Unit,
    onRequestDelete: () -> Unit,
    enabled: Boolean = true
) {
    val colors = BiliScriptTheme.colors
    var showActions by remember(editTag) { mutableStateOf(false) }
    Box {
        BiliTouchIconButton(
            onClick = { showActions = true },
            contentDescription = "$name 的更多操作",
            enabled = enabled,
            tint = colors.textSecondary
        ) {
            Icon(ReaderIcons.moreVert, contentDescription = null)
        }
        DropdownMenu(
            expanded = showActions,
            onDismissRequest = { showActions = false },
            containerColor = colors.elevated
        ) {
            DropdownMenuItem(
                text = { Text("编辑", color = colors.textPrimary) },
                leadingIcon = { Icon(ReaderIcons.edit, contentDescription = null, tint = colors.textSecondary) },
                onClick = {
                    showActions = false
                    onEdit()
                },
                modifier = Modifier.testTag(editTag)
            )
            DropdownMenuItem(
                text = { Text("删除", color = colors.danger) },
                leadingIcon = { Icon(ReaderIcons.delete, contentDescription = null, tint = colors.danger) },
                onClick = {
                    showActions = false
                    onRequestDelete()
                },
                modifier = Modifier.testTag(deleteTag)
            )
        }
    }
}

@Composable
private fun PresetPickerDialog(
    family: ProviderFamily,
    presets: List<ProviderItem>,
    providerHost: (String) -> String,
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
                        Icon(ReaderIcons.close, contentDescription = null)
                    }
                }
                HorizontalDivider(color = colors.divider, thickness = 0.5.dp)
                Column(
                    modifier = Modifier
                        .weight(1f, fill = false)
                        .heightIn(max = 480.dp)
                        .biliVerticalScroll(compact = true)
                ) {
                    presets.forEach { preset ->
                        if (preset.id != "custom") {
                            PresetRowItem(preset, providerHost, onClick = { onSelectPreset(preset.id) })
                        }
                    }
                }
                HorizontalDivider(color = colors.divider, thickness = 0.5.dp)
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("provider_preset_custom_${family.wireValue}")
                        .clickable(role = Role.Button) { onSelectPreset("custom") }
                        .padding(BiliScriptSpacing.group),
                    horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related, Alignment.CenterHorizontally),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Icon(
                        imageVector = ReaderIcons.add,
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
private fun PresetRowItem(preset: ProviderItem, providerHost: (String) -> String, onClick: () -> Unit) {
    val colors = BiliScriptTheme.colors
    val host = remember(preset.baseUrl) { providerHost(preset.baseUrl) }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(role = Role.Button, onClick = onClick)
            .heightIn(min = 72.dp)
            .padding(horizontal = BiliScriptSpacing.xl, vertical = BiliScriptSpacing.item),
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item),
        verticalAlignment = Alignment.CenterVertically
    ) {
        ProviderLogo(preset.presetId)
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
        ) {
            Text(
                text = preset.name,
                style = BiliScriptTheme.typography.emphasizedBody,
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
            imageVector = ReaderIcons.keyboardArrowRight,
            contentDescription = null,
            tint = colors.textFaint,
            modifier = Modifier.size(SettingsPickerChevronSize)
        )
    }
}
