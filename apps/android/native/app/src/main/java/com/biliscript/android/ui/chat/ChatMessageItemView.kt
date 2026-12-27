package com.biliscript.android.ui.chat

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import androidx.annotation.DrawableRes
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.text.selection.rememberSelectionState
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupProperties
import androidx.compose.ui.window.PopupPositionProvider
import com.biliscript.android.R
import com.biliscript.android.model.ChatImageAttachment
import com.biliscript.android.model.ChatMessageRecord
import com.biliscript.android.model.ChatSearchSourceItem
import com.biliscript.android.model.ChatQuoteAttachment
import com.biliscript.android.model.ChatTextAttachment
import com.biliscript.android.model.stripMarkdownToPlainText
import com.biliscript.android.ui.markdown.MarkdownView
import com.biliscript.android.ui.reader.LocalCompactVideoReader
import com.biliscript.android.ui.theme.biliHorizontalScroll
import com.biliscript.android.ui.theme.biliSurfaceBorder
import com.biliscript.android.ui.theme.biliSurfaceShadow
import com.biliscript.android.ui.theme.biliVerticalScroll
import com.biliscript.android.ui.theme.BiliPrimaryButton
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.BiliSecondaryButton
import com.biliscript.android.ui.theme.BiliStatusDot
import com.biliscript.android.ui.theme.biliFormFieldColors
import com.biliscript.android.ui.theme.multilineInputRadius
import com.biliscript.android.ui.theme.BiliStatusTone
import com.biliscript.android.ui.theme.BiliTouchIconButton
import com.biliscript.android.ui.theme.codeTextStyle
import com.biliscript.android.ui.theme.tabularNumberStyle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

@Composable
internal fun ChatUserMessageView(
    message: ChatMessageRecord,
    busy: Boolean,
    sendOnEnter: Boolean,
    onEditAndResend: (ChatMessageRecord, String) -> Unit,
    onPreviewImage: (ChatImageAttachment) -> Unit,
    onPreviewTextAttachment: (ChatTextAttachment) -> Unit,
    onRequestFullSheet: () -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    val context = LocalContext.current
    var editing by remember(message.id) { mutableStateOf(false) }
    var editDraft by remember(message.id) { mutableStateOf(message.displayUserText()) }
    var menuOpen by remember(message.id) { mutableStateOf(false) }
    var showSelection by remember(message.id) { mutableStateOf(false) }
    val displayText = remember(message) { message.displayUserText() }
    val hasText = displayText.isNotBlank()

    if (showSelection) {
        UserSelectionDialog(
            text = displayText,
            onDismiss = { showSelection = false }
        )
    }

    BoxWithConstraints(
        modifier = modifier
            .fillMaxWidth()
            .testTag("chat_user_msg_${message.id}")
    ) {
        val bubbleMaxWidth = (maxWidth * 0.88f).coerceAtLeast(220.dp)
        Column(
            modifier = Modifier.fillMaxWidth(),
            horizontalAlignment = Alignment.End,
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
        ) {
            if (message.images.isNotEmpty()) {
                Row(
                    modifier = Modifier
                        .widthIn(max = bubbleMaxWidth)
                        .biliHorizontalScroll()
                        .testTag("chat_msg_images_${message.id}"),
                    horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                ) {
                    message.images.forEach { image ->
                        ChatImageThumbnail(
                            image = image,
                            onClick = { onPreviewImage(image) },
                            modifier = Modifier.testTag("chat_msg_image_${image.id}")
                        )
                    }
                }
            }

            if (message.attachments.isNotEmpty()) {
                Row(
                    modifier = Modifier
                        .widthIn(max = bubbleMaxWidth)
                        .biliHorizontalScroll()
                        .testTag("chat_msg_files_${message.id}"),
                    horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                ) {
                    message.attachments.forEach { file ->
                        ChatTextAttachmentPill(
                            attachment = file,
                            onClick = { onPreviewTextAttachment(file) },
                            modifier = Modifier.testTag("chat_msg_file_${file.id}")
                        )
                    }
                }
            }

            val bubbleRadius = if (colors.isEditorial) 18.dp else 20.dp
            val bubbleShape = RoundedCornerShape(bubbleRadius)

            Surface(
                modifier = if (editing) Modifier.fillMaxWidth() else Modifier
                    .widthIn(max = bubbleMaxWidth)
                    .heightIn(min = BiliScriptTouchMin)
                    .clip(bubbleShape)
                    .combinedClickable(
                        role = Role.Button,
                        onLongClickLabel = "提问操作",
                        onLongClick = { menuOpen = true },
                        onClick = {}
                    )
                    .testTag("chat_msg_user_menu_${message.id}"),
                shape = bubbleShape,
                color = colors.surface2,
                border = null,
                tonalElevation = 0.dp,
                shadowElevation = 0.dp
            ) {
                Column(
                    modifier = Modifier.padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.related),
                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related, Alignment.CenterVertically)
                ) {
                    if (message.quote != null) {
                        ChatQuoteCapsule(
                            quote = message.quote,
                            modifier = Modifier.testTag("chat_msg_quote_${message.id}")
                        )
                    }

                    if (editing) {
                        val canSubmit = editDraft.isNotBlank() || message.images.isNotEmpty() || message.attachments.isNotEmpty()
                        fun submitEdit() {
                            if (!canSubmit || busy) return
                            editing = false
                            onEditAndResend(message, editDraft.trim())
                        }
                        val sendKeys = ChatSendKeys(sendOnEnter, ::submitEdit)
                        OutlinedTextField(
                            value = editDraft,
                            onValueChange = { editDraft = it },
                            modifier = Modifier
                                .fillMaxWidth()
                                .then(sendKeys.modifier)
                                .testTag("chat_msg_edit_input_${message.id}"),
                            keyboardOptions = sendKeys.options,
                            keyboardActions = sendKeys.actions,
                            maxLines = 6,
                            textStyle = MaterialTheme.typography.bodyMedium.copy(color = colors.textPrimary),
                            shape = RoundedCornerShape(colors.multilineInputRadius),
                            colors = biliFormFieldColors(containerColor = colors.card)
                        )
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related, Alignment.End),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            BiliSecondaryButton(
                                text = "取消",
                                onClick = { editing = false },
                                modifier = Modifier.testTag("chat_msg_edit_cancel_${message.id}")
                            )
                            BiliPrimaryButton(
                                text = "保存并重发",
                                enabled = canSubmit,
                                busy = busy,
                                onClick = ::submitEdit,
                                modifier = Modifier.testTag("chat_msg_edit_submit_${message.id}")
                            )
                        }
                    } else if (displayText.isNotBlank()) {
                        Text(
                            text = displayText,
                            style = MaterialTheme.typography.bodyLarge,
                            color = colors.textPrimary
                        )
                    }
                }
            }

            ChatFloatingMenu(
                expanded = menuOpen,
                preferEndAligned = true,
                onDismissRequest = { menuOpen = false }
            ) {
                DropdownMenuItem(
                    text = { Text("复制", color = if (hasText) colors.textPrimary else colors.textFaint) },
                    leadingIcon = {
                        Icon(
                            painterResource(R.drawable.ms_content_copy),
                            null,
                            tint = if (hasText) colors.textSecondary else colors.textFaint
                        )
                    },
                    enabled = hasText,
                    onClick = {
                        menuOpen = false
                        copyPlainToClipboard(context, "提问内容", displayText)
                    },
                    modifier = Modifier.testTag("chat_user_copy_${message.id}")
                )
                DropdownMenuItem(
                    text = { Text("选择文本", color = if (hasText) colors.textPrimary else colors.textFaint) },
                    leadingIcon = {
                        Icon(
                            painterResource(R.drawable.ms_text_fields),
                            null,
                            tint = if (hasText) colors.textSecondary else colors.textFaint
                        )
                    },
                    enabled = hasText,
                    onClick = {
                        menuOpen = false
                        showSelection = true
                    },
                    modifier = Modifier.testTag("chat_user_select_${message.id}")
                )
                DropdownMenuItem(
                    text = { Text("修改", color = if (busy) colors.textFaint else colors.textPrimary) },
                    leadingIcon = { Icon(painterResource(R.drawable.ms_edit), null, tint = colors.textSecondary) },
                    enabled = !busy,
                    onClick = {
                        menuOpen = false
                        editDraft = displayText
                        editing = true
                        onRequestFullSheet()
                    },
                    modifier = Modifier.testTag("chat_msg_edit_${message.id}")
                )
            }
        }
    }
}

@Composable
internal fun ChatAssistantMessageView(
    message: ChatMessageRecord,
    isStreaming: Boolean,
    notice: String?,
    processStartedAtMs: Long?,
    busy: Boolean,
    videoTitle: String,
    onJumpToTime: (Double) -> Unit,
    onOpenUrl: (String) -> Unit,
    onShowSources: (List<ChatSearchSourceItem>) -> Unit,
    onRegenerate: (ChatMessageRecord) -> Unit,
    onQuoteSelection: (ChatQuoteAttachment) -> Unit,
    isReading: Boolean,
    onToggleRead: () -> Unit,
    onReadSelection: (String) -> Unit,
    selectionActive: Boolean,
    onEnterSelection: () -> Unit,
    onExitSelection: () -> Unit,
    onSelectionBoundsChanged: (Rect?) -> Unit,
    onCopyFeedback: (String) -> Unit = {},
    modifier: Modifier = Modifier,
    isVideoContext: Boolean,
    diagramSeekLimit: Double?
) {
    val colors = BiliScriptTheme.colors
    val context = LocalContext.current
    val haptic = LocalHapticFeedback.current
    var showCopyMenu by remember(message.id) { mutableStateOf(false) }
    val compactReader = LocalCompactVideoReader.current
    var copiedLabel by remember(message.id) { mutableStateOf<String?>(null) }
    var menuOpen by remember(message.id) { mutableStateOf(false) }

    LaunchedEffect(copiedLabel) {
        if (copiedLabel != null) {
            delay(1600L)
            copiedLabel = null
        }
    }

    Column(
        modifier = modifier
            .fillMaxWidth()
            .testTag(if (isStreaming) "reader_chat_streaming" else "chat_assistant_msg_${message.id}"),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
    ) {
        val text = rememberChatStreamText(message.id, message.content, isStreaming)
        ChatProcess(
            thinking = message.thinking.orEmpty(),
            toolSteps = message.toolSteps,
            isStreaming = isStreaming,
            hasBody = text.isNotBlank(),
            notice = notice,
            startedAtMs = processStartedAtMs,
            elapsedMs = message.processElapsedMs
        )

        if (text.isNotBlank()) {
            val citationUrls = remember(message.toolSteps) {
                message.toolSteps.flatMap { step -> step.sources.map { it.url } }
            }
            if (selectionActive) {
                AssistantSelectionContent(
                    markdown = text,
                    isStreaming = isStreaming,
                    videoTitle = videoTitle,
                    onJumpToTime = onJumpToTime,
                    onOpenUrl = onOpenUrl,
                    timestampsEnabled = isVideoContext,
                    diagramSeekLimit = diagramSeekLimit,
                    citationUrls = citationUrls,
                    onCopy = { selected ->
                        copyPlainToClipboard(context, "AI 回复片段", selected)
                        onCopyFeedback(selected)
                        copiedLabel = "已复制"
                        onExitSelection()
                    },
                    onQuote = { selected ->
                        onQuoteSelection(
                            ChatQuoteAttachment(
                                text = selected,
                                sourceLabel = "引用 AI 回复",
                                sourceRole = "assistant"
                            )
                        )
                        onExitSelection()
                    },
                    onRead = { selected ->
                        onReadSelection(selected)
                        onExitSelection()
                    },
                    onExit = onExitSelection,
                    onBoundsChanged = onSelectionBoundsChanged,
                    modifier = Modifier.testTag("chat_msg_body_${message.id}")
                )
            } else {
                val longPressModifier = if (isStreaming) {
                    Modifier
                } else {
                    Modifier.pointerInput(isStreaming) {
                        detectTapGestures(
                            onLongPress = {
                                haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                                menuOpen = true
                            }
                        )
                    }
                }
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .then(longPressModifier)
                        .testTag("chat_msg_body_${message.id}")
                ) {
                    MarkdownView(
                        markdown = text,
                        isStreaming = isStreaming,
                        videoTitle = videoTitle,
                        onJumpToTime = onJumpToTime,
                        onOpenUrl = onOpenUrl,
                        timestampsEnabled = isVideoContext,
                        diagramSeekLimit = diagramSeekLimit,
                        citationUrls = citationUrls
                    )
                }
                if (!isStreaming) {
                    val hasText = message.content.isNotBlank()
                    ChatFloatingMenu(
                        expanded = menuOpen,
                        onDismissRequest = { menuOpen = false }
                    ) {
                        DropdownMenuItem(
                            text = { Text("复制", color = if (hasText) colors.textPrimary else colors.textFaint) },
                            leadingIcon = {
                                Icon(
                                    painterResource(R.drawable.ms_content_copy),
                                    null,
                                    tint = if (hasText) colors.textSecondary else colors.textFaint
                                )
                            },
                            enabled = hasText,
                            onClick = {
                                menuOpen = false
                                val plain = stripMarkdownToPlainText(message.content)
                                copyPlainToClipboard(context, "纯文本回复", plain)
                                onCopyFeedback(plain)
                                copiedLabel = "已复制"
                            },
                            modifier = Modifier.testTag("chat_msg_menu_copy_${message.id}")
                        )
                        DropdownMenuItem(
                            text = { Text("选择文本", color = if (hasText) colors.textPrimary else colors.textFaint) },
                            leadingIcon = {
                                Icon(
                                    painterResource(R.drawable.ms_text_fields),
                                    null,
                                    tint = if (hasText) colors.textSecondary else colors.textFaint
                                )
                            },
                            enabled = hasText,
                            onClick = {
                                menuOpen = false
                                onEnterSelection()
                            },
                            modifier = Modifier.testTag("chat_msg_menu_select_${message.id}")
                        )
                        HorizontalDivider(color = colors.border)
                        DropdownMenuItem(
                            text = { Text("重新生成", color = if (busy) colors.textFaint else colors.textPrimary) },
                            leadingIcon = { Icon(painterResource(R.drawable.ms_refresh), null, tint = colors.textSecondary) },
                            enabled = !busy,
                            onClick = {
                                menuOpen = false
                                onRegenerate(message)
                            },
                            modifier = Modifier.testTag("chat_msg_menu_regenerate_${message.id}")
                        )
                        DropdownMenuItem(
                            text = { Text(if (isReading) "停止朗读" else "朗读", color = colors.textPrimary) },
                            leadingIcon = {
                                Icon(
                                    painter = painterResource(if (isReading) R.drawable.ms_stop_circle else R.drawable.ms_volume_up),
                                    contentDescription = null,
                                    tint = colors.textSecondary
                                )
                            },
                            onClick = {
                                menuOpen = false
                                onToggleRead()
                            },
                            modifier = Modifier.testTag("chat_msg_menu_read_${message.id}")
                        )
                        if (compactReader) AutoReadMenuItem()
                    }
                }
            }
        }

        if (message.stopped) {
            BiliStatusDot(
                label = "已停止生成",
                tone = BiliStatusTone.NEUTRAL
            )
        }

        val hasActions = !isStreaming && message.content.isNotBlank()
        if (hasActions || message.toolSteps.any { it.sources.isNotEmpty() }) {
            FlowRow(
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("chat_msg_actions_${message.id}"),
                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail),
                itemVerticalAlignment = Alignment.CenterVertically
            ) {
                if (hasActions) {
                    Box {
                        BiliTouchIconButton(
                            onClick = { showCopyMenu = true },
                            contentDescription = copiedLabel ?: "复制回复",
                            active = copiedLabel != null,
                            tint = colors.textFaint,
                            modifier = Modifier.testTag("chat_msg_copy_${message.id}")
                        ) {
                            Icon(
                                painter = painterResource(if (copiedLabel != null) R.drawable.ms_check else R.drawable.ms_content_copy),
                                contentDescription = null,
                                modifier = Modifier.size(17.dp)
                            )
                        }
                        ChatFloatingMenu(
                            expanded = showCopyMenu,
                            onDismissRequest = { showCopyMenu = false },
                            cornerRadius = if (colors.isEditorial) 14.dp else 18.dp
                        ) {
                            DropdownMenuItem(
                                text = {
                                    Text(
                                        text = "复制 Markdown 原文",
                                        style = MaterialTheme.typography.bodyMedium,
                                        color = colors.textPrimary
                                    )
                                },
                                onClick = {
                                    showCopyMenu = false
                                    copyPlainToClipboard(context, "Markdown 原文", message.content)
                                    onCopyFeedback(message.content)
                                    copiedLabel = "已复制"
                                },
                                modifier = Modifier.testTag("chat_msg_copy_md")
                            )
                            DropdownMenuItem(
                                text = {
                                    Text(
                                        text = "复制纯文本",
                                        style = MaterialTheme.typography.bodyMedium,
                                        color = colors.textPrimary
                                    )
                                },
                                onClick = {
                                    showCopyMenu = false
                                    val plain = stripMarkdownToPlainText(message.content)
                                    copyPlainToClipboard(context, "纯文本回复", plain)
                                    onCopyFeedback(plain)
                                    copiedLabel = "已复制"
                                },
                                modifier = Modifier.testTag("chat_msg_copy_plain")
                            )
                        }
                    }

                    if (!compactReader || isReading) {
                        BiliTouchIconButton(
                            onClick = onToggleRead,
                            contentDescription = if (isReading) "停止朗读" else "朗读回答",
                            active = isReading,
                            tint = colors.textSecondary,
                            modifier = Modifier.testTag("chat_msg_read_${message.id}")
                        ) {
                            Icon(
                                painter = painterResource(if (isReading) R.drawable.ms_stop_circle else R.drawable.ms_volume_up),
                                contentDescription = null,
                                modifier = Modifier.size(18.dp)
                            )
                        }
                    }

                    if (compactReader) {
                        BiliTouchIconButton(
                            onClick = {
                                onExitSelection()
                                menuOpen = true
                            },
                            contentDescription = "更多回答操作",
                            tint = colors.textSecondary,
                            modifier = Modifier.testTag("chat_msg_more_${message.id}")
                        ) {
                            Icon(painterResource(R.drawable.ms_more_vert), null, Modifier.size(24.dp).rotate(90f))
                        }
                    } else {
                        BiliTouchIconButton(
                            onClick = { onRegenerate(message) },
                            contentDescription = "重新生成",
                            busy = busy,
                            showBusyIndicator = false,
                            tint = colors.textSecondary,
                            modifier = Modifier.testTag("chat_msg_regenerate_${message.id}")
                        ) {
                            Icon(
                                painter = painterResource(R.drawable.ms_refresh),
                                contentDescription = null,
                                modifier = Modifier.size(18.dp)
                            )
                        }
                    }
                }
                ChatSourcesButton(message.toolSteps, onShowSources)
            }
        }
    }
}

private data class SelectionToolbarAnchor(
    val centerX: Float,
    val top: Float,
    val bottom: Float
)

@Composable
private fun AssistantSelectionContent(
    markdown: String,
    isStreaming: Boolean,
    videoTitle: String,
    onJumpToTime: (Double) -> Unit,
    onOpenUrl: (String) -> Unit,
    timestampsEnabled: Boolean,
    diagramSeekLimit: Double?,
    citationUrls: List<String>,
    onCopy: (String) -> Unit,
    onQuote: (String) -> Unit,
    onRead: (String) -> Unit,
    onExit: () -> Unit,
    onBoundsChanged: (Rect?) -> Unit,
    modifier: Modifier = Modifier
) {
    val selectionState = rememberSelectionState()
    var containerCoordinates by remember { mutableStateOf<LayoutCoordinates?>(null) }
    var hadSelection by remember { mutableStateOf(false) }
    val selectedText = selectionState.selectedTexts.joinToString("\n") { it.text }.trim()

    LaunchedEffect(selectionState) {
        var frames = 0
        while (selectionState.getSelectableTexts().isEmpty() && frames < 30) {
            withFrameNanos { }
            frames += 1
        }
        if (selectionState.getSelectableTexts().isNotEmpty()) {
            selectionState.selectAll()
        }
    }
    LaunchedEffect(selectedText) {
        if (selectedText.isNotEmpty()) hadSelection = true
    }
    LaunchedEffect(selectedText, hadSelection) {
        if (hadSelection && selectedText.isEmpty()) {
            onExit()
        }
    }

    val coordinates = containerCoordinates
    val bodyBounds = if (coordinates != null && coordinates.isAttached) {
        val origin = coordinates.localToWindow(Offset.Zero)
        Rect(origin.x, origin.y, origin.x + coordinates.size.width, origin.y + coordinates.size.height)
    } else {
        null
    }
    SideEffect { onBoundsChanged(bodyBounds) }
    DisposableEffect(Unit) {
        onDispose { onBoundsChanged(null) }
    }

    Box(modifier = modifier.fillMaxWidth()) {
        SelectionContainer(
            state = selectionState,
            modifier = Modifier
                .fillMaxWidth()
                .onGloballyPositioned { containerCoordinates = it }
        ) {
            MarkdownView(
                markdown = markdown,
                isStreaming = isStreaming,
                videoTitle = videoTitle,
                onJumpToTime = onJumpToTime,
                onOpenUrl = onOpenUrl,
                timestampsEnabled = timestampsEnabled,
                diagramSeekLimit = diagramSeekLimit,
                citationUrls = citationUrls
            )
        }

        if (selectedText.isNotEmpty() && bodyBounds != null) {
            SelectionToolbarPopup(
                anchor = SelectionToolbarAnchor(
                    centerX = bodyBounds.center.x,
                    top = bodyBounds.top,
                    bottom = bodyBounds.top
                ),
                onCopy = { onCopy(selectedText) },
                onQuote = { onQuote(selectedText) },
                onRead = { onRead(selectedText) }
            )
        }
    }
}

@Composable
private fun SelectionToolbarPopup(
    anchor: SelectionToolbarAnchor,
    onCopy: () -> Unit,
    onQuote: () -> Unit,
    onRead: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    val density = LocalDensity.current
    val marginPx = with(density) { 8.dp.toPx() }
    val gapPx = with(density) { 8.dp.toPx() }
    val positionProvider = remember(anchor, marginPx, gapPx) {
        object : PopupPositionProvider {
            override fun calculatePosition(
                anchorBounds: IntRect,
                windowSize: IntSize,
                layoutDirection: LayoutDirection,
                popupContentSize: IntSize
            ): IntOffset {
                val margin = marginPx.toInt()
                val maxLeft = (windowSize.width - popupContentSize.width - margin).coerceAtLeast(margin)
                val x = (anchor.centerX - popupContentSize.width / 2f).toInt().coerceIn(margin, maxLeft)
                val above = (anchor.top - gapPx - popupContentSize.height).toInt()
                val below = (anchor.bottom + gapPx).toInt()
                val desiredY = if (above >= margin) above else below
                val maxTop = (windowSize.height - popupContentSize.height - margin).coerceAtLeast(margin)
                val y = desiredY.coerceIn(margin, maxTop)
                return IntOffset(x, y)
            }
        }
    }
    Popup(
        popupPositionProvider = positionProvider,
        onDismissRequest = {},
        properties = PopupProperties(
            focusable = false,
            dismissOnBackPress = false,
            dismissOnClickOutside = false
        )
    ) {
        Surface(
            modifier = Modifier
                .biliSurfaceShadow(cornerRadius = 18.dp, elevated = true)
                .testTag("chat_selection_toolbar"),
            shape = RoundedCornerShape(18.dp),
            color = colors.elevated,
            border = biliSurfaceBorder(colors = colors),
            tonalElevation = 0.dp,
            shadowElevation = 0.dp
        ) {
            Row(
                modifier = Modifier.padding(horizontal = BiliScriptSpacing.detail, vertical = BiliScriptSpacing.detail),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
            ) {
                SelectionToolbarAction(R.drawable.ms_content_copy, "复制", "chat_selection_copy", onCopy)
                SelectionToolbarAction(R.drawable.ms_format_quote, "引用", "chat_selection_quote", onQuote)
                SelectionToolbarAction(R.drawable.ms_volume_up, "朗读", "chat_selection_read", onRead)
            }
        }
    }
}

@Composable
private fun SelectionToolbarAction(
    @DrawableRes icon: Int,
    label: String,
    testTag: String,
    onClick: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    Column(
        modifier = Modifier
            .widthIn(min = 60.dp)
            .heightIn(min = BiliScriptTouchMin)
            .clip(RoundedCornerShape(BiliScriptRadius.sm))
            .clickable(role = Role.Button, onClickLabel = label, onClick = onClick)
            .testTag(testTag)
            .padding(horizontal = BiliScriptSpacing.related, vertical = BiliScriptSpacing.detail),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail, Alignment.CenterVertically)
    ) {
        Icon(
            painter = painterResource(icon),
            contentDescription = null,
            tint = colors.textPrimary,
            modifier = Modifier.size(20.dp)
        )
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall,
            color = colors.textPrimary,
            maxLines = 1
        )
    }
}

@Composable
internal fun ChatQuoteCapsule(
    quote: ChatQuoteAttachment,
    modifier: Modifier = Modifier,
    onDismiss: (() -> Unit)? = null
) {
    val colors = BiliScriptTheme.colors
    Row(
        modifier = modifier
            .fillMaxWidth()
            .height(IntrinsicSize.Min)
            .clip(RoundedCornerShape(BiliScriptRadius.md))
            .background(colors.surface2),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Box(
            modifier = Modifier
                .width(3.dp)
                .fillMaxHeight()
                .background(colors.accent)
        )
        Column(
            modifier = Modifier
                .weight(1f)
                .padding(BiliScriptSpacing.related),
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
        ) {
            Text(
                text = quote.resolvedSourceLabel,
                style = tabularNumberStyle(MaterialTheme.typography.labelSmall),
                color = colors.accent,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            Text(
                text = quote.text,
                style = MaterialTheme.typography.bodySmall,
                color = colors.textPrimary,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis
            )
        }
        if (onDismiss != null) {
            BiliTouchIconButton(
                onClick = onDismiss,
                contentDescription = "移除引用",
                tint = colors.textSecondary,
                modifier = Modifier.testTag("reader_chat_quote_clear")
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

@Composable
internal fun ChatImageThumbnail(
    image: ChatImageAttachment,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    val imageBitmap by produceState<ImageBitmap?>(initialValue = null, key1 = image.dataUrl) {
        value = withContext(Dispatchers.Default) {
            ImageWebpCompressor.decodeDataUrlToBitmap(image.dataUrl, maxEdgePx = 256)?.asImageBitmap()
        }
    }
    Box(
        modifier = modifier
            .size(68.dp)
            .clip(RoundedCornerShape(BiliScriptRadius.sm))
            .background(colors.surface2)
            .clickable(role = Role.Button, onClickLabel = "预览图片 ${image.name}", onClick = onClick),
        contentAlignment = Alignment.Center
    ) {
        val decoded = imageBitmap
        if (decoded != null) {
            Image(
                bitmap = decoded,
                contentDescription = image.name,
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize()
            )
        } else {
            Text(
                text = "图片",
                style = MaterialTheme.typography.labelSmall,
                color = colors.textFaint
            )
        }
    }
}

@Composable
internal fun ChatTextAttachmentPill(
    attachment: ChatTextAttachment,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    Row(
        modifier = modifier
            .heightIn(min = BiliScriptTouchMin)
            .clip(RoundedCornerShape(BiliScriptRadius.sm))
            .background(colors.surface2)
            .clickable(role = Role.Button, onClickLabel = "预览文件 ${attachment.name}", onClick = onClick)
            .padding(BiliScriptSpacing.related),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
    ) {
        Icon(
            painter = painterResource(R.drawable.ms_description),
            contentDescription = null,
            tint = colors.textSecondary,
            modifier = Modifier.size(16.dp)
        )
        Text(
            text = attachment.name,
            style = MaterialTheme.typography.labelMedium,
            color = colors.textPrimary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
        Text(
            text = TextAttachmentLoader.formatByteSize(attachment.sizeBytes),
            style = tabularNumberStyle(MaterialTheme.typography.labelSmall),
            color = colors.textFaint,
            maxLines = 1
        )
    }
}

@Composable
internal fun UserSelectionDialog(
    text: String,
    onDismiss: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    val field = remember(text) { TextFieldState(text, TextRange(0, text.length)) }

    AlertDialog(
        onDismissRequest = onDismiss,
        modifier = Modifier.testTag("chat_user_selection_dialog"),
        shape = RoundedCornerShape(BiliScriptRadius.xl),
        containerColor = colors.elevated,
        titleContentColor = colors.textPrimary,
        textContentColor = colors.textSecondary,
        tonalElevation = 0.dp,
        title = {
            Text(
                text = "选择文本",
                style = MaterialTheme.typography.titleLarge,
                color = colors.textPrimary
            )
        },
        text = {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 120.dp, max = 320.dp)
                    .clip(RoundedCornerShape(BiliScriptRadius.md))
                    .background(colors.surface2)
                    .biliVerticalScroll()
                    .padding(BiliScriptSpacing.item)
            ) {
                BasicTextField(
                    state = field,
                    readOnly = true,
                    textStyle = MaterialTheme.typography.bodyMedium.copy(color = colors.textPrimary),
                    cursorBrush = SolidColor(colors.accent),
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("chat_user_selection_field")
                )
            }
        },
        confirmButton = {}
    )
}

@Composable
internal fun ChatImagePreviewDialog(
    image: ChatImageAttachment,
    onDismiss: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    var decodedOnce by remember(image.dataUrl) { mutableStateOf(false) }
    val imageBitmap by produceState<ImageBitmap?>(initialValue = null, key1 = image.dataUrl) {
        decodedOnce = false
        value = withContext(Dispatchers.Default) {
            ImageWebpCompressor.decodeDataUrlToBitmap(
                image.dataUrl,
                maxEdgePx = ImageWebpCompressor.IMAGE_MAX_EDGE
            )?.asImageBitmap()
        }
        decodedOnce = true
    }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(
            usePlatformDefaultWidth = false,
            decorFitsSystemWindows = false
        )
    ) {
        Surface(
            modifier = Modifier
                .fillMaxSize()
                .testTag("chat_image_preview_dialog"),
            color = colors.canvas
        ) {
            Column(modifier = Modifier.fillMaxSize().safeDrawingPadding()) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(colors.card)
                        .padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.detail),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = image.name,
                            style = MaterialTheme.typography.titleSmall,
                            color = colors.textPrimary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                        Text(
                            text = "${image.mime} · ${TextAttachmentLoader.formatByteSize(image.sizeBytes)}",
                            style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                            color = colors.textFaint
                        )
                    }
                    BiliTouchIconButton(
                        onClick = onDismiss,
                        contentDescription = "关闭图片预览",
                        modifier = Modifier.testTag("chat_image_preview_close")
                    ) {
                        Icon(painter = painterResource(R.drawable.ms_close), contentDescription = null)
                    }
                }
                HorizontalDivider(color = colors.border, thickness = 1.dp)
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth()
                        .padding(BiliScriptSpacing.group),
                    contentAlignment = Alignment.Center
                ) {
                    val decoded = imageBitmap
                    if (decoded != null) {
                        Image(
                            bitmap = decoded,
                            contentDescription = image.name,
                            contentScale = ContentScale.Fit,
                            modifier = Modifier.fillMaxSize()
                        )
                    } else if (decodedOnce) {
                        Text(
                            text = "无法解码预览图片。",
                            style = MaterialTheme.typography.bodyMedium,
                            color = colors.textSecondary
                        )
                    } else {
                        Text(
                            text = "正在加载图片...",
                            style = MaterialTheme.typography.bodyMedium,
                            color = colors.textSecondary
                        )
                    }
                }
            }
        }
    }
}

@Composable
internal fun ChatTextAttachmentPreviewDialog(
    attachment: ChatTextAttachment,
    onDismiss: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    val context = LocalContext.current
    var copied by remember(attachment.id) { mutableStateOf(false) }

    AlertDialog(
        onDismissRequest = onDismiss,
        modifier = Modifier.testTag("chat_text_preview_dialog"),
        shape = RoundedCornerShape(BiliScriptRadius.xl),
        containerColor = colors.elevated,
        titleContentColor = colors.textPrimary,
        textContentColor = colors.textSecondary,
        tonalElevation = 0.dp,
        title = {
            Column(verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)) {
                Text(
                    text = attachment.name,
                    style = BiliScriptTheme.typography.strongTitle,
                    color = colors.textPrimary,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis
                )
                Text(
                    text = "${attachment.mime} · ${TextAttachmentLoader.formatByteSize(attachment.sizeBytes)}",
                    style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                    color = colors.textFaint
                )
            }
        },
        text = {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 100.dp, max = 340.dp)
                    .clip(RoundedCornerShape(BiliScriptRadius.md))
                    .background(colors.surface2)
                    .biliVerticalScroll()
                    .padding(BiliScriptSpacing.item)
            ) {
                Text(
                    text = attachment.text,
                    style = codeTextStyle(MaterialTheme.typography.bodySmall),
                    color = colors.textPrimary
                )
            }
        },
        confirmButton = {
            Row(horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)) {
                BiliSecondaryButton(
                    text = if (copied) "已复制" else "复制文本",
                    onClick = {
                        copyPlainToClipboard(context, attachment.name, attachment.text)
                        copied = true
                    }
                )
                BiliPrimaryButton(
                    text = "关闭",
                    onClick = onDismiss,
                    modifier = Modifier.testTag("chat_text_preview_close")
                )
            }
        }
    )
}

internal fun copyPlainToClipboard(context: Context, label: String, text: String) {
    val manager = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return
    manager.setPrimaryClip(ClipData.newPlainText(label, text))
}
