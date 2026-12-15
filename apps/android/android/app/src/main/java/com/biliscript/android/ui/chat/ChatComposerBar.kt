package com.biliscript.android.ui.chat

import android.graphics.BlurMaskFilter
import android.graphics.Paint as AndroidPaint
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearOutSlowInEasing
import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.rememberTransition
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.AttachFile
import androidx.compose.material.icons.outlined.AutoAwesome
import androidx.compose.material.icons.outlined.Image
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.ArrowUpward
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.ExpandMore
import androidx.compose.material.icons.rounded.Stop
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupPositionProvider
import androidx.compose.ui.window.PopupProperties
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
    modifier: Modifier = Modifier,
    autoFocus: Boolean = false,
    imeVisibleOverride: Boolean? = null,
    isVideoContext: Boolean = true
) {
    val colors = BiliScriptTheme.colors
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val focusRequester = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    var autoFocusConsumed by remember { mutableStateOf(false) }
    var inputFocused by remember { mutableStateOf(false) }

    LaunchedEffect(autoFocus) {
        if (autoFocus && !autoFocusConsumed) {
            autoFocusConsumed = true
            runCatching { focusRequester.requestFocus() }
            keyboard?.show()
        }
    }

    var manualSlashMenuOpen by remember { mutableStateOf(false) }
    var toolsMenuOpen by remember { mutableStateOf(false) }
    var modelMenuOpen by remember { mutableStateOf(false) }

    val leadingSlashQuery = remember(draft.text) { matchLeadingSlashQuery(draft.text) }
    val enabledSkills = remember(slashSkills, leadingSlashQuery, manualSlashMenuOpen) {
        filterEnabledSlashSkills(
            skills = slashSkills,
            query = if (manualSlashMenuOpen && leadingSlashQuery == null) null else leadingSlashQuery
        )
    }
    val hasEnabledSlashSkills = remember(slashSkills) {
        filterEnabledSlashSkills(slashSkills).isNotEmpty()
    }
    val showSlashMenu = (manualSlashMenuOpen || leadingSlashQuery != null) && enabledSkills.isNotEmpty()

    val effectiveProviderId = draft.overrideProviderId ?: defaultProviderId
    val effectiveModel = draft.overrideModel ?: defaultModel
    val activeModelChoice = remember(modelChoices, effectiveProviderId, effectiveModel) {
        modelChoices.firstOrNull { it.providerId == effectiveProviderId && it.model == effectiveModel }
            ?: modelChoices.firstOrNull { it.providerId == effectiveProviderId }
            ?: modelChoices.firstOrNull()
    }
    val activeModelLabel = activeModelChoice?.providerModelLabel
        ?: effectiveModel.substringAfterLast('/').ifBlank { "默认模型" }
    val effectiveThinking = draft.overrideThinkingLevel ?: defaultThinkingLevel
    val thinkingChipText = thinkingLevelChipLabel(effectiveThinking)
    val groupedModels = remember(modelChoices) {
        modelChoices.groupBy { it.providerName }
    }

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

    val cardRadius = if (colors.isEditorial) 20.dp else 24.dp
    val cardShape = RoundedCornerShape(cardRadius)
    val cardBorderColor = when {
        colors.isEditorial && inputFocused -> colors.accent
        colors.isEditorial -> colors.border
        inputFocused -> colors.accent.copy(alpha = if (colors.isDark) 0.42f else 0.30f)
        colors.isDark -> Color.White.copy(alpha = 0.10f)
        else -> Color(0xFF0F172A).copy(alpha = 0.08f)
    }

    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(
                start = BiliScriptSpacing.md,
                end = BiliScriptSpacing.md,
                top = BiliScriptSpacing.xs,
                bottom = 6.dp
            )
            .testTag("reader_chat_input_bar"),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.xs)
    ) {
        if (showQuickPrompts) {
            ChatQuickPromptsBar(
                busy = busy,
                onSendQuickPrompt = onSendQuickPrompt,
                imeVisibleOverride = imeVisibleOverride
            )
        }

        if (showSlashMenu) {
            Surface(
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("chat_slash_menu"),
                shape = RoundedCornerShape(18.dp),
                color = colors.elevated,
                border = BorderStroke(1.dp, colors.border),
                tonalElevation = 0.dp,
                shadowElevation = if (colors.isEditorial) 1.dp else 6.dp
            ) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = BiliScriptSpacing.md, vertical = BiliScriptSpacing.xs),
                    verticalArrangement = Arrangement.spacedBy(2.dp)
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            text = "/ 技能",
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
        }

        // Unified floating composer card matching web browser extension (.chat-input-card)
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .drawBehind {
                    if (!colors.isEditorial) {
                        val cornerPx = cardRadius.toPx()
                        drawIntoCanvas { canvas ->
                            if (!colors.isDark) {
                                val haloPaint = AndroidPaint().apply {
                                    isAntiAlias = true
                                    color = Color(0xFF006CD8)
                                        .copy(alpha = if (inputFocused) 0.14f else 0.065f)
                                        .toArgb()
                                    maskFilter = BlurMaskFilter(
                                        (if (inputFocused) 18.dp else 14.dp).toPx(),
                                        BlurMaskFilter.Blur.NORMAL
                                    )
                                }
                                canvas.nativeCanvas.drawRoundRect(
                                    0f,
                                    2.dp.toPx(),
                                    size.width,
                                    size.height + 2.dp.toPx(),
                                    cornerPx,
                                    cornerPx,
                                    haloPaint
                                )
                                val shadowPaint = AndroidPaint().apply {
                                    isAntiAlias = true
                                    color = Color(0xFF0F172A).copy(alpha = 0.055f).toArgb()
                                    maskFilter = BlurMaskFilter(8.dp.toPx(), BlurMaskFilter.Blur.NORMAL)
                                }
                                canvas.nativeCanvas.drawRoundRect(
                                    0f,
                                    3.dp.toPx(),
                                    size.width,
                                    size.height + 3.dp.toPx(),
                                    cornerPx,
                                    cornerPx,
                                    shadowPaint
                                )
                            } else {
                                val shadowPaint = AndroidPaint().apply {
                                    isAntiAlias = true
                                    color = (if (inputFocused) colors.accent.copy(alpha = 0.18f) else Color.Black.copy(alpha = 0.34f)).toArgb()
                                    maskFilter = BlurMaskFilter(12.dp.toPx(), BlurMaskFilter.Blur.NORMAL)
                                }
                                canvas.nativeCanvas.drawRoundRect(
                                    0f,
                                    3.dp.toPx(),
                                    size.width,
                                    size.height + 3.dp.toPx(),
                                    cornerPx,
                                    cornerPx,
                                    shadowPaint
                                )
                            }
                        }
                    }
                }
        ) {
            Surface(
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("chat_composer_card"),
                shape = cardShape,
                color = colors.card,
                border = BorderStroke(if (inputFocused && !colors.isEditorial) 1.2.dp else 1.dp, cardBorderColor),
                tonalElevation = 0.dp,
                shadowElevation = if (colors.isEditorial && !colors.isDark) 1.dp else 0.dp
            ) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(start = 10.dp, end = 10.dp, top = 12.dp, bottom = 4.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp)
                ) {
                    // Inner quote / slash skill / image / text attachment strips
                    if (draft.quote != null) {
                        ChatQuoteCapsule(
                            quote = draft.quote,
                            onDismiss = { onDraftChange(draft.copy(quote = null)) },
                            modifier = Modifier
                                .padding(horizontal = 6.dp)
                                .testTag("reader_chat_quote_banner")
                        )
                    }

                    if (draft.selectedSlashSkill != null) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 6.dp)
                                .testTag("chat_selected_slash_pill"),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Row(
                                modifier = Modifier
                                    .heightIn(min = 34.dp)
                                    .clip(RoundedCornerShape(BiliScriptRadius.pill))
                                    .background(colors.accentSoft)
                                    .padding(start = BiliScriptSpacing.md, end = 2.dp),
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
                                .padding(horizontal = 6.dp)
                                .testTag("chat_composer_images"),
                            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)
                        ) {
                            draft.images.forEach { img ->
                                Row(
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(BiliScriptRadius.md))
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
                                .padding(horizontal = 6.dp)
                                .testTag("chat_composer_files"),
                            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.xs)
                        ) {
                            draft.attachments.forEach { file ->
                                Row(
                                    modifier = Modifier
                                        .heightIn(min = BiliScriptTouchMin)
                                        .clip(RoundedCornerShape(BiliScriptRadius.md))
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

                    // Borderless multiline text editor
                    val placeholderText = when {
                        draft.selectedSlashSkill != null ->
                            "输入 /${draft.selectedSlashSkill.command} 的补充要求（可选）"
                        isVideoContext ->
                            "聊聊这个视频，/ 调用技能"
                        else ->
                            "输入问题，/ 调用技能"
                    }
                    BasicTextField(
                        value = draft.text,
                        onValueChange = { next -> onDraftChange(draft.copy(text = next)) },
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 32.dp)
                            .padding(horizontal = 6.dp)
                            .focusRequester(focusRequester)
                            .onFocusChanged { state ->
                                inputFocused = state.isFocused
                                if (state.isFocused && !autoFocus) onRequestFullSheet()
                            }
                            .testTag("reader_chat_input"),
                        maxLines = 6,
                        textStyle = MaterialTheme.typography.bodyLarge.copy(color = colors.textPrimary),
                        cursorBrush = SolidColor(colors.accent),
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                        keyboardActions = KeyboardActions(
                            onSend = {
                                if (draft.hasPayload && !busy) onSend()
                            }
                        ),
                        decorationBox = { innerTextField ->
                            Box(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(vertical = 2.dp),
                                contentAlignment = Alignment.CenterStart
                            ) {
                                if (draft.text.isEmpty()) {
                                    Text(
                                        text = placeholderText,
                                        style = MaterialTheme.typography.bodyLarge,
                                        color = colors.textFaint,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis
                                    )
                                }
                                innerTextField()
                            }
                        }
                    )

                    // Bottom toolbar row inside the composer card: [+]  ...  [Model Level v] [↑]
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp)
                    ) {
                        // Left circular '+' tools menu anchor
                        Box {
                            val hasActiveTools = draft.images.isNotEmpty() ||
                                draft.attachments.isNotEmpty() ||
                                draft.selectedSlashSkill != null ||
                                toolsMenuOpen
                            Box(
                                contentAlignment = Alignment.Center,
                                modifier = Modifier
                                    .sizeIn(minWidth = BiliScriptTouchMin, minHeight = BiliScriptTouchMin)
                                    .clip(CircleShape)
                                    .semantics {
                                        contentDescription = "添加附件与技能"
                                        role = Role.Button
                                        if (busy) stateDescription = "处理中"
                                    }
                                    .clickable(enabled = !busy, role = Role.Button) {
                                        toolsMenuOpen = true
                                    }
                                    .testTag("chat_tools_button")
                            ) {
                                Box(
                                    contentAlignment = Alignment.Center,
                                    modifier = Modifier
                                        .size(34.dp)
                                        .clip(CircleShape)
                                        .background(
                                            if (hasActiveTools) {
                                                colors.accent.copy(alpha = if (colors.isDark) 0.24f else 0.16f)
                                            } else {
                                                colors.accentSoft
                                            }
                                        )
                                ) {
                                    Icon(
                                        imageVector = Icons.Rounded.Add,
                                        contentDescription = null,
                                        tint = colors.accent,
                                        modifier = Modifier.size(19.dp)
                                    )
                                }
                            }

                            ChatFloatingMenu(
                                expanded = toolsMenuOpen,
                                onDismissRequest = { toolsMenuOpen = false },
                                cornerRadius = if (colors.isEditorial) 16.dp else 20.dp,
                                preferEndAligned = false,
                                verticalGap = 4.dp,
                                modifier = Modifier.widthIn(min = 196.dp)
                            ) {
                                DropdownMenuItem(
                                    leadingIcon = {
                                        Icon(
                                            imageVector = Icons.Outlined.Image,
                                            contentDescription = null,
                                            tint = if (draft.images.isNotEmpty()) colors.accent else colors.textSecondary,
                                            modifier = Modifier.size(18.dp)
                                        )
                                    },
                                    text = {
                                        Text(
                                            text = if (draft.images.isNotEmpty()) {
                                                "添加图片 (${draft.images.size}/${ImageWebpCompressor.IMAGE_MAX_COUNT})"
                                            } else {
                                                "添加图片"
                                            },
                                            style = MaterialTheme.typography.bodyMedium,
                                            color = colors.textPrimary
                                        )
                                    },
                                    enabled = draft.images.size < ImageWebpCompressor.IMAGE_MAX_COUNT && !busy,
                                    onClick = {
                                        toolsMenuOpen = false
                                        imagePickerLauncher.launch(
                                            PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)
                                        )
                                    },
                                    modifier = Modifier.testTag("chat_attach_image_button")
                                )
                                DropdownMenuItem(
                                    leadingIcon = {
                                        Icon(
                                            imageVector = Icons.Outlined.AttachFile,
                                            contentDescription = null,
                                            tint = if (draft.attachments.isNotEmpty()) colors.accent else colors.textSecondary,
                                            modifier = Modifier.size(18.dp)
                                        )
                                    },
                                    text = {
                                        Text(
                                            text = if (draft.attachments.isNotEmpty()) {
                                                "添加文件 (${draft.attachments.size}/${TextAttachmentLoader.TEXT_ATTACHMENT_MAX_COUNT})"
                                            } else {
                                                "添加文件"
                                            },
                                            style = MaterialTheme.typography.bodyMedium,
                                            color = colors.textPrimary
                                        )
                                    },
                                    enabled = draft.attachments.size < TextAttachmentLoader.TEXT_ATTACHMENT_MAX_COUNT && !busy,
                                    onClick = {
                                        toolsMenuOpen = false
                                        textFileLauncher.launch(arrayOf("text/*", "application/json", "application/xml", "*/*"))
                                    },
                                    modifier = Modifier.testTag("chat_attach_file_button")
                                )
                                DropdownMenuItem(
                                    leadingIcon = {
                                        Icon(
                                            imageVector = Icons.Outlined.AutoAwesome,
                                            contentDescription = null,
                                            tint = if (draft.selectedSlashSkill != null) colors.accent else colors.textSecondary,
                                            modifier = Modifier.size(18.dp)
                                        )
                                    },
                                    text = {
                                        Text(
                                            text = "调用技能",
                                            style = MaterialTheme.typography.bodyMedium,
                                            color = colors.textPrimary
                                        )
                                    },
                                    enabled = hasEnabledSlashSkills && !busy,
                                    onClick = {
                                        toolsMenuOpen = false
                                        manualSlashMenuOpen = !manualSlashMenuOpen
                                    },
                                    modifier = Modifier.testTag("chat_slash_button")
                                )
                            }
                        }

                        // Inline unified Model + Thinking chip pushed right next to Send button
                        Box(
                            modifier = Modifier.weight(1f),
                            contentAlignment = Alignment.CenterEnd
                        ) {
                            Box {
                                Row(
                                    modifier = Modifier
                                        .heightIn(min = BiliScriptTouchMin)
                                        .clip(CircleShape)
                                        .background(if (modelMenuOpen) colors.hoverFill else Color.Transparent)
                                        .semantics {
                                            contentDescription = "选择模型与思考强度"
                                            role = Role.Button
                                            if (busy) stateDescription = "处理中"
                                        }
                                        .clickable(enabled = !busy, role = Role.Button) {
                                            modelMenuOpen = true
                                        }
                                        .padding(horizontal = 8.dp)
                                        .testTag("chat_model_selector"),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(4.dp)
                                ) {
                                    Text(
                                        text = activeModelLabel,
                                        style = MaterialTheme.typography.bodySmall.copy(
                                            fontSize = 13.sp,
                                            fontWeight = FontWeight.Normal
                                        ),
                                        color = colors.textPrimary,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f, fill = false)
                                    )
                                    Text(
                                        text = thinkingChipText,
                                        style = MaterialTheme.typography.bodySmall.copy(
                                            fontSize = 13.sp,
                                            fontWeight = FontWeight.Normal
                                        ),
                                        color = if (draft.overrideThinkingLevel != null && draft.overrideThinkingLevel != defaultThinkingLevel) {
                                            colors.accent
                                        } else {
                                            colors.textSecondary
                                        },
                                        maxLines = 1
                                    )
                                    Icon(
                                        imageVector = Icons.Rounded.ExpandMore,
                                        contentDescription = null,
                                        tint = colors.textFaint,
                                        modifier = Modifier
                                            .size(16.dp)
                                            .rotate(if (modelMenuOpen) 180f else 0f)
                                    )
                                }

                                ChatFloatingMenu(
                                    expanded = modelMenuOpen,
                                    onDismissRequest = { modelMenuOpen = false },
                                    cornerRadius = if (colors.isEditorial) 16.dp else 20.dp,
                                    preferEndAligned = true,
                                    verticalGap = 4.dp,
                                    modifier = Modifier.widthIn(min = 252.dp, max = 304.dp)
                                ) {
                                    if (groupedModels.isEmpty()) {
                                        Box(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .padding(horizontal = 14.dp, vertical = 10.dp)
                                        ) {
                                            Text(
                                                text = "暂未配置可用模型",
                                                style = MaterialTheme.typography.bodySmall,
                                                color = colors.textFaint
                                            )
                                        }
                                    } else {
                                        groupedModels.forEach { (providerName, choices) ->
                                            Text(
                                                text = providerName,
                                                style = MaterialTheme.typography.labelSmall,
                                                color = colors.textFaint,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                                modifier = Modifier.padding(
                                                    start = 14.dp,
                                                    end = 14.dp,
                                                    top = 6.dp,
                                                    bottom = 2.dp
                                                )
                                            )
                                            choices.forEach { choice ->
                                                val isSelected = choice.providerId == effectiveProviderId &&
                                                    choice.model == effectiveModel
                                                DropdownMenuItem(
                                                    text = {
                                                        Row(
                                                            modifier = Modifier.fillMaxWidth(),
                                                            verticalAlignment = Alignment.CenterVertically,
                                                            horizontalArrangement = Arrangement.SpaceBetween
                                                        ) {
                                                            Text(
                                                                text = choice.shortLabel,
                                                                style = MaterialTheme.typography.bodyMedium.copy(
                                                                    fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Normal
                                                                ),
                                                                color = if (isSelected) colors.accent else colors.textPrimary,
                                                                maxLines = 1,
                                                                overflow = TextOverflow.Ellipsis,
                                                                modifier = Modifier.weight(1f)
                                                            )
                                                            if (isSelected) {
                                                                Icon(
                                                                    imageVector = Icons.Rounded.Check,
                                                                    contentDescription = null,
                                                                    tint = colors.accent,
                                                                    modifier = Modifier
                                                                        .padding(start = 8.dp)
                                                                        .size(16.dp)
                                                                )
                                                            }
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

                                    HorizontalDivider(
                                        color = colors.border,
                                        thickness = 1.dp,
                                        modifier = Modifier.padding(vertical = 4.dp)
                                    )

                                    // Thinking level selector footer inside the same model panel
                                    Column(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .padding(horizontal = 12.dp, vertical = 6.dp)
                                            .testTag("chat_thinking_panel_section"),
                                        verticalArrangement = Arrangement.spacedBy(8.dp)
                                    ) {
                                        Row(
                                            modifier = Modifier.fillMaxWidth(),
                                            horizontalArrangement = Arrangement.SpaceBetween,
                                            verticalAlignment = Alignment.CenterVertically
                                        ) {
                                            Text(
                                                text = "思考强度",
                                                style = MaterialTheme.typography.labelMedium,
                                                color = colors.textSecondary
                                            )
                                            Text(
                                                text = thinkingChipText,
                                                style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                                                color = colors.textPrimary
                                            )
                                        }
                                        Row(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .clip(RoundedCornerShape(BiliScriptRadius.pill))
                                                .background(colors.surface2)
                                                .padding(3.dp),
                                            horizontalArrangement = Arrangement.spacedBy(2.dp)
                                        ) {
                                            CHAT_THINKING_LEVEL_OPTIONS.forEach { option ->
                                                val isSelected = option.wireValue == effectiveThinking
                                                Box(
                                                    contentAlignment = Alignment.Center,
                                                    modifier = Modifier
                                                        .weight(1f)
                                                        .heightIn(min = 32.dp)
                                                        .clip(RoundedCornerShape(BiliScriptRadius.pill))
                                                        .background(
                                                            if (isSelected) colors.card else Color.Transparent
                                                        )
                                                        .clickable(role = Role.Button) {
                                                            modelMenuOpen = false
                                                            onDraftChange(draft.copy(overrideThinkingLevel = option.wireValue))
                                                        }
                                                        .padding(horizontal = 4.dp)
                                                        .testTag("chat_thinking_option_${option.wireValue}")
                                                ) {
                                                    Text(
                                                        text = option.label,
                                                        style = MaterialTheme.typography.labelMedium.copy(
                                                            fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Normal
                                                        ),
                                                        color = if (isSelected) colors.accent else colors.textSecondary,
                                                        maxLines = 1,
                                                        overflow = TextOverflow.Ellipsis
                                                    )
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }

                        // Right circular Send / Stop button matching web .chat-send-btn
                        if (busy && activeTaskRequestId != null) {
                            Box(
                                contentAlignment = Alignment.Center,
                                modifier = Modifier
                                    .sizeIn(minWidth = BiliScriptTouchMin, minHeight = BiliScriptTouchMin)
                                    .clip(CircleShape)
                                    .semantics {
                                        contentDescription = "停止生成"
                                        role = Role.Button
                                        stateDescription = "处理中"
                                    }
                                    .clickable(role = Role.Button) { onCancelTask(activeTaskRequestId) }
                                    .testTag("reader_chat_send")
                            ) {
                                Box(
                                    contentAlignment = Alignment.Center,
                                    modifier = Modifier
                                        .size(34.dp)
                                        .clip(CircleShape)
                                        .background(colors.dangerSoft)
                                ) {
                                    Icon(
                                        imageVector = Icons.Rounded.Stop,
                                        contentDescription = null,
                                        tint = colors.danger,
                                        modifier = Modifier.size(18.dp)
                                    )
                                }
                            }
                        } else {
                            val canSend = draft.hasPayload && !busy
                            val trueDisabled = !draft.hasPayload && !busy
                            val circleBg = if (trueDisabled) colors.surface2 else colors.accent
                            val iconTint = if (trueDisabled) colors.textFaint else colors.onAccent
                            Box(
                                contentAlignment = Alignment.Center,
                                modifier = Modifier
                                    .sizeIn(minWidth = BiliScriptTouchMin, minHeight = BiliScriptTouchMin)
                                    .clip(CircleShape)
                                    .semantics {
                                        contentDescription = "发送提问"
                                        role = Role.Button
                                        if (busy) stateDescription = "处理中"
                                    }
                                    .clickable(enabled = canSend, role = Role.Button, onClick = onSend)
                                    .testTag("reader_chat_send")
                            ) {
                                Box(
                                    contentAlignment = Alignment.Center,
                                    modifier = Modifier
                                        .size(34.dp)
                                        .clip(CircleShape)
                                        .background(circleBg)
                                ) {
                                    Icon(
                                        imageVector = Icons.Rounded.ArrowUpward,
                                        contentDescription = null,
                                        tint = iconTint,
                                        modifier = Modifier.size(18.dp)
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

private val FloatingMenuShadowPadHorizontal = 22.dp
private val FloatingMenuShadowPadTop = 22.dp
private val FloatingMenuShadowPadBottom = 26.dp

/**
 * Custom anchored floating menu that reserves unclipped canvas padding inside its
 * PopupWindow so a soft omnidirectional shadow renders evenly around all four edges
 * instead of Android's downward-only Material elevation spot shadow.
 */
@Composable
private fun ChatFloatingMenu(
    expanded: Boolean,
    onDismissRequest: () -> Unit,
    modifier: Modifier = Modifier,
    cornerRadius: Dp = 20.dp,
    preferEndAligned: Boolean = false,
    verticalGap: Dp = 4.dp,
    content: @Composable ColumnScope.() -> Unit
) {
    val expandedState = remember { MutableTransitionState(false) }
    expandedState.targetState = expanded
    if (!expandedState.currentState && !expandedState.targetState) return

    val colors = BiliScriptTheme.colors
    val density = LocalDensity.current
    val context = LocalContext.current
    val reducedMotion = remember(context) {
        runCatching {
            Settings.Global.getFloat(
                context.contentResolver,
                Settings.Global.ANIMATOR_DURATION_SCALE,
                1f
            ) <= 0.01f
        }.getOrDefault(false)
    }

    var transformOrigin by remember(preferEndAligned) {
        mutableStateOf(TransformOrigin(if (preferEndAligned) 0.88f else 0.12f, 0.92f))
    }

    val transition = rememberTransition(expandedState, label = "ChatFloatingMenu")
    val scale by transition.animateFloat(
        transitionSpec = {
            if (reducedMotion) {
                snap()
            } else if (false isTransitioningTo true) {
                tween(durationMillis = 130, easing = FastOutSlowInEasing)
            } else {
                tween(durationMillis = 75, easing = LinearOutSlowInEasing)
            }
        },
        label = "ChatFloatingMenuScale"
    ) { isExpanded ->
        if (isExpanded || reducedMotion) 1f else 0.94f
    }
    val alpha by transition.animateFloat(
        transitionSpec = {
            if (reducedMotion) {
                snap()
            } else if (false isTransitioningTo true) {
                tween(durationMillis = 100, easing = LinearOutSlowInEasing)
            } else {
                tween(durationMillis = 75, easing = LinearOutSlowInEasing)
            }
        },
        label = "ChatFloatingMenuAlpha"
    ) { isExpanded ->
        if (isExpanded) 1f else 0f
    }

    val shadowPadHPx = with(density) { FloatingMenuShadowPadHorizontal.roundToPx() }
    val shadowPadTopPx = with(density) { FloatingMenuShadowPadTop.roundToPx() }
    val shadowPadBottomPx = with(density) { FloatingMenuShadowPadBottom.roundToPx() }
    val verticalGapPx = with(density) { verticalGap.roundToPx() }

    val positionProvider = remember(
        shadowPadHPx,
        shadowPadTopPx,
        shadowPadBottomPx,
        verticalGapPx,
        preferEndAligned
    ) {
        object : PopupPositionProvider {
            override fun calculatePosition(
                anchorBounds: IntRect,
                windowSize: IntSize,
                layoutDirection: LayoutDirection,
                popupContentSize: IntSize
            ): IntOffset {
                val cardW = (popupContentSize.width - shadowPadHPx * 2).coerceAtLeast(0)
                val cardH = (popupContentSize.height - shadowPadTopPx - shadowPadBottomPx).coerceAtLeast(0)

                val minCardLeft = shadowPadHPx
                val maxCardLeft = (windowSize.width - cardW - shadowPadHPx).coerceAtLeast(minCardLeft)
                val alignEnd = if (layoutDirection == LayoutDirection.Rtl) !preferEndAligned else preferEndAligned
                val desiredCardLeft = if (alignEnd) {
                    anchorBounds.right - cardW
                } else {
                    anchorBounds.left
                }
                val cardLeft = desiredCardLeft.coerceIn(minCardLeft, maxCardLeft)

                val minCardTop = shadowPadTopPx
                val maxCardTop = (windowSize.height - cardH - shadowPadBottomPx).coerceAtLeast(minCardTop)
                val aboveCardTop = anchorBounds.top - verticalGapPx - cardH
                val belowCardTop = anchorBounds.bottom + verticalGapPx
                val placedAbove = aboveCardTop >= minCardTop || belowCardTop + cardH + shadowPadBottomPx > windowSize.height
                val cardTop = (if (placedAbove) aboveCardTop else belowCardTop).coerceIn(minCardTop, maxCardTop)

                val pivotX = if (alignEnd) 0.88f else 0.12f
                val pivotY = if (placedAbove) 0.92f else 0.08f
                val nextOrigin = TransformOrigin(pivotX, pivotY)
                if (transformOrigin != nextOrigin) {
                    transformOrigin = nextOrigin
                }

                val popupX = (cardLeft - shadowPadHPx).coerceIn(
                    0,
                    (windowSize.width - popupContentSize.width).coerceAtLeast(0)
                )
                val popupY = (cardTop - shadowPadTopPx).coerceIn(
                    0,
                    (windowSize.height - popupContentSize.height).coerceAtLeast(0)
                )
                return IntOffset(popupX, popupY)
            }
        }
    }

    val ambientColorArgb = when {
        colors.isDark && colors.isEditorial -> Color.Black.copy(alpha = 0.36f).toArgb()
        colors.isDark -> Color.Black.copy(alpha = 0.44f).toArgb()
        colors.isEditorial -> Color(0xFF141413).copy(alpha = 0.09f).toArgb()
        else -> Color(0xFF0F172A).copy(alpha = 0.13f).toArgb()
    }
    val contactColorArgb = when {
        colors.isDark && colors.isEditorial -> Color.Black.copy(alpha = 0.22f).toArgb()
        colors.isDark -> Color.Black.copy(alpha = 0.28f).toArgb()
        colors.isEditorial -> Color(0xFF141413).copy(alpha = 0.05f).toArgb()
        else -> Color(0xFF0F172A).copy(alpha = 0.08f).toArgb()
    }
    val ambientBlurPx = with(density) { (if (colors.isEditorial) 12.dp else 15.dp).toPx() }
    val contactBlurPx = with(density) { (if (colors.isEditorial) 5.dp else 6.dp).toPx() }
    val ambientSpreadPx = with(density) { (if (colors.isEditorial) 0.dp else 0.5.dp).toPx() }
    val contactOffsetYPx = with(density) { (if (colors.isEditorial) 1.5.dp else 2.dp).toPx() }
    val cornerPx = with(density) { cornerRadius.toPx() }

    val ambientPaint = remember(ambientColorArgb, ambientBlurPx) {
        AndroidPaint().apply {
            isAntiAlias = true
            color = ambientColorArgb
            maskFilter = BlurMaskFilter(ambientBlurPx, BlurMaskFilter.Blur.NORMAL)
        }
    }
    val contactPaint = remember(contactColorArgb, contactBlurPx) {
        AndroidPaint().apply {
            isAntiAlias = true
            color = contactColorArgb
            maskFilter = BlurMaskFilter(contactBlurPx, BlurMaskFilter.Blur.NORMAL)
        }
    }
    val cardBorder = when {
        colors.isEditorial -> BorderStroke(1.dp, colors.border)
        colors.isDark -> BorderStroke(1.dp, Color.White.copy(alpha = 0.10f))
        else -> BorderStroke(0.5.dp, Color(0xFF0F172A).copy(alpha = 0.06f))
    }

    Popup(
        popupPositionProvider = positionProvider,
        onDismissRequest = onDismissRequest,
        properties = PopupProperties(
            focusable = true,
            dismissOnBackPress = true,
            dismissOnClickOutside = true
        )
    ) {
        Box(
            modifier = Modifier
                .pointerInput(onDismissRequest) {
                    detectTapGestures { onDismissRequest() }
                }
                .graphicsLayer {
                    scaleX = scale
                    scaleY = scale
                    this.alpha = alpha
                    this.transformOrigin = transformOrigin
                }
                .padding(
                    start = FloatingMenuShadowPadHorizontal,
                    top = FloatingMenuShadowPadTop,
                    end = FloatingMenuShadowPadHorizontal,
                    bottom = FloatingMenuShadowPadBottom
                )
        ) {
            Box(
                modifier = Modifier
                    .drawBehind {
                        drawIntoCanvas { canvas ->
                            canvas.nativeCanvas.drawRoundRect(
                                -ambientSpreadPx,
                                -ambientSpreadPx,
                                size.width + ambientSpreadPx,
                                size.height + ambientSpreadPx,
                                cornerPx + ambientSpreadPx,
                                cornerPx + ambientSpreadPx,
                                ambientPaint
                            )
                            canvas.nativeCanvas.drawRoundRect(
                                0f,
                                contactOffsetYPx,
                                size.width,
                                size.height + contactOffsetYPx,
                                cornerPx,
                                cornerPx,
                                contactPaint
                            )
                        }
                    }
                    .pointerInput(Unit) {
                        detectTapGestures { /* Keep taps inside card from hitting outer shadow dismiss */ }
                    }
            ) {
                Surface(
                    shape = RoundedCornerShape(cornerRadius),
                    color = colors.elevated,
                    border = cardBorder,
                    tonalElevation = 0.dp,
                    shadowElevation = 0.dp
                ) {
                    Column(
                        modifier = modifier
                            .width(IntrinsicSize.Max)
                            .verticalScroll(rememberScrollState())
                            .padding(vertical = 8.dp),
                        content = content
                    )
                }
            }
        }
    }
}
