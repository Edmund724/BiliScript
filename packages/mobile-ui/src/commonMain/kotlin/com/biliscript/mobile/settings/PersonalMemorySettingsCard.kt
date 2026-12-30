package com.biliscript.mobile.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.theme.BiliConfirmDialog
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliSecondaryButton
import com.biliscript.mobile.theme.BiliTouchIconButton
import com.biliscript.mobile.theme.ReaderIcons
import com.biliscript.mobile.theme.biliFormFieldColors
import com.biliscript.mobile.theme.inputRadius
import kotlin.time.Clock
import kotlin.uuid.Uuid

private const val MAX_MEMORY_ITEMS = 50
private const val MAX_MEMORY_CHARS = 240

@Composable
internal fun PersonalMemorySettingsCard(
    items: List<PersonalMemoryEntry>,
    onSave: (List<PersonalMemoryEntry>) -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    var editingId by remember { mutableStateOf<String?>(null) }
    var adding by remember { mutableStateOf(false) }
    var draft by remember { mutableStateOf("") }
    var errorText by remember { mutableStateOf<String?>(null) }
    var confirmClear by remember { mutableStateOf(false) }

    fun resetEditor() {
        editingId = null
        adding = false
        draft = ""
        errorText = null
    }

    fun submitEditor() {
        val cleaned = draft.replace(Regex("\\s+"), " ").trim().take(MAX_MEMORY_CHARS)
        if (cleaned.isEmpty()) {
            errorText = "记忆内容不能为空"
            return
        }
        val now = Clock.System.now().toEpochMilliseconds()
        if (adding) {
            if (items.size >= MAX_MEMORY_ITEMS) {
                errorText = "已达 $MAX_MEMORY_ITEMS 条上限，请先删除旧条目"
                return
            }
            if (items.any { it.text.equals(cleaned, ignoreCase = true) }) {
                errorText = "该记忆已存在"
                return
            }
            val next = items + PersonalMemoryEntry(
                id = "mem_${Uuid.random().toString().take(8)}",
                text = cleaned,
                createdAt = now,
                updatedAt = now
            )
            onSave(next)
            resetEditor()
            return
        }
        val targetId = editingId ?: return
        if (items.any { it.id != targetId && it.text.equals(cleaned, ignoreCase = true) }) {
            errorText = "与已有记忆重复"
            return
        }
        val next = items.map { entry ->
            if (entry.id == targetId) entry.copy(text = cleaned, updatedAt = now) else entry
        }
        onSave(next)
        resetEditor()
    }

    SettingsGroupCard(
        title = "个人长期记忆（通用对话 · ${items.size}/$MAX_MEMORY_ITEMS）",
        modifier = modifier.testTag("settings_personal_memory_card")
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = "可在通用对话中要求「记住……」，或手动维护",
                style = MaterialTheme.typography.bodySmall,
                color = colors.textSecondary,
                modifier = Modifier.weight(1f)
            )
            Row(horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)) {
                if (items.isNotEmpty() && !adding && editingId == null) {
                    TextButton(
                        onClick = { confirmClear = true },
                        modifier = Modifier.testTag("settings_personal_memory_clear")
                    ) {
                        Text("清空", color = colors.textSecondary)
                    }
                }
                TextButton(
                    onClick = {
                        editingId = null
                        adding = true
                        draft = ""
                        errorText = null
                    },
                    enabled = !adding && editingId == null && items.size < MAX_MEMORY_ITEMS,
                    modifier = Modifier.testTag("settings_personal_memory_add")
                ) {
                    Icon(ReaderIcons.add, contentDescription = null, modifier = Modifier.size(16.dp))
                    Text("添加")
                }
            }
        }

        if (adding) {
            MemoryEditorBlock(
                draft = draft,
                errorText = errorText,
                onDraftChange = { draft = it.take(MAX_MEMORY_CHARS); errorText = null },
                onCancel = ::resetEditor,
                onSave = ::submitEditor
            )
        }

        if (items.isEmpty() && !adding) {
            Text(
                text = "暂无个人记忆",
                style = MaterialTheme.typography.bodySmall,
                color = colors.textFaint,
                modifier = Modifier.padding(vertical = BiliScriptSpacing.related)
            )
        }

        items.forEachIndexed { index, entry ->
            if (index > 0 || adding) SettingsDivider()
            if (editingId == entry.id) {
                MemoryEditorBlock(
                    draft = draft,
                    errorText = errorText,
                    onDraftChange = { draft = it.take(MAX_MEMORY_CHARS); errorText = null },
                    onCancel = ::resetEditor,
                    onSave = ::submitEditor
                )
            } else {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(vertical = BiliScriptSpacing.detail),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                ) {
                    Text(
                        text = entry.text,
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.textPrimary,
                        modifier = Modifier.weight(1f)
                    )
                    BiliTouchIconButton(
                        onClick = {
                            adding = false
                            editingId = entry.id
                            draft = entry.text
                            errorText = null
                        },
                        contentDescription = "编辑记忆",
                        tint = colors.textSecondary
                    ) {
                        Icon(ReaderIcons.edit, contentDescription = null, modifier = Modifier.size(18.dp))
                    }
                    BiliTouchIconButton(
                        onClick = {
                            onSave(items.filterNot { it.id == entry.id })
                        },
                        contentDescription = "删除记忆",
                        tint = colors.textFaint
                    ) {
                        Icon(ReaderIcons.delete, contentDescription = null, modifier = Modifier.size(18.dp))
                    }
                }
            }
        }
    }

    if (confirmClear) {
        BiliConfirmDialog(
            title = "清空个人长期记忆",
            message = "确定删除全部 ${items.size} 条个人记忆？删除后不可恢复。",
            confirmLabel = "清空",
            destructive = true,
            onConfirm = {
                confirmClear = false
                onSave(emptyList())
                resetEditor()
            },
            onDismiss = { confirmClear = false }
        )
    }
}

@Composable
private fun MemoryEditorBlock(
    draft: String,
    errorText: String?,
    onDraftChange: (String) -> Unit,
    onCancel: () -> Unit,
    onSave: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = BiliScriptSpacing.detail),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
    ) {
        OutlinedTextField(
            value = draft,
            onValueChange = onDraftChange,
            modifier = Modifier.fillMaxWidth().testTag("settings_personal_memory_input"),
            placeholder = { Text("例如：回答保持中文简洁直接") },
            minLines = 2,
            maxLines = 4,
            shape = RoundedCornerShape(colors.inputRadius),
            colors = biliFormFieldColors(),
            isError = errorText != null
        )
        if (errorText != null) {
            Text(
                text = errorText,
                style = MaterialTheme.typography.bodySmall,
                color = colors.danger
            )
        }
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.End
        ) {
            TextButton(onClick = onCancel) {
                Text("取消", color = colors.textSecondary)
            }
            BiliSecondaryButton(
                text = "保存",
                onClick = onSave,
                modifier = Modifier.testTag("settings_personal_memory_save")
            )
        }
    }
}
