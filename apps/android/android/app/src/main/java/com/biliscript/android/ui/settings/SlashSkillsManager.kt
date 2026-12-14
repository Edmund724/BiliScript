package com.biliscript.android.ui.settings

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
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.android.model.SlashSkillItem
import com.biliscript.android.ui.theme.BiliConfirmDialog
import com.biliscript.android.ui.theme.BiliPrimaryButton
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliSecondaryButton
import com.biliscript.android.ui.theme.BiliTouchIconButton
import com.biliscript.android.ui.theme.codeTextStyle
import java.util.Locale

private const val MAX_CUSTOM_SLASH_SKILLS = 30
private const val MAX_SLASH_COMMAND_LENGTH = 32
private const val MAX_SLASH_NAME_LENGTH = 32
private const val MAX_SLASH_DESCRIPTION_LENGTH = 80
private const val MAX_SLASH_TEMPLATE_LENGTH = 4000

@Composable
internal fun SlashSkillsSection(
    skills: List<SlashSkillItem>,
    onUpdateSkills: (List<SlashSkillItem>) -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    var editingSkill by remember { mutableStateOf<SlashSkillItem?>(null) }
    var creatingSkill by remember { mutableStateOf(false) }
    var pendingDelete by remember { mutableStateOf<SlashSkillItem?>(null) }

    SettingsGroupCard(
        title = "对话 /斜杠技能",
        modifier = modifier.testTag("slash_skills_section"),
        contentPadding = PaddingValues(0.dp),
        trailing = {
            BiliSecondaryButton(
                text = "新增技能",
                enabled = skills.size < MAX_CUSTOM_SLASH_SKILLS,
                onClick = { creatingSkill = true },
                leadingIcon = {
                    Icon(
                        imageVector = Icons.Rounded.Add,
                        contentDescription = null,
                        modifier = Modifier.size(16.dp)
                    )
                },
                modifier = Modifier.testTag("slash_skill_add_button")
            )
        }
    ) {
        if (skills.isEmpty()) {
            Text(
                text = "暂无自定义 /斜杠技能。添加后可在对话输入框中通过 /命令 快速调用模板。",
                style = MaterialTheme.typography.bodyMedium,
                color = colors.textSecondary,
                modifier = Modifier.padding(BiliScriptSpacing.lg)
            )
        } else {
            skills.forEachIndexed { index, skill ->
                if (index > 0) {
                    HorizontalDivider(
                        color = colors.border,
                        thickness = 1.dp,
                        modifier = Modifier.padding(horizontal = BiliScriptSpacing.lg)
                    )
                }
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("slash_skill_row_${skill.command}")
                        .padding(horizontal = BiliScriptSpacing.lg, vertical = BiliScriptSpacing.md),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)
                ) {
                    Column(
                        modifier = Modifier.weight(1f),
                        verticalArrangement = Arrangement.spacedBy(2.dp)
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)
                        ) {
                            Text(
                                text = "/${skill.command}",
                                style = codeTextStyle(MaterialTheme.typography.labelLarge),
                                color = colors.accent
                            )
                            Text(
                                text = skill.name,
                                style = MaterialTheme.typography.bodyMedium,
                                color = colors.textPrimary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                        if (skill.description.isNotBlank()) {
                            Text(
                                text = skill.description,
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.textSecondary,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                    }
                    Switch(
                        checked = skill.enabled,
                        onCheckedChange = { enabled ->
                            val next = skills.map { if (it.id == skill.id) it.copy(enabled = enabled) else it }
                            onUpdateSkills(next)
                        },
                        colors = SwitchDefaults.colors(
                            checkedThumbColor = colors.onAccent,
                            checkedTrackColor = colors.accent,
                            checkedBorderColor = Color.Transparent,
                            uncheckedThumbColor = colors.textSecondary,
                            uncheckedTrackColor = colors.surface3,
                            uncheckedBorderColor = colors.border
                        )
                    )
                    BiliTouchIconButton(
                        onClick = { editingSkill = skill },
                        contentDescription = "编辑 /${skill.command}",
                        tint = colors.textSecondary
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.Edit,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp)
                        )
                    }
                    BiliTouchIconButton(
                        onClick = { pendingDelete = skill },
                        contentDescription = "删除 /${skill.command}",
                        tint = colors.danger
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.DeleteOutline,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp)
                        )
                    }
                }
            }
        }
    }

    if (creatingSkill || editingSkill != null) {
        val target = editingSkill
        SlashSkillEditorDialog(
            initial = target,
            existingCommands = skills
                .filter { target == null || it.id != target.id }
                .mapTo(mutableSetOf()) { it.command.lowercase(Locale.ROOT) },
            onSave = { saved ->
                val next = if (target == null) {
                    skills + saved
                } else {
                    skills.map { if (it.id == target.id) saved else it }
                }
                creatingSkill = false
                editingSkill = null
                onUpdateSkills(next)
            },
            onDismiss = {
                creatingSkill = false
                editingSkill = null
            }
        )
    }

    pendingDelete?.let { target ->
        BiliConfirmDialog(
            title = "删除技能 /${target.command}？",
            message = "删除后将无法在对话中通过 /${target.command} 调用该模板。",
            confirmLabel = "确认删除",
            destructive = true,
            onConfirm = {
                pendingDelete = null
                onUpdateSkills(skills.filterNot { it.id == target.id })
            },
            onDismiss = { pendingDelete = null }
        )
    }
}

@Composable
private fun SlashSkillEditorDialog(
    initial: SlashSkillItem?,
    existingCommands: Set<String>,
    onSave: (SlashSkillItem) -> Unit,
    onDismiss: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    var commandInput by remember(initial) { mutableStateOf(initial?.command.orEmpty()) }
    var nameInput by remember(initial) { mutableStateOf(initial?.name.orEmpty()) }
    var descriptionInput by remember(initial) { mutableStateOf(initial?.description.orEmpty()) }
    var templateInput by remember(initial) { mutableStateOf(initial?.template.orEmpty()) }
    var enabled by remember(initial) { mutableStateOf(initial?.enabled ?: true) }

    val normalizedCommand = commandInput.trim().trimStart('/').lowercase(Locale.ROOT)
    val commandError = when {
        normalizedCommand.isEmpty() -> "请输入命令触发词。"
        normalizedCommand.length > MAX_SLASH_COMMAND_LENGTH -> "命令长度不能超过 $MAX_SLASH_COMMAND_LENGTH 字符。"
        !SLASH_COMMAND_REGEX.matches(normalizedCommand) -> "仅支持字母、数字、下划线或连字符。"
        normalizedCommand in BUILTIN_SLASH_COMMANDS -> "该命令为系统内置保留命令，请更换名称。"
        normalizedCommand in existingCommands -> "已存在相同触发词的自定义技能。"
        else -> null
    }
    val templateError = when {
        templateInput.trim().isEmpty() -> "请输入提示词模板内容。"
        templateInput.length > MAX_SLASH_TEMPLATE_LENGTH -> "模板不能超过 $MAX_SLASH_TEMPLATE_LENGTH 字符。"
        else -> null
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        shape = RoundedCornerShape(BiliScriptRadius.xl),
        containerColor = colors.elevated,
        titleContentColor = colors.textPrimary,
        textContentColor = colors.textSecondary,
        tonalElevation = 0.dp,
        title = {
            Text(
                text = if (initial == null) "新增 /斜杠技能" else "编辑 /${initial.command}",
                style = MaterialTheme.typography.titleLarge,
                color = colors.textPrimary
            )
        },
        text = {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(max = 420.dp)
                    .verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.md)
            ) {
                SettingsTextField(
                    label = "触发命令",
                    value = commandInput,
                    onValueChange = { commandInput = it },
                    placeholder = "例如 summary-en（无需输入 /）",
                    monospace = true,
                    errorText = if (commandInput.isNotEmpty()) commandError else null,
                    fieldTestTag = "slash_skill_dialog_command"
                )
                SettingsTextField(
                    label = "显示名称",
                    value = nameInput,
                    onValueChange = { if (it.length <= MAX_SLASH_NAME_LENGTH) nameInput = it },
                    placeholder = "例如 英文要点提炼",
                    fieldTestTag = "slash_skill_dialog_name"
                )
                SettingsTextField(
                    label = "简短说明（可选）",
                    value = descriptionInput,
                    onValueChange = { if (it.length <= MAX_SLASH_DESCRIPTION_LENGTH) descriptionInput = it },
                    placeholder = "一句话说明技能用途",
                    fieldTestTag = "slash_skill_dialog_description"
                )
                SettingsTextField(
                    label = "提示词模板",
                    value = templateInput,
                    onValueChange = { if (it.length <= MAX_SLASH_TEMPLATE_LENGTH) templateInput = it },
                    placeholder = "输入发送给 AI 的提示词模板...",
                    singleLine = false,
                    minLines = 3,
                    maxLines = 6,
                    errorText = if (templateInput.isNotEmpty()) templateError else null,
                    fieldTestTag = "slash_skill_dialog_template"
                )
                SettingsToggleRow(
                    title = "启用此技能",
                    checked = enabled,
                    onCheckedChange = { enabled = it }
                )
            }
        },
        confirmButton = {
            BiliPrimaryButton(
                text = "保存",
                enabled = commandError == null && templateError == null,
                onClick = {
                    val item = SlashSkillItem(
                        id = initial?.id?.takeIf { it.isNotBlank() } ?: "custom:$normalizedCommand",
                        command = normalizedCommand,
                        name = nameInput.trim().ifEmpty { "/$normalizedCommand" },
                        description = descriptionInput.trim(),
                        template = templateInput.replace("\r\n", "\n").replace("\r", "\n").trim(),
                        enabled = enabled
                    )
                    onSave(item)
                },
                modifier = Modifier.testTag("slash_skill_dialog_save")
            )
        },
        dismissButton = {
            BiliSecondaryButton(text = "取消", onClick = onDismiss)
        }
    )
}
