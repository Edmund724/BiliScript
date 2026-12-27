package com.biliscript.android.ui.chat

import android.graphics.BlurMaskFilter
import android.graphics.Paint as AndroidPaint
import android.view.KeyEvent
import android.widget.Toast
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
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.input.InputTransformation
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.TextFieldState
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
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupPositionProvider
import androidx.compose.ui.window.PopupProperties
import com.biliscript.android.R
import com.biliscript.android.model.ChatImageAttachment
import com.biliscript.android.model.ChatQuoteAttachment
import com.biliscript.android.model.ChatTextAttachment
import com.biliscript.android.model.ThinkingEntry
import com.biliscript.android.model.ThinkingView
import com.biliscript.android.ui.settings.ProviderLogo
import com.biliscript.android.ui.reader.LocalCompactVideoReader
import com.biliscript.android.ui.theme.biliSurfaceBorder
import com.biliscript.android.ui.theme.biliHorizontalScroll
import com.biliscript.android.ui.theme.biliVerticalScroll
import com.biliscript.android.ui.theme.rememberBiliHighContrastEnabled
import com.biliscript.android.ui.theme.rememberBiliReducedMotionEnabled
import com.biliscript.android.ui.theme.rememberBiliReducedTransparencyEnabled
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.IconControl
import com.biliscript.android.ui.theme.BiliTouchIconButton
import kotlinx.coroutines.launch

@Immutable
internal data class ChatComposerDraft(
    val text: String = "",
    val quote: ChatQuoteAttachment? = null,
    val images: List<ChatImageAttachment> = emptyList(),
    val attachments: List<ChatTextAttachment> = emptyList(),
    val overrideProviderId: String? = null,
    val overrideModel: String? = null
) {
    fun cleared() = copy(text = "", quote = null, images = emptyList(), attachments = emptyList())

    val hasPayload: Boolean
        get() = text.isNotBlank() ||
            quote != null ||
            images.isNotEmpty() ||
            attachments.isNotEmpty()
}

@Composable
private fun ThinkingOptions(thinking: ThinkingView, onSelect: (ThinkingEntry) -> Unit) {
    val colors = BiliScriptTheme.colors
    HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = BiliScriptSpacing.detail))
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.related)
            .testTag("chat_thinking_panel_section"),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text("思考强度", style = MaterialTheme.typography.labelMedium, color = colors.textSecondary)
            Text(thinking.label, style = BiliScriptTheme.typography.strongLabel, color = colors.textPrimary)
        }
        val entries = thinking.entries.filterNot { it.level == "inherit" }
        if (entries.isNotEmpty()) {
            FlowRow(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(colors.surface2, RoundedCornerShape(BiliScriptRadius.md))
                    .padding(BiliScriptSpacing.detail),
                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
            ) {
                entries.forEach { option ->
                    val selected = option.effective
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier
                            .weight(1f)
                            .widthIn(min = 40.dp)
                            .heightIn(min = 32.dp)
                            .clip(RoundedCornerShape(BiliScriptRadius.pill))
                            .background(if (selected) colors.card else Color.Transparent)
                            .selectable(selected, role = Role.RadioButton) { onSelect(option) }
                            .padding(horizontal = BiliScriptSpacing.detail)
                            .testTag("chat_thinking_option_${option.level}")
                    ) {
                        Text(
                            text = option.label,
                            style = BiliScriptTheme.typography.compactOption(selected),
                            color = if (selected) colors.accent else colors.textSecondary
                        )
                    }
                }
            }
        }
        thinking.hint?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = colors.textSecondary) }
    }
}

@Composable
internal fun ChatComposerBar(
    voice: ChatDictation?,
    imeVisible: Boolean,
    editor: TextFieldState,
    steerByDefault: Boolean?,
    attachmentLoader: TextAttachmentLoader?,
    draft: ChatComposerDraft,
    sendOnEnter: Boolean,
    onDraftChange: (ChatComposerDraft) -> Unit,
    busy: Boolean,
    activeTaskRequestId: String?,
    modelPicker: ChatModelPicker,
    onThinkingLevelChange: (String) -> Unit,
    onSend: (steer: Boolean?) -> Unit,
    onCancelTask: (String) -> Unit,
    onAttachmentError: (String) -> Unit,
    onPreviewImage: (ChatImageAttachment) -> Unit,
    onPreviewTextAttachment: (ChatTextAttachment) -> Unit,
    onRequestFullSheet: () -> Unit,
    compactionTarget: ChatCompactionTarget? = null,
    modifier: Modifier = Modifier,
    autoFocus: Boolean = false,
    isVideoContext: Boolean = true,
    onModelSelect: ((ChatModelChoice) -> Unit)? = null
) {
    val colors = BiliScriptTheme.colors
    val context = LocalContext.current
    val showFollowUps = steerByDefault != null && draft.hasPayload
    val compactReader = LocalCompactVideoReader.current
    val scope = rememberCoroutineScope()
    val focusRequester = remember { FocusRequester() }
    val haptic = LocalHapticFeedback.current
    val keyboard = LocalSoftwareKeyboardController.current
    var autoFocusConsumed by remember { mutableStateOf(false) }

    LaunchedEffect(autoFocus) {
        if (autoFocus && !autoFocusConsumed) {
            autoFocusConsumed = true
            if (focusRequester.requestFocus()) keyboard?.show()
        }
    }

    var toolsMenuOpen by remember { mutableStateOf(false) }
    var modelMenuOpen by remember { mutableStateOf(false) }

    val activeModelChoice = modelPicker.active
    var compactingWith by remember(compactionTarget) { mutableStateOf<ChatModelChoice?>(null) }
    var canCompact by remember(compactionTarget, toolsMenuOpen) { mutableStateOf(false) }
    LaunchedEffect(compactionTarget, toolsMenuOpen, activeTaskRequestId, compactingWith) {
        canCompact = toolsMenuOpen && activeTaskRequestId == null && compactingWith == null &&
            compactionTarget?.available() == true
    }
    LaunchedEffect(compactionTarget, compactingWith) {
        val choice = compactingWith ?: return@LaunchedEffect
        val message = compactionTarget?.compact(choice) ?: return@LaunchedEffect
        compactingWith = null
        Toast.makeText(context, message, Toast.LENGTH_SHORT).show()
    }
    val thinking = modelPicker.thinking
    val showThinking = !showFollowUps && (!compactReader || (modelPicker.overridesThinking &&
        thinking?.entries?.none { it.effective && it.level == "default" } == true))
    val groupedModels = remember(modelPicker.choices) {
        modelPicker.choices.groupBy { it.providerName }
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
            val result = attachmentLoader?.loadFromUris(context, uris, draft.attachments) ?: return@launch
            if (result.added.isNotEmpty()) {
                onDraftChange(draft.copy(attachments = draft.attachments + result.added))
            }
            result.errorMessage?.let(onAttachmentError)
        }
    }

    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(
                start = BiliScriptTheme.pageGutter,
                end = BiliScriptTheme.pageGutter,
                top = BiliScriptSpacing.detail,
                bottom = BiliScriptSpacing.related
            )
            .testTag("reader_chat_input_bar"),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
    ) {
        Surface(
            modifier = Modifier
                .fillMaxWidth()
                .testTag("chat_composer_card"),
            shape = RoundedCornerShape(if (colors.isEditorial) 18.dp else 24.dp),
            border = if (colors.canvas == colors.card) biliSurfaceBorder(colors) else null,
            color = if (colors.isDark) colors.elevated else colors.card
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(
                        start = BiliScriptSpacing.item,
                        end = BiliScriptSpacing.item,
                        top = BiliScriptSpacing.item,
                        bottom = BiliScriptSpacing.detail
                    ),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
            ) {
                if (compactingWith != null) {
                    Text(
                        text = "正在压缩对话…",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.textSecondary,
                        modifier = Modifier.testTag("chat_compacting")
                    )
                }
                if (draft.quote != null) {
                    ChatQuoteCapsule(
                        quote = draft.quote,
                        onDismiss = { onDraftChange(draft.copy(quote = null)) },
                        modifier = Modifier
                            .padding(horizontal = BiliScriptSpacing.detail)
                            .testTag("reader_chat_quote_banner")
                    )
                }

                if (draft.images.isNotEmpty()) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .biliHorizontalScroll()
                            .padding(horizontal = BiliScriptSpacing.detail)
                            .testTag("chat_composer_images"),
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                    ) {
                        draft.images.forEach { img ->
                            Row(
                                modifier = Modifier
                                    .clip(RoundedCornerShape(BiliScriptRadius.md))
                                    .background(colors.surface2)
                                    .padding(start = BiliScriptSpacing.detail, top = BiliScriptSpacing.detail, bottom = BiliScriptSpacing.detail)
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
                                        painter = painterResource(R.drawable.ms_close),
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
                            .biliHorizontalScroll()
                            .padding(horizontal = BiliScriptSpacing.detail)
                            .testTag("chat_composer_files"),
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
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
                                        painter = painterResource(R.drawable.ms_close),
                                        contentDescription = null,
                                        modifier = Modifier.size(16.dp)
                                    )
                                }
                            }
                        }
                    }
                }

                val empty = editor.text.isEmpty()
                val dictating = voice?.active == true
                val holdEnabled = voice != null && empty && !imeVisible
                val placeholderText = when {
                    voice?.promptAgain == true && imeVisible -> "请再次点麦克风说话"
                    voice?.promptAgain == true -> "请再次按住输入框说话"
                    holdEnabled -> "可按住 转文字"
                    isVideoContext -> "问问这个视频"
                    else -> "输入问题"
                }
                fun startByTap() {
                    voice?.start(byTap = true) { haptic.performHapticFeedback(HapticFeedbackType.Confirm) }
                }

                val sendKeys = ChatSendKeys(sendOnEnter) { onSend(steerByDefault) }
                Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterStart) {
                    // 保留同一个编辑器和输入连接，点按录音时键盘才不会收起。
                    Row(
                        modifier = if (dictating) Modifier.alpha(0f).clearAndSetSemantics {} else Modifier,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        BasicTextField(
                            state = editor,
                            inputTransformation = InputTransformation {
                                if (voice?.active == true) revertAllChanges()
                            },
                            modifier = Modifier
                                .weight(1f)
                                .heightIn(min = BiliScriptTouchMin)
                                .padding(horizontal = BiliScriptSpacing.detail)
                                .focusRequester(focusRequester)
                                .onPreviewKeyEvent {
                                    val key = it.nativeKeyEvent
                                    if (!showFollowUps ||
                                        (key.keyCode != KeyEvent.KEYCODE_ENTER && key.keyCode != KeyEvent.KEYCODE_NUMPAD_ENTER) ||
                                        !(key.hasModifiers(KeyEvent.META_CTRL_ON or KeyEvent.META_SHIFT_ON) ||
                                            key.hasModifiers(KeyEvent.META_META_ON or KeyEvent.META_SHIFT_ON))
                                    ) return@onPreviewKeyEvent false
                                    if (key.action == KeyEvent.ACTION_DOWN && key.repeatCount == 0) {
                                        onSend(!steerByDefault)
                                    }
                                    true
                                }
                                .then(sendKeys.modifier)
                                .onFocusChanged { state ->
                                    if (state.isFocused && !autoFocus) onRequestFullSheet()
                                }
                                .semantics {
                                    if (holdEnabled) {
                                        customActions = listOf(CustomAccessibilityAction("开始录音") {
                                            startByTap()
                                            true
                                        })
                                    }
                                }
                                .testTag("reader_chat_input"),
                            lineLimits = TextFieldLineLimits.MultiLine(maxHeightInLines = 6),
                            textStyle = MaterialTheme.typography.bodyLarge.copy(color = colors.textPrimary),
                            cursorBrush = SolidColor(colors.accent),
                            keyboardOptions = sendKeys.options,
                            onKeyboardAction = sendKeys.handler,
                            decorator = { innerTextField ->
                                Box(
                                    modifier = Modifier.fillMaxWidth().padding(vertical = BiliScriptSpacing.detail),
                                    contentAlignment = Alignment.CenterStart
                                ) {
                                    if (empty && !dictating) {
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
                        if (voice != null && empty && imeVisible && !dictating) {
                            BiliTouchIconButton(
                                contentDescription = "开始录音",
                                tint = colors.textSecondary,
                                modifier = Modifier.testTag("chat_dictation_toggle"),
                                onClick = ::startByTap
                            ) {
                                Icon(painterResource(R.drawable.ms_mic), contentDescription = null, modifier = Modifier.size(21.dp))
                            }
                        }
                    }
                    if (voice != null && (holdEnabled || dictating)) {
                        Box(Modifier.matchParentSize().dictationGestures(voice, haptic) {
                            focusRequester.requestFocus()
                            keyboard?.show()
                        })
                        if (dictating) DictationControls(voice)
                    }
                }

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                ) {
                    // Left circular '+' tools menu anchor
                    Box {
                        val hasActiveTools = draft.images.isNotEmpty() || draft.attachments.isNotEmpty()
                        val toolsEnabled = !busy || compactReader
                        IconControl(
                            label = "对话工具",
                            interactive = toolsEnabled,
                            modifier = Modifier
                                .sizeIn(minWidth = BiliScriptTouchMin, minHeight = BiliScriptTouchMin)
                                .clip(CircleShape)
                                .semantics {
                                    contentDescription = "对话工具"
                                    role = Role.Button
                                    if (!toolsEnabled) stateDescription = "处理中"
                                }
                                .clickable(enabled = toolsEnabled, role = Role.Button) {
                                    toolsMenuOpen = true
                                }
                                .testTag("chat_tools_button")
                        ) {
                            Box(
                                contentAlignment = Alignment.Center,
                                modifier = Modifier
                                    .size(34.dp)
                                    .clip(CircleShape)
                                    .background(if (toolsMenuOpen) colors.hoverFill else Color.Transparent)
                            ) {
                                Icon(
                                    painter = painterResource(R.drawable.ms_add),
                                    contentDescription = null,
                                    tint = when {
                                        hasActiveTools -> colors.accent
                                        toolsMenuOpen -> colors.textPrimary
                                        else -> colors.textSecondary
                                    },
                                    modifier = Modifier.size(19.dp)
                                )
                            }
                        }

                        ChatFloatingMenu(
                            expanded = toolsMenuOpen,
                            onDismissRequest = { toolsMenuOpen = false },
                            cornerRadius = if (colors.isEditorial) 16.dp else 20.dp,
                            preferEndAligned = false,
                            modifier = Modifier.widthIn(min = 196.dp)
                        ) {
                            DropdownMenuItem(
                                leadingIcon = {
                                    Icon(
                                        painter = painterResource(R.drawable.ms_image),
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
                                        painter = painterResource(R.drawable.ms_attach_file),
                                        contentDescription = null,
                                        tint = if (draft.attachments.isNotEmpty()) colors.accent else colors.textSecondary,
                                        modifier = Modifier.size(18.dp)
                                    )
                                },
                                text = {
                                    Text(
                                        text = if (attachmentLoader != null && draft.attachments.isNotEmpty()) {
                                            "添加文件 (${draft.attachments.size}/${attachmentLoader.maxCount})"
                                        } else {
                                            "添加文件"
                                        },
                                        style = MaterialTheme.typography.bodyMedium,
                                        color = colors.textPrimary
                                    )
                                },
                                enabled = attachmentLoader != null && draft.attachments.size < attachmentLoader.maxCount && !busy,
                                onClick = {
                                    toolsMenuOpen = false
                                    textFileLauncher.launch(arrayOf("text/*", "application/json", "application/xml", "*/*"))
                                },
                                modifier = Modifier.testTag("chat_attach_file_button")
                            )
                            if (compactReader) AutoReadMenuItem()
                            if (compactionTarget != null) {
                                HorizontalDivider(color = colors.border)
                                DropdownMenuItem(
                                    leadingIcon = {
                                        Icon(
                                            painterResource(R.drawable.ms_close_fullscreen),
                                            contentDescription = null,
                                            modifier = Modifier.size(18.dp)
                                        )
                                    },
                                    text = { Text("压缩对话", style = MaterialTheme.typography.bodyMedium) },
                                    enabled = !busy && activeTaskRequestId == null && canCompact && activeModelChoice != null,
                                    onClick = {
                                        toolsMenuOpen = false
                                        compactingWith = activeModelChoice
                                    },
                                    modifier = Modifier.testTag("chat_compact_button")
                                )
                            }
                        }
                    }

                    Box(
                        modifier = Modifier.weight(1f),
                        contentAlignment = if (compactReader) Alignment.CenterStart else Alignment.CenterEnd
                    ) {
                        Box {
                            Row(
                                modifier = Modifier
                                    .heightIn(min = BiliScriptTouchMin)
                                    .clip(CircleShape)
                                    .semantics {
                                        contentDescription = "选择模型与思考强度"
                                        role = Role.Button
                                        if (busy) stateDescription = "处理中"
                                    }
                                    .clickable(enabled = !busy, role = Role.Button) {
                                        modelMenuOpen = true
                                    }
                                    .testTag("chat_model_selector")
                                    .padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.detail),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                            ) {
                                if (activeModelChoice != null) {
                                    ProviderLogo(
                                        presetId = activeModelChoice.provider.presetId.ifBlank {
                                            activeModelChoice.provider.id
                                        },
                                        boxSize = 20.dp,
                                        markSize = 18.dp
                                    )
                                }
                                Text(
                                    text = activeModelChoice?.shortLabel ?: modelPicker.emptyLabel,
                                    style = MaterialTheme.typography.labelMedium,
                                    color = colors.textPrimary,
                                    maxLines = 1,
                                    overflow = TextOverflow.StartEllipsis,
                                    modifier = Modifier.weight(1f, fill = false)
                                )
                                if (thinking != null && showThinking) {
                                    Text(
                                        text = "·",
                                        style = MaterialTheme.typography.labelMedium,
                                        color = colors.textFaint
                                    )
                                    Text(
                                        text = thinking.label,
                                        style = MaterialTheme.typography.labelMedium,
                                        color = if (modelPicker.overridesThinking) colors.tintedAccentText else colors.textSecondary,
                                        maxLines = 1
                                    )
                                }
                                Icon(
                                    painter = painterResource(R.drawable.ms_expand_more),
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
                                modifier = Modifier.widthIn(min = 252.dp, max = 304.dp)
                            ) {
                                if (groupedModels.isEmpty()) {
                                    Box(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .padding(horizontal = BiliScriptSpacing.group, vertical = BiliScriptSpacing.item)
                                    ) {
                                        Text(
                                            text = "暂未配置可用模型",
                                            style = MaterialTheme.typography.bodySmall,
                                            color = colors.textFaint
                                        )
                                    }
                                } else {
                                    groupedModels.forEach { (providerName, providerChoices) ->
                                        Row(
                                            modifier = Modifier.padding(
                                                start = BiliScriptSpacing.group,
                                                end = BiliScriptSpacing.group,
                                                top = BiliScriptSpacing.related,
                                                bottom = BiliScriptSpacing.detail
                                            ),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                                        ) {
                                            providerChoices.firstOrNull()?.let { choice ->
                                                ProviderLogo(
                                                    presetId = choice.provider.presetId.ifBlank {
                                                        choice.provider.id
                                                    },
                                                    boxSize = 16.dp,
                                                    markSize = 14.dp
                                                )
                                            }
                                            Text(
                                                text = providerName,
                                                style = MaterialTheme.typography.labelSmall,
                                                color = colors.textFaint,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                                modifier = Modifier.weight(1f)
                                            )
                                        }
                                        providerChoices.forEach { choice ->
                                            val isSelected = choice == activeModelChoice
                                            DropdownMenuItem(
                                                text = {
                                                    Row(
                                                        modifier = Modifier.fillMaxWidth(),
                                                        verticalAlignment = Alignment.CenterVertically,
                                                        horizontalArrangement = Arrangement.SpaceBetween
                                                    ) {
                                                        Text(
                                                            text = choice.shortLabel,
                                                            style = BiliScriptTheme.typography.option(false),
                                                            color = colors.textPrimary,
                                                            maxLines = 1,
                                                            overflow = TextOverflow.StartEllipsis,
                                                            modifier = Modifier.weight(1f)
                                                        )
                                                        if (isSelected) {
                                                            Icon(
                                                                painter = painterResource(R.drawable.ms_check),
                                                                contentDescription = null,
                                                                tint = colors.accent,
                                                                modifier = Modifier
                                                                    .padding(start = BiliScriptSpacing.related)
                                                                    .size(16.dp)
                                                            )
                                                        }
                                                    }
                                                },
                                                onClick = {
                                                    modelMenuOpen = false
                                                    if (onModelSelect != null) {
                                                        onModelSelect(choice)
                                                    } else {
                                                        onDraftChange(
                                                            draft.copy(
                                                                overrideProviderId = choice.providerId,
                                                                overrideModel = choice.model
                                                            )
                                                        )
                                                    }
                                                },
                                                modifier = Modifier
                                                    .semantics { selected = isSelected }
                                                    .testTag("chat_model_option_${choice.model}")
                                            )
                                        }
                                    }
                                }

                                if (thinking != null) {
                                    ThinkingOptions(thinking) { option ->
                                        modelMenuOpen = false
                                        if (option.writesPreference) onThinkingLevelChange(option.level)
                                    }
                                }
                            }
                        }
                    }

                    if (activeTaskRequestId != null) {
                        IconControl(
                            label = "停止生成",
                            interactive = true,
                            modifier = Modifier
                                .sizeIn(minWidth = BiliScriptTouchMin, minHeight = BiliScriptTouchMin)
                                .clip(CircleShape)
                                .semantics {
                                    contentDescription = "停止生成"
                                    role = Role.Button
                                    stateDescription = "处理中"
                                }
                                .clickable(role = Role.Button) { onCancelTask(activeTaskRequestId) }
                                .testTag(if (showFollowUps) "reader_chat_stop" else "reader_chat_send")
                        ) {
                            Box(
                                contentAlignment = Alignment.Center,
                                modifier = Modifier
                                    .size(34.dp)
                                    .clip(CircleShape)
                                    .background(colors.dangerSoft)
                            ) {
                                Icon(
                                    painter = painterResource(R.drawable.ms_stop),
                                    contentDescription = null,
                                    tint = colors.danger,
                                    modifier = Modifier.size(18.dp)
                                )
                            }
                        }
                    }
                    if (showFollowUps) {
                        BiliTouchIconButton(
                            onClick = { onSend(!steerByDefault) },
                            contentDescription = if (steerByDefault) "排队" else "立即发送",
                            tint = colors.textSecondary,
                            modifier = Modifier.testTag("reader_chat_send_opposite")
                        ) {
                            Icon(
                                painterResource(if (steerByDefault) R.drawable.ms_schedule else R.drawable.ms_arrow_upward),
                                contentDescription = null,
                                modifier = Modifier.size(18.dp)
                            )
                        }
                    }
                    if (activeTaskRequestId == null || showFollowUps) {
                        val queue = steerByDefault == false
                        val label = when {
                            queue -> "排队"
                            showFollowUps -> "立即发送"
                            else -> "发送提问"
                        }
                        val canSend = draft.hasPayload && !busy
                        val trueDisabled = !draft.hasPayload && !busy
                        val circleBg = if (trueDisabled) colors.surface2 else colors.accent
                        val iconTint = if (trueDisabled) colors.textFaint else colors.onAccent
                        IconControl(
                            label = label,
                            interactive = canSend,
                            modifier = Modifier
                                .sizeIn(minWidth = BiliScriptTouchMin, minHeight = BiliScriptTouchMin)
                                .clip(CircleShape)
                                .semantics {
                                    contentDescription = label
                                    role = Role.Button
                                    if (busy) stateDescription = "处理中"
                                }
                                .clickable(enabled = canSend, role = Role.Button) { onSend(steerByDefault) }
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
                                    painter = painterResource(if (queue) R.drawable.ms_schedule else R.drawable.ms_arrow_upward),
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

private val FloatingMenuShadowPadHorizontal = 22.dp
private val FloatingMenuShadowPadTop = 22.dp
private val FloatingMenuShadowPadBottom = 26.dp

/**
 * Custom anchored floating menu that reserves unclipped canvas padding inside its
 * PopupWindow so a soft omnidirectional shadow renders evenly around all four edges
 * instead of Android's downward-only Material elevation spot shadow.
 */
@Composable
internal fun ChatFloatingMenu(
    expanded: Boolean,
    onDismissRequest: () -> Unit,
    modifier: Modifier = Modifier,
    cornerRadius: Dp = 20.dp,
    preferEndAligned: Boolean = false,
    verticalGap: Dp = BiliScriptSpacing.detail,
    content: @Composable ColumnScope.() -> Unit
) {
    val expandedState = remember { MutableTransitionState(false) }
    expandedState.targetState = expanded
    if (!expandedState.currentState && !expandedState.targetState) return

    val colors = BiliScriptTheme.colors
    val density = LocalDensity.current
    val reducedMotion = rememberBiliReducedMotionEnabled()
    val highContrast = rememberBiliHighContrastEnabled()
    val glass = !colors.isEditorial && !highContrast && !rememberBiliReducedTransparencyEnabled()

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
        highContrast -> BorderStroke(1.dp, colors.textPrimary)
        !glass -> BorderStroke(1.dp, colors.border)
        else -> BorderStroke(
            1.dp,
            Brush.verticalGradient(
                listOf(Color.White.copy(alpha = if (colors.isDark) 0.16f else 0.80f), colors.pillTrackBorder)
            )
        )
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
                        if (highContrast) return@drawBehind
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
                    color = if (glass) colors.elevated.copy(alpha = 0.96f) else colors.elevated,
                    border = cardBorder,
                    tonalElevation = 0.dp,
                    shadowElevation = 0.dp
                ) {
                    Column(
                        modifier = modifier
                            .width(IntrinsicSize.Max)
                            .biliVerticalScroll(compact = true)
                            .padding(vertical = BiliScriptSpacing.related),
                        content = content
                    )
                }
            }
        }
    }
}
