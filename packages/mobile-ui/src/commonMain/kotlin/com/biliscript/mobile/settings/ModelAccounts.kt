package com.biliscript.mobile.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.KeyboardType
import com.biliscript.mobile.theme.BiliConfirmDialog
import com.biliscript.mobile.theme.BiliDangerButton
import com.biliscript.mobile.theme.BiliPrimaryButton
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliSecondaryButton
import com.biliscript.mobile.theme.BiliTouchIconButton
import com.biliscript.mobile.theme.ReaderIcons

@Immutable
internal data class ModelAccount(
    val name: String, val endpoint: String, val presetId: String = "custom", val enabled: Boolean = true
)

@Composable
internal fun ModelAccounts(
    items: List<ModelAccount>,
    selected: Int,
    onSelect: (Int) -> Unit,
    onEdit: (Int) -> Unit,
    onAdd: () -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    ProviderGroup(
        title = "已配置模型",
        items = items,
        emptyHint = "暂无已配置模型",
        addLabel = "添加模型",
        onAdd = onAdd,
        addModifier = Modifier.testTag("model-add"),
        modifier = modifier
    ) { index, item ->
        ProviderRow(
            name = item.name,
            host = item.endpoint,
            presetId = item.presetId,
            nameModifier = Modifier.testTag("model-title-$index")
        ) {
            TextButton(
                onClick = { onSelect(index) },
                enabled = item.enabled && selected != index,
                modifier = Modifier.testTag("select-model-$index")
            ) {
                Text(
                    text = if (!item.enabled) "已停用" else if (selected == index) "使用中" else "使用",
                    color = if (selected == index) colors.textSecondary else colors.tintedAccentText
                )
            }
            BiliTouchIconButton(
                onClick = { onEdit(index) },
                contentDescription = "编辑 ${item.name}",
                tint = colors.textSecondary,
                modifier = Modifier.testTag("edit-model-$index")
            ) {
                Icon(ReaderIcons.edit, contentDescription = null)
            }
        }
    }
}

@Composable
internal fun CostGuardSettings(
    checked: Boolean,
    onChange: (Boolean) -> Unit,
    enabled: Boolean = true,
    title: String = "分析长视频用量较大时先确认",
    testTag: String = "settings_cost_guard_toggle"
) {
    SettingsGroupCard(
        title = "用量护栏",
        contentPadding = PaddingValues(horizontal = BiliScriptSpacing.group)
    ) {
        SettingsToggleRow(
            title = title,
            checked = checked,
            onCheckedChange = onChange,
            enabled = enabled,
            testTag = testTag,
            searchKey = "ai.costGuard"
        )
    }
}

@Composable
internal fun ModelAccountEditor(
    endpoint: String,
    name: String,
    secret: TextFieldState,
    costGuard: Boolean?,
    savedEndpoint: String?,
    onEndpointChange: (String) -> Unit,
    onNameChange: (String) -> Unit,
    onCostGuardChange: ((Boolean) -> Unit)?,
    busy: Boolean,
    status: String?,
    models: List<String>,
    onListModels: (() -> Unit)?,
    onTest: (() -> Unit)?,
    onStop: (() -> Unit)?,
    onDismissModels: (() -> Unit)?,
    onSave: () -> Unit,
    onDelete: (() -> Unit)?,
    modifier: Modifier = Modifier,
    saveLabel: String = "保存并使用"
) {
    val focus = LocalFocusManager.current

    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.group)
    ) {
        SettingsGroupCard(title = "模型配置") {
            SettingsTextField(
                label = "HTTPS 服务地址（含 /v1）",
                value = endpoint,
                onValueChange = onEndpointChange,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
                monospace = true,
                enabled = !busy,
                fieldTestTag = "model-endpoint"
            )
            Spacer(Modifier.height(BiliScriptSpacing.item))
            SettingsTextField(
                label = "模型名称",
                value = name,
                onValueChange = onNameChange,
                monospace = true,
                enabled = !busy,
                fieldTestTag = "model-name"
            )
            Spacer(Modifier.height(BiliScriptSpacing.item))
            SettingsSecretField(
                label = "API Key",
                state = secret,
                placeholder = if (savedEndpoint == endpoint) "留空保留原密钥" else "输入 API Key",
                monospace = true,
                enabled = !busy,
                fieldTestTag = "model-key"
            )
        }
        if (costGuard != null && onCostGuardChange != null) {
            CostGuardSettings(
                checked = costGuard,
                onChange = onCostGuardChange,
                enabled = !busy,
                title = "高费用任务开始前确认",
                testTag = "model-cost-guard"
            )
        }
        if (busy && onStop != null) {
            BiliSecondaryButton("停止检测", onStop, Modifier.fillMaxWidth().testTag("model-stop"))
        } else if (onListModels != null || onTest != null) {
            Row(horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)) {
                if (onListModels != null) {
                    BiliSecondaryButton(
                        text = "获取模型",
                        onClick = {
                            focus.clearFocus()
                            onListModels()
                        },
                        modifier = Modifier.weight(1f).testTag("model-list"),
                        enabled = !busy
                    )
                }
                if (onTest != null) {
                    BiliSecondaryButton(
                        text = "测试连接",
                        onClick = {
                            focus.clearFocus()
                            onTest()
                        },
                        modifier = Modifier.weight(1f).testTag("model-test"),
                        enabled = !busy
                    )
                }
            }
        }
        status?.let { Text(it, style = BiliScriptTheme.typography.supportingText) }
        BiliPrimaryButton(
            text = saveLabel,
            onClick = {
                focus.clearFocus()
                onSave()
            },
            modifier = Modifier.fillMaxWidth().testTag("model-save"),
            enabled = !busy
        )
        if (onDelete != null) {
            ModelDeleteButton(name, enabled = !busy, onDelete = onDelete)
        }
    }

    if (models.isNotEmpty() && onDismissModels != null) {
        SettingsOptionPickerDialog(
            title = "选择模型",
            options = remember(models) { models.map { SettingsOption(it, it) } },
            selected = name,
            onSelect = {
                onNameChange(it)
                onDismissModels()
            },
            onDismiss = onDismissModels
        )
    }
}

@Composable
internal fun ModelDeleteButton(name: String, enabled: Boolean, onDelete: () -> Unit) {
    val focus = LocalFocusManager.current
    var confirming by remember { mutableStateOf(false) }
    BiliDangerButton(
        text = "删除模型",
        onClick = {
            focus.clearFocus()
            confirming = true
        },
        modifier = Modifier.fillMaxWidth().testTag("model-delete"),
        enabled = enabled
    )
    if (confirming) {
        BiliConfirmDialog(
            title = "删除模型「$name」？",
            message = "删除后该模型的配置与已保存密钥将被清除，且无法恢复。",
            confirmLabel = "确认删除",
            confirmModifier = Modifier.testTag("confirm-model-delete"),
            destructive = true,
            onConfirm = {
                confirming = false
                onDelete()
            },
            onDismiss = { confirming = false }
        )
    }
}
