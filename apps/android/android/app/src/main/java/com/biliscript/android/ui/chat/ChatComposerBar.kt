package com.biliscript.android.ui.chat

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Send
import androidx.compose.material.icons.outlined.AttachFile
import androidx.compose.material.icons.outlined.Image
import androidx.compose.material.icons.outlined.Psychology
import androidx.compose.material.icons.outlined.SmartToy
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.ExpandMore
import androidx.compose.material.icons.rounded.Stop
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.android.model.ChatImageAttachment
import com.biliscript.android.model.ChatQuoteAttachment
import com.biliscript.android.model.ChatTextAttachment
import com.biliscript.android.model.SlashSkillItem
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.BiliTouchIconButton
import com.biliscript.android.ui.theme.codeTextStyle
import kotlinx.coroutines.launch

@Immutable
internal data class ChatComposerDraft(
    val text: String = "",
    val quote: ChatQuoteAttachment? = null,
    val images: List<ChatImageAttachment> = emptyList(),
    val attachments: List<ChatTextAttachment> = emptyList(),
    val selectedSlashSkill: SlashSkillItem? = null,
    val overrideProviderId: String? = null,
    val overrideModel: String? = null,
    val overrideThinkingLevel: String? = null
) {
    val hasPayload: Boolean
        get() = text.isNotBlank() ||
            quote != null ||
            images.isNotEmpty() ||
            attachments.isNotEmpty() ||
            selectedSlashSkill != null
}

@Composable
internal fun ChatComposerBar(
    draft: ChatComposerDraft,
    onDraftChange: (ChatComposerDraft) -> Unit,
    busy: Boolean,
    activeTaskRequestId: String?,
    showQuickPrompts: Boolean,
    slashSkills: List<SlashSkillItem>,
    modelChoices: List<ChatModelChoice>,
    defaultProviderId: String,
    defaultModel: String,
    defaultThinkingLevel: String,
    onSend: () -> Unit,
    onSendQuickPrompt: (String) -> Unit,
    onCancelTask: (String) -> Unit,
    onAttachmentError: (String) -> Unit,
    onPreviewImage: (ChatImageAttachment) -> Unit,
    onPreviewTextAttachment: (ChatTextAttachment) -> Unit,
    onRequestFullSheet: () -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    var manualSlashMenuOpen by remember { mutableStateOf(false) }
    var modelMenuOpen by remember { mutableStateOf(false) }
    var thinkingMenuOpen by remember { mutableStateOf(false) }

    val leadingSlashQuery = remember(draft.text) { matchLeadingSlashQuery(draft.text) }
    val enabledSkills = remember(slashSkills, leadingSlashQuery, manualSlashMenuOpen) {
        filterEnabledSlashSkills(
            skills = slashSkills,
            query = if (manualSlashMenuOpen && leadingSlashQuery == null) null else leadingSlashQuery
        )
    }
    val showSlashMenu = (manualSlashMenuOpen || leadingSlashQuery != null) && enabledSkills.isNotEmpty()

    val effectiveProviderId = draft.overrideProviderId ?: defaultProviderId
    val effectiveModel = draft.overrideModel ?: defaultModel
    val activeModelChoice = remember(modelChoices, effectiveProviderId, effectiveModel) {
        modelChoices.firstOrNull { it.providerId == effectiveProviderId && it.model == effectiveModel }
            ?: modelChoices.firstOrNull { it.providerId == effectiveProviderId }
            ?: modelChoices.firstOrNull()
    }
    val activeModelLabel = activeModelChoice?.shortLabel
        ?: effectiveModel.substringAfterLast('/').ifBlank { "默认模型" }
    val effectiveThinking = draft.overrideThinkingLevel ?: defaultThinkingLevel

    val imagePickerLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.PickMultipleVisualMedia(ImageWebpCompressor.IMAGE_MAX_COUNT)
    ) { uris ->
        if (uris.isEmpty()) return@rememberLauncherForActivityResult
        scope.launch {
            val result = ImageWebpCompressor.compressUris(context, uris, draft.images)
            if (result.added.isNotEmpty()) {
                onDraftChange(draft.copy(images = draft.images + result.added))
            }
            result.errorMessage?.let(onAttachmentError)
        }
    }

    val textFileLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenMultipleDocuments()
    ) { uris ->
        if (uris.isEmpty()) return@rememberLauncherForActivityResult
        scope.launch {
            val result = TextAttachmentLoader.loadFromUris(context, uris, draft.attachments)
            if (result.added.isNotEmpty()) {
                onDraftChange(draft.copy(attachments = draft.attachments + result.added))
            }
            result.errorMessage?.let(onAttachmentError)
        }
    }

    Column(
        modifier = modifier
            .fillMaxWidth()
            .background(colors.card)
    ) {
        if (showQuickPrompts) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(colors.canvas)
                    .horizontalScroll(rememberScrollState())
                    .padding(horizontal = BiliScriptSpacing.md, vertical = BiliScriptSpacing.xs)
                    .testTag("chat_quick_prompts_row"),
                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.xs)
            ) {
                DEFAULT_CHAT_QUICK_PROMPTS.forEachIndexed { index, item ->
                    Surface(
                        onClick = { if (!busy) onSendQuickPrompt(item.prompt) },
                        shape = RoundedCornerShape(BiliScriptRadius.pill),
                        color = colors.card,
                        border = BorderStroke(1.dp, colors.border),
                        tonalElevation = 0.dp,
                        shadowElevation = 0.dp,
                        modifier = Modifier
                            .heightIn(min = BiliScriptTouchMin)
                            .semantics { if (busy) stateDescription = "处理中" }
                            .testTag("chat_quick_prompt_$index")
                    ) {
                        Box(
                            contentAlignment = Alignment.Center,
                            modifier = Modifier.padding(horizontal = BiliScriptSpacing.md)
                        ) {
                            Text(
                                text = item.label,
                                style = MaterialTheme.typography.labelMedium,
                                color = colors.textPrimary,
                                maxLines = 1
                            )
                        }
                    }
                }
            }
        }

        if (showSlashMenu) {
            HorizontalDivider(color = colors.border, thickness = 1.dp)
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(colors.elevated)
                    .padding(horizontal = BiliScriptSpacing.md, vertical = BiliScriptSpacing.xs)
                    .testTag("chat_slash_menu"),
                verticalArrangement = Arrangement.spacedBy(2.dp)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = "/斜杠技能",
                        style = MaterialTheme.typography.labelSmall,
                        color = colors.textFaint
                    )
                    if (manualSlashMenuOpen) {
                        BiliTouchIconButton(
                            onClick = { manualSlashMenuOpen = false },
                            contentDescription = "关闭技能菜单",
                            tint = colors.textFaint
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.Close,
                                contentDescription = null,
                                modifier = Modifier.size(16.dp)
                            )
                        }
                    }
                }
                enabledSkills.take(6).forEach { skill ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = BiliScriptTouchMin)
                            .clip(RoundedCornerShape(BiliScriptRadius.sm))
                            .clickable(role = Role.Button) {
                                manualSlashMenuOpen = false
                                val cleanedText = if (leadingSlashQuery != null) "" else draft.text
                                onDraftChange(draft.copy(text = cleanedText, selectedSlashSkill = skill))
                            }
                            .padding(horizontal = BiliScriptSpacing.sm, vertical = 6.dp)
                            .testTag("chat_slash_item_${skill.command}"),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)
                    ) {
                        Text(
                            text = "/${skill.command}",
                            style = codeTextStyle(MaterialTheme.typography.labelMedium),
                            color = colors.accent,
                            maxLines = 1
                        )
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = skill.name,
                                style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Medium),
                                color = colors.textPrimary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                            if (skill.description.isNotBlank()) {
                                Text(
                                    text = skill.description,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.textSecondary,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                            }
                        }
                    }
                }
            }
        }

        HorizontalDivider(color = colors.border, thickness = 1.dp)

        if (draft.quote != null) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(
                        start = BiliScriptSpacing.md,
                        end = BiliScriptSpacing.md,
                        top = BiliScriptSpacing.xs
                    )
            ) {
                ChatQuoteCapsule(
                    quote = draft.quote,
                    onDismiss = { onDraftChange(draft.copy(quote = null)) },
                    modifier = Modifier.testTag("reader_chat_quote_banner")
                )
            }
        }

        if (draft.selectedSlashSkill != null) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(
                        start = BiliScriptSpacing.md,
                        end = BiliScriptSpacing.md,
                        top = BiliScriptSpacing.xs
                    )
                    .testTag("chat_selected_slash_pill"),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(
                    modifier = Modifier
                        .heightIn(min = BiliScriptTouchMin)
                        .clip(RoundedCornerShape(BiliScriptRadius.pill))
                        .background(colors.accentSoft)
                        .padding(start = BiliScriptSpacing.md, end = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    Text(
                        text = "/${draft.selectedSlashSkill.command}",
                        style = codeTextStyle(MaterialTheme.typography.labelMedium),
                        color = colors.accent
                    )
                    Text(
                        text = draft.selectedSlashSkill.name,
                        style = MaterialTheme.typography.labelMedium,
                        color = colors.textPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                    BiliTouchIconButton(
                        onClick = { onDraftChange(draft.copy(selectedSlashSkill = null)) },
                        contentDescription = "移除斜杠技能",
                        tint = colors.textSecondary,
                        modifier = Modifier.testTag("chat_selected_slash_clear")
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.Close,
                            contentDescription = null,
                            modifier = Modifier.size(16.dp)
                        )
                    }
                }
            }
        }

        if (draft.images.isNotEmpty()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(
                        start = BiliScriptSpacing.md,
                        end = BiliScriptSpacing.md,
                        top = BiliScriptSpacing.xs
                    )
                    .testTag("chat_composer_images"),
                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)
            ) {
                draft.images.forEach { img ->
                    Row(
                        modifier = Modifier
                            .clip(RoundedCornerShape(BiliScriptRadius.sm))
                            .background(colors.surface2)
                            .padding(start = 4.dp, top = 4.dp, bottom = 4.dp)
                            .testTag("chat_composer_image_${img.id}"),
                        verticalAlignment = Alignment.Top
                    ) {
                        ChatImageThumbnail(
                            image = img,
                            onClick = { onPreviewImage(img) }
                        )
                        BiliTouchIconButton(
                            onClick = {
                                onDraftChange(draft.copy(images = draft.images.filterNot { it.id == img.id }))
                            },
                            contentDescription = "移除图片 ${img.name}",
                            tint = colors.textSecondary,
                            modifier = Modifier.testTag("chat_composer_image_remove_${img.id}")
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.Close,
                                contentDescription = null,
                                modifier = Modifier.size(18.dp)
                            )
                        }
                    }
                }
            }
        }

        if (draft.attachments.isNotEmpty()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(
                        start = BiliScriptSpacing.md,
                        end = BiliScriptSpacing.md,
                        top = BiliScriptSpacing.xs
                    )
                    .testTag("chat_composer_files"),
                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.xs)
            ) {
                draft.attachments.forEach { file ->
                    Row(
                        modifier = Modifier
                            .heightIn(min = BiliScriptTouchMin)
                            .clip(RoundedCornerShape(BiliScriptRadius.sm))
                            .background(colors.surface2)
                            .testTag("chat_composer_file_${file.id}"),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        ChatTextAttachmentPill(
                            attachment = file,
                            onClick = { onPreviewTextAttachment(file) }
                        )
                        BiliTouchIconButton(
                            onClick = {
                                onDraftChange(draft.copy(attachments = draft.attachments.filterNot { it.id == file.id }))
                            },
                            contentDescription = "移除文件 ${file.name}",
                            tint = colors.textSecondary,
                            modifier = Modifier.testTag("chat_composer_file_remove_${file.id}")
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.Close,
                                contentDescription = null,
                                modifier = Modifier.size(16.dp)
                            )
                        }
                    }
                }
            }
        }

        // Inline control row: Model pill, Thinking level pill, Slash skill button, Image & Text pickers
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = BiliScriptSpacing.sm, vertical = 2.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp)
        ) {
            Box {
                ComposerControlPill(
                    label = activeModelLabel,
                    icon = Icons.Outlined.SmartToy,
                    active = draft.overrideModel != null,
                    enabled = modelChoices.isNotEmpty(),
                    busy = busy,
                    onClick = { modelMenuOpen = true },
                    modifier = Modifier.testTag("chat_model_selector")
                )
                DropdownMenu(
                    expanded = modelMenuOpen,
                    onDismissRequest = { modelMenuOpen = false },
                    containerColor = colors.elevated
                ) {
                    modelChoices.forEach { choice ->
                        val isSelected = choice.providerId == effectiveProviderId && choice.model == effectiveModel
                        DropdownMenuItem(
                            text = {
                                Column {
                                    Text(
                                        text = choice.model,
                                        style = MaterialTheme.typography.bodyMedium.copy(
                                            fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Normal
                                        ),
                                        color = if (isSelected) colors.accent else colors.textPrimary,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis
                                    )
                                    Text(
                                        text = choice.providerName,
                                        style = MaterialTheme.typography.bodySmall,
                                        color = colors.textFaint
                                    )
                                }
                            },
                            onClick = {
                                modelMenuOpen = false
                                onDraftChange(
                                    draft.copy(
                                        overrideProviderId = choice.providerId,
                                        overrideModel = choice.model
                                    )
                                )
                            },
                            modifier = Modifier.testTag("chat_model_option_${choice.model}")
                        )
                    }
                }
            }

            Box {
                ComposerControlPill(
                    label = "思考:${thinkingLevelLabel(effectiveThinking)}",
                    icon = Icons.Outlined.Psychology,
                    active = draft.overrideThinkingLevel != null && draft.overrideThinkingLevel != defaultThinkingLevel,
                    enabled = true,
                    busy = busy,
                    onClick = { thinkingMenuOpen = true },
                    modifier = Modifier.testTag("chat_thinking_selector")
                )
                DropdownMenu(
                    expanded = thinkingMenuOpen,
                    onDismissRequest = { thinkingMenuOpen = false },
                    containerColor = colors.elevated
                ) {
                    CHAT_THINKING_LEVEL_OPTIONS.forEach { option ->
                        val isSelected = option.wireValue == effectiveThinking
                        DropdownMenuItem(
                            text = {
                                Text(
                                    text = option.label,
                                    style = MaterialTheme.typography.bodyMedium.copy(
                                        fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Normal
                                    ),
                                    color = if (isSelected) colors.accent else colors.textPrimary
                                )
                            },
                            onClick = {
                                thinkingMenuOpen = false
                                onDraftChange(draft.copy(overrideThinkingLevel = option.wireValue))
                            },
                            modifier = Modifier.testTag("chat_thinking_option_${option.wireValue}")
                        )
                    }
                }
            }

            val hasEnabledSlashSkills = remember(slashSkills) {
                filterEnabledSlashSkills(slashSkills).isNotEmpty()
            }
            BiliTouchIconButton(
                onClick = { manualSlashMenuOpen = !manualSlashMenuOpen },
                contentDescription = "选择斜杠技能",
                enabled = hasEnabledSlashSkills,
                busy = busy,
                showBusyIndicator = false,
                active = showSlashMenu || draft.selectedSlashSkill != null,
                tint = colors.textSecondary,
                modifier = Modifier.testTag("chat_slash_button")
            ) {
                Text(
                    text = "/",
                    style = codeTextStyle(MaterialTheme.typography.titleMedium).copy(fontWeight = FontWeight.SemiBold)
                )
            }

            BiliTouchIconButton(
                onClick = {
                    imagePickerLauncher.launch(
                        PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)
                    )
                },
                contentDescription = "添加图片附件",
                enabled = draft.images.size < ImageWebpCompressor.IMAGE_MAX_COUNT,
                busy = busy,
                showBusyIndicator = false,
                active = draft.images.isNotEmpty(),
                tint = colors.textSecondary,
                modifier = Modifier.testTag("chat_attach_image_button")
            ) {
                Icon(
                    imageVector = Icons.Outlined.Image,
                    contentDescription = null,
                    modifier = Modifier.size(20.dp)
                )
            }

            BiliTouchIconButton(
                onClick = {
                    textFileLauncher.launch(arrayOf("text/*", "application/json", "application/xml", "*/*"))
                },
                contentDescription = "添加文本附件",
                enabled = draft.attachments.size < TextAttachmentLoader.TEXT_ATTACHMENT_MAX_COUNT,
                busy = busy,
                showBusyIndicator = false,
                active = draft.attachments.isNotEmpty(),
                tint = colors.textSecondary,
                modifier = Modifier.testTag("chat_attach_file_button")
            ) {
                Icon(
                    imageVector = Icons.Outlined.AttachFile,
                    contentDescription = null,
                    modifier = Modifier.size(20.dp)
                )
            }
        }

        // Main input field + Send/Stop action
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(
                    start = BiliScriptSpacing.md,
                    end = BiliScriptSpacing.md,
                    top = 2.dp,
                    bottom = BiliScriptSpacing.sm
                )
                .testTag("reader_chat_input_bar"),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)
        ) {
            OutlinedTextField(
                value = draft.text,
                onValueChange = { next -> onDraftChange(draft.copy(text = next)) },
                modifier = Modifier
                    .weight(1f)
                    .onFocusChanged { state ->
                        if (state.isFocused) onRequestFullSheet()
                    }
                    .testTag("reader_chat_input"),
                maxLines = 5,
                textStyle = MaterialTheme.typography.bodyMedium.copy(color = colors.textPrimary),
                placeholder = {
                    Text(
                        text = if (draft.selectedSlashSkill != null) {
                            "输入 /${draft.selectedSlashSkill.command} 的补充要求（可选）..."
                        } else {
                            "向视频提问，输入 / 调出技能..."
                        },
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.textFaint,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                },
                shape = RoundedCornerShape(BiliScriptRadius.md),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedContainerColor = colors.surface2,
                    unfocusedContainerColor = colors.surface2,
                    disabledContainerColor = colors.surface3,
                    focusedBorderColor = colors.accent,
                    unfocusedBorderColor = colors.border,
                    cursorColor = colors.accent
                ),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                keyboardActions = KeyboardActions(
                    onSend = {
                        if (draft.hasPayload && !busy) onSend()
                    }
                )
            )

            if (busy && activeTaskRequestId != null) {
                Box(
                    contentAlignment = Alignment.Center,
                    modifier = Modifier
                        .sizeIn(minWidth = BiliScriptTouchMin, minHeight = BiliScriptTouchMin)
                        .clip(RoundedCornerShape(BiliScriptRadius.md))
                        .background(colors.dangerSoft)
                        .semantics {
                            contentDescription = "停止生成"
                            role = Role.Button
                            stateDescription = "处理中"
                        }
                        .clickable(role = Role.Button) { onCancelTask(activeTaskRequestId) }
                        .testTag("reader_chat_send")
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Stop,
                        contentDescription = null,
                        tint = colors.danger,
                        modifier = Modifier.size(20.dp)
                    )
                }
            } else {
                val canSend = draft.hasPayload && !busy
                val trueDisabled = !draft.hasPayload && !busy
                val containerColor = if (trueDisabled) colors.surface3 else colors.accent
                val iconTint = if (trueDisabled) colors.textFaint else colors.onAccent
                Box(
                    contentAlignment = Alignment.Center,
                    modifier = Modifier
                        .sizeIn(minWidth = BiliScriptTouchMin, minHeight = BiliScriptTouchMin)
                        .clip(RoundedCornerShape(BiliScriptRadius.md))
                        .background(containerColor)
                        .semantics {
                            contentDescription = "发送提问"
                            role = Role.Button
                            if (busy) stateDescription = "处理中"
                        }
                        .clickable(enabled = canSend, role = Role.Button, onClick = onSend)
                        .testTag("reader_chat_send")
                ) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Rounded.Send,
                        contentDescription = null,
                        tint = iconTint,
                        modifier = Modifier.size(20.dp)
                    )
                }
            }
        }
    }
}

@Composable
private fun ComposerControlPill(
    label: String,
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    active: Boolean,
    enabled: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    busy: Boolean = false
) {
    val colors = BiliScriptTheme.colors
    val interactive = enabled && !busy
    val trueDisabled = !enabled && !busy
    val bg = when {
        trueDisabled -> colors.surface3
        active -> colors.accentSoft
        else -> colors.surface2
    }
    val fg = when {
        trueDisabled -> colors.textFaint
        active -> colors.accent
        else -> colors.textSecondary
    }
    Row(
        modifier = modifier
            .heightIn(min = BiliScriptTouchMin)
            .clip(RoundedCornerShape(BiliScriptRadius.sm))
            .background(bg)
            .semantics { if (busy) stateDescription = "处理中" }
            .clickable(enabled = interactive, role = Role.Button, onClick = onClick)
            .padding(horizontal = BiliScriptSpacing.sm),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp)
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = fg,
            modifier = Modifier.size(16.dp)
        )
        Text(
            text = label,
            style = MaterialTheme.typography.labelMedium,
            color = fg,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
        Icon(
            imageVector = Icons.Rounded.ExpandMore,
            contentDescription = null,
            tint = fg,
            modifier = Modifier.size(15.dp)
        )
    }
}
