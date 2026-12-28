package com.biliscript.mobile.settings

import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxWidth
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
import com.biliscript.mobile.theme.BiliConfirmDialog
import com.biliscript.mobile.theme.BiliDangerButton
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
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
