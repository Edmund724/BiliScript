package com.biliscript.mobile.chat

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
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.contextmenu.provider.LocalTextContextMenuToolbarProvider
import androidx.compose.foundation.text.contextmenu.provider.TextContextMenuDataProvider
import androidx.compose.foundation.text.contextmenu.provider.TextContextMenuProvider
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
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalTextToolbar
import androidx.compose.ui.platform.TextToolbar
import androidx.compose.ui.platform.TextToolbarStatus
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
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
import com.biliscript.mobile.markdown.LocalMarkdownSegmentTracker
import com.biliscript.mobile.markdown.MarkdownSegmentTracker
import com.biliscript.mobile.markdown.MarkdownView
import kotlinx.coroutines.awaitCancellation
import com.biliscript.mobile.reader.LocalCompactVideoReader
import com.biliscript.mobile.theme.BiliPrimaryButton
import com.biliscript.mobile.theme.BiliScriptRadius
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliScriptTouchMin
import com.biliscript.mobile.theme.BiliSecondaryButton
import com.biliscript.mobile.theme.BiliStatusDot
import com.biliscript.mobile.theme.BiliStatusTone
import com.biliscript.mobile.theme.BiliTouchIconButton
import com.biliscript.mobile.theme.LocalCopyText
import com.biliscript.mobile.theme.ReaderIcons
import com.biliscript.mobile.theme.biliFormFieldColors
import com.biliscript.mobile.theme.biliSurfaceBorder
import com.biliscript.mobile.theme.biliSurfaceShadow
import com.biliscript.mobile.theme.biliVerticalScroll
import com.biliscript.mobile.theme.multilineInputRadius
import com.biliscript.mobile.theme.tabularNumberStyle
import kotlinx.coroutines.delay

@Composable
internal fun ChatUserMessageView(
    id: String,
    displayText: String,
    quote: ChatQuoteAttachment?,
    busy: Boolean,
    sendOnEnter: Boolean,
    onEditAndResend: ((String) -> Unit)?,
    onRequestFullSheet: () -> Unit,
    modifier: Modifier = Modifier,
    attachments: (@Composable (Dp) -> Unit)? = null
) {
    val colors = BiliScriptTheme.colors
    val copyText = LocalCopyText.current()
    var editing by remember(id) { mutableStateOf(false) }
    var editDraft by remember(id) { mutableStateOf(displayText) }
    var menuOpen by remember(id) { mutableStateOf(false) }
    var menuFromLongPress by remember(id) { mutableStateOf(false) }
    var menuAnchorWindow by remember(id) { mutableStateOf<Offset?>(null) }
    var selectionAnchorWindow by remember(id) { mutableStateOf<Offset?>(null) }
    var bodyCoordinates by remember(id) { mutableStateOf<LayoutCoordinates?>(null) }
    var showSelection by remember(id) { mutableStateOf(false) }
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
            .testTag("chat_user_msg_$id")
    ) {
        val bubbleMaxWidth = (maxWidth * 0.88f).coerceAtLeast(220.dp)
        Column(
            modifier = Modifier.fillMaxWidth(),
            horizontalAlignment = Alignment.End,
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
        ) {
            attachments?.invoke(bubbleMaxWidth)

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
                    .testTag("chat_msg_user_menu_$id"),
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
                    if (quote != null) {
                        ChatQuoteCapsule(
                            quote = quote,
                            modifier = Modifier.testTag("chat_msg_quote_$id")
                        )
                    }

                    if (editing) {
                        val canSubmit = editDraft.isNotBlank() || attachments != null
                        fun submitEdit() {
                            if (!canSubmit || busy) return
                            editing = false
                            onEditAndResend?.invoke(editDraft.trim())
                        }
                        val sendKeys = chatSendKeys(sendOnEnter, ::submitEdit)
                        OutlinedTextField(
                            value = editDraft,
                            onValueChange = { editDraft = it },
                            modifier = Modifier
                                .fillMaxWidth()
                                .then(sendKeys.modifier)
                                .testTag("chat_msg_edit_input_$id"),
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
                                modifier = Modifier.testTag("chat_msg_edit_cancel_$id")
                            )
                            BiliPrimaryButton(
                                text = "保存并重发",
                                enabled = canSubmit,
                                busy = busy,
                                onClick = ::submitEdit,
                                modifier = Modifier.testTag("chat_msg_edit_submit_$id")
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
                            ReaderIcons.contentCopy,
                            null,
                            tint = if (hasText) colors.textSecondary else colors.textFaint
                        )
                    },
                    enabled = hasText,
                    onClick = {
                        if (copyText("提问内容", displayText)) menuOpen = false
                    },
                    modifier = Modifier.testTag("chat_user_copy_$id")
                )
                DropdownMenuItem(
                    text = { Text("选择文本", color = if (hasText) colors.textPrimary else colors.textFaint) },
                    leadingIcon = {
                        Icon(
                            ReaderIcons.textFields,
                            null,
                            tint = if (hasText) colors.textSecondary else colors.textFaint
                        )
                    },
                    enabled = hasText,
                    onClick = {
                        menuOpen = false
                        showSelection = true
                    },
                    modifier = Modifier.testTag("chat_user_select_$id")
                )
                if (onEditAndResend != null) DropdownMenuItem(
                    text = { Text("修改", color = if (busy) colors.textFaint else colors.textPrimary) },
                    leadingIcon = { Icon(ReaderIcons.edit, null, tint = colors.textSecondary) },
                    enabled = !busy,
                    onClick = {
                        menuOpen = false
                        editDraft = displayText
                        editing = true
                        onRequestFullSheet()
                    },
                    modifier = Modifier.testTag("chat_msg_edit_$id")
                )
            }
        }
    }
}

@Composable
internal fun ChatAssistantMessageView(
    id: String,
    message: ChatReply,
    isStreaming: Boolean,
    notice: String?,
    processStartedAtMs: Long?,
    busy: Boolean,
    videoTitle: String,
    onJumpToTime: (Double) -> Unit,
    onOpenUrl: (String) -> Unit,
    onShowSources: () -> Unit,
    onRegenerate: () -> Unit,
    onQuoteSelection: (ChatQuoteAttachment) -> Unit,
    isReading: Boolean,
    onToggleRead: (() -> Unit)?,
    onReadSelection: ((String) -> Unit)?,
    selectionActive: Boolean,
    onEnterSelection: () -> Unit,
    onExitSelection: () -> Unit,
    onSelectionBoundsChanged: (Rect?) -> Unit,
    onCopyFeedback: (String) -> Unit = {},
    modifier: Modifier = Modifier,
    isVideoContext: Boolean,
    diagramSeekLimit: Double?,
    bodyTag: String? = null,
    autoReadMenu: (@Composable () -> Unit)? = null
) {
    val colors = BiliScriptTheme.colors
    val copyText = LocalCopyText.current()
    val haptic = LocalHapticFeedback.current
    var showCopyMenu by remember(id) { mutableStateOf(false) }
    val compactReader = LocalCompactVideoReader.current
    var copiedLabel by remember(id) { mutableStateOf<String?>(null) }
    var menuOpen by remember(id) { mutableStateOf(false) }
    var menuFromLongPress by remember(id) { mutableStateOf(false) }
    var menuAnchorWindow by remember(id) { mutableStateOf<Offset?>(null) }
    var selectionAnchorWindow by remember(id) { mutableStateOf<Offset?>(null) }
    var bodyCoordinates by remember(id) { mutableStateOf<LayoutCoordinates?>(null) }

    LaunchedEffect(copiedLabel) {
        if (copiedLabel != null) {
            delay(1600L)
            copiedLabel = null
        }
    }

    Column(
        modifier = modifier
            .fillMaxWidth()
            .testTag(if (isStreaming) "reader_chat_streaming" else "chat_assistant_msg_$id"),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
    ) {
        val text = rememberChatStreamText(id, message.content, isStreaming)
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
                    initialAnchorWindow = selectionAnchorWindow,
                    onCopy = { selected ->
                        if (copyText("AI 回复片段", selected)) {
                            onCopyFeedback(selected)
                            copiedLabel = "已复制"
                        }
                        selectionAnchorWindow = null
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
                        selectionAnchorWindow = null
                        onExitSelection()
                    },
                    onRead = onReadSelection?.let { read ->
                        { selected ->
                            read(selected)
                            selectionAnchorWindow = null
                            onExitSelection()
                        }
                    },
                    onExit = {
                        selectionAnchorWindow = null
                        onExitSelection()
                    },
                    onBoundsChanged = onSelectionBoundsChanged,
                    modifier = Modifier.testTag("chat_msg_body_$id")
                )
            } else {
                val longPressModifier = if (isStreaming) {
                    Modifier
                } else {
                    Modifier
                        .onGloballyPositioned { bodyCoordinates = it }
                        .pointerInput(isStreaming) {
                            detectTapGestures(
                                onLongPress = { offset ->
                                    val coords = bodyCoordinates
                                    menuAnchorWindow = if (coords != null && coords.isAttached) {
                                        coords.localToWindow(offset)
                                    } else {
                                        null
                                    }
                                    menuFromLongPress = true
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
                        .then(
                            if (bodyTag == null) Modifier.testTag("chat_msg_body_$id")
                            else Modifier.testTag(bodyTag).semantics(mergeDescendants = true) {}
                        )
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
                                    ReaderIcons.contentCopy,
                                    null,
                                    tint = if (hasText) colors.textSecondary else colors.textFaint
                                )
                            },
                            enabled = hasText,
                            onClick = {
                                menuOpen = false
                                val plain = stripMarkdownToPlainText(message.content)
                                if (copyText("纯文本回复", plain)) {
                                    onCopyFeedback(plain)
                                    copiedLabel = "已复制"
                                }
                            },
                            modifier = Modifier.testTag("chat_msg_menu_copy_$id")
                        )
                        if (menuFromLongPress) {
                            DropdownMenuItem(
                                text = { Text("选择文本", color = if (hasText) colors.textPrimary else colors.textFaint) },
                                leadingIcon = {
                                    Icon(
                                        ReaderIcons.textFields,
                                        null,
                                        tint = if (hasText) colors.textSecondary else colors.textFaint
                                    )
                                },
                                enabled = hasText,
                                onClick = {
                                    menuOpen = false
                                    selectionAnchorWindow = menuAnchorWindow
                                    onEnterSelection()
                                },
                                modifier = Modifier.testTag("chat_msg_menu_select_$id")
                            )
                        }
                        HorizontalDivider(color = colors.border)
                        DropdownMenuItem(
                            text = { Text("重新生成", color = if (busy) colors.textFaint else colors.textPrimary) },
                            leadingIcon = { Icon(ReaderIcons.refresh, null, tint = colors.textSecondary) },
                            enabled = !busy,
                            onClick = {
                                menuOpen = false
                                onRegenerate()
                            },
                            modifier = Modifier.testTag("chat_msg_menu_regenerate_$id")
                        )
                        if (onToggleRead != null) DropdownMenuItem(
                            text = { Text(if (isReading) "停止朗读" else "朗读", color = colors.textPrimary) },
                            leadingIcon = {
                                Icon(
                                    imageVector = if (isReading) ReaderIcons.stopCircle else ReaderIcons.volumeUp,
                                    contentDescription = null,
                                    tint = colors.textSecondary
                                )
                            },
                            onClick = {
                                menuOpen = false
                                onToggleRead()
                            },
                            modifier = Modifier.testTag("chat_msg_menu_read_$id")
                        )
                        if (compactReader) autoReadMenu?.invoke()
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
                    .testTag("chat_msg_actions_$id"),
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
                            modifier = Modifier.testTag("chat_msg_copy_$id")
                        ) {
                            Icon(
                                imageVector = if (copiedLabel != null) ReaderIcons.check else ReaderIcons.contentCopy,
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
                                    if (copyText("Markdown 原文", message.content)) {
                                        onCopyFeedback(message.content)
                                        copiedLabel = "已复制"
                                    }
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
                                    if (copyText("纯文本回复", plain)) {
                                        onCopyFeedback(plain)
                                        copiedLabel = "已复制"
                                    }
                                },
                                modifier = Modifier.testTag("chat_msg_copy_plain")
                            )
                        }
                    }

                    if (onToggleRead != null && (!compactReader || isReading)) {
                        BiliTouchIconButton(
                            onClick = onToggleRead,
                            contentDescription = if (isReading) "停止朗读" else "朗读回答",
                            active = isReading,
                            tint = colors.textSecondary,
                            modifier = Modifier.testTag("chat_msg_read_$id")
                        ) {
                            Icon(
                                imageVector = if (isReading) ReaderIcons.stopCircle else ReaderIcons.volumeUp,
                                contentDescription = null,
                                modifier = Modifier.size(18.dp)
                            )
                        }
                    }

                    if (compactReader) {
                        BiliTouchIconButton(
                            onClick = {
                                onExitSelection()
                                menuFromLongPress = false
                                menuAnchorWindow = null
                                menuOpen = true
                            },
                            contentDescription = "更多回答操作",
                            tint = colors.textSecondary,
                            modifier = Modifier.testTag("chat_msg_more_$id")
                        ) {
                            Icon(ReaderIcons.moreVert, null, Modifier.size(24.dp).rotate(90f))
                        }
                    } else {
                        BiliTouchIconButton(
                            onClick = { onRegenerate() },
                            contentDescription = "重新生成",
                            busy = busy,
                            showBusyIndicator = false,
                            tint = colors.textSecondary,
                            modifier = Modifier.testTag("chat_msg_regenerate_$id")
                        ) {
                            Icon(
                                imageVector = ReaderIcons.refresh,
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
    initialAnchorWindow: Offset?,
    onCopy: (String) -> Unit,
    onQuote: (String) -> Unit,
    onRead: ((String) -> Unit)?,
    onExit: () -> Unit,
    onBoundsChanged: (Rect?) -> Unit,
    modifier: Modifier = Modifier
) {
    val selectionState = rememberSelectionState()
    val segmentTracker = remember { MarkdownSegmentTracker() }
    var hadSelection by remember { mutableStateOf(false) }
    var selectionBounds by remember { mutableStateOf<Rect?>(null) }
    var rootCoordinates by remember { mutableStateOf<LayoutCoordinates?>(null) }
    var activeSegmentBounds by remember { mutableStateOf<Rect?>(null) }
    var contextDataProvider by remember { mutableStateOf<TextContextMenuDataProvider?>(null) }
    var legacyToolbarRect by remember { mutableStateOf<Rect?>(null) }
    var legacyToolbarVisible by remember { mutableStateOf(false) }
    var selectedAll by remember { mutableStateOf(false) }

    val selectedText = selectionState.selectedTexts.joinToString("\n") { it.text }.trim()

    val toolbarCaptureProvider = remember {
        object : TextContextMenuProvider {
            override suspend fun showTextContextMenu(dataProvider: TextContextMenuDataProvider) {
                contextDataProvider = dataProvider
                try {
                    awaitCancellation()
                } finally {
                    if (contextDataProvider === dataProvider) contextDataProvider = null
                }
            }
        }
    }
    val legacyToolbarCapture = remember {
        object : TextToolbar {
            override val status: TextToolbarStatus
                get() = if (legacyToolbarVisible) TextToolbarStatus.Shown else TextToolbarStatus.Hidden

            override fun showMenu(
                rect: Rect,
                onCopyRequested: (() -> Unit)?,
                onPasteRequested: (() -> Unit)?,
                onCutRequested: (() -> Unit)?,
                onSelectAllRequested: (() -> Unit)?
            ) {
                legacyToolbarRect = rect
                legacyToolbarVisible = true
            }

            override fun hide() {
                legacyToolbarVisible = false
            }
        }
    }

    LaunchedEffect(selectionState, initialAnchorWindow) {
        var frames = 0
        while (
            (selectionState.getSelectableTexts().isEmpty() || segmentTracker.ordered().isEmpty()) &&
            frames < 30
        ) {
            withFrameNanos { }
            frames += 1
        }
        val selectables = selectionState.getSelectableTexts()
        if (selectables.isEmpty()) return@LaunchedEffect
        val segments = segmentTracker.ordered()
        val anchor = initialAnchorWindow
        val targetSegment = if (anchor != null) segmentTracker.findAt(anchor) else segments.firstOrNull()
        val targetIndex = targetSegment?.let { target -> segments.indexOfFirst { it.key === target.key } } ?: -1
        if (targetIndex in selectables.indices) {
            val start = selectables.take(targetIndex).sumOf { it.length }
            val end = start + selectables[targetIndex].length
            activeSegmentBounds = targetSegment?.bounds
            if (end > start) {
                selectionState.select(TextRange(start, end))
            } else {
                selectionState.selectAll()
            }
        } else {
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

    DisposableEffect(Unit) {
        onDispose { onBoundsChanged(null) }
    }

    Box(modifier = modifier.fillMaxWidth()) {
        CompositionLocalProvider(
            LocalMarkdownSegmentTracker provides segmentTracker,
            LocalTextContextMenuToolbarProvider provides toolbarCaptureProvider,
            LocalTextToolbar provides legacyToolbarCapture
        ) {
            SelectionContainer(
                state = selectionState,
                modifier = Modifier
                    .fillMaxWidth()
                    .onGloballyPositioned { coordinates ->
                        rootCoordinates = coordinates
                        val origin = coordinates.localToWindow(Offset.Zero)
                        val size = coordinates.size
                        val bounds = Rect(origin.x, origin.y, origin.x + size.width, origin.y + size.height)
                        selectionBounds = bounds
                        onBoundsChanged(bounds)
                        if (initialAnchorWindow != null && !selectedAll) {
                            activeSegmentBounds = segmentTracker.findAt(initialAnchorWindow)?.bounds ?: activeSegmentBounds
                        }
                    }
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
        }

        val bodyBounds = selectionBounds
        val anchorRect = run {
            val coords = rootCoordinates
            val fromProvider = if (coords != null && coords.isAttached) {
                contextDataProvider?.let { provider ->
                    val local = provider.contentBounds(coords)
                    val topLeft = coords.localToWindow(local.topLeft)
                    val bottomRight = coords.localToWindow(local.bottomRight)
                    Rect(topLeft.x, topLeft.y, bottomRight.x, bottomRight.y)
                }
            } else {
                null
            }
            when {
                selectedAll -> bodyBounds
                fromProvider != null && fromProvider.height > 0f -> fromProvider
                legacyToolbarVisible && legacyToolbarRect != null -> legacyToolbarRect
                activeSegmentBounds != null -> activeSegmentBounds
                else -> bodyBounds
            }
        }
        if (selectedText.isNotEmpty() && anchorRect != null) {
            SelectionToolbarPopup(
                anchor = SelectionToolbarAnchor(
                    centerX = anchorRect.center.x,
                    top = anchorRect.top,
                    bottom = anchorRect.bottom
                ),
                onCopy = { onCopy(selectedText) },
                onSelectAll = {
                    selectedAll = true
                    selectionState.selectAll()
                },
                onQuote = { onQuote(selectedText) },
                onRead = onRead?.let { read -> { read(selectedText) } }
            )
        }
    }
}

@Composable
private fun SelectionToolbarPopup(
    anchor: SelectionToolbarAnchor,
    onCopy: () -> Unit,
    onSelectAll: () -> Unit,
    onQuote: () -> Unit,
    onRead: (() -> Unit)?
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
                val maxTop = (windowSize.height - popupContentSize.height - margin).coerceAtLeast(margin)
                val desiredY = when {
                    above >= margin -> above
                    below <= maxTop -> below
                    else -> margin
                }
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
                SelectionToolbarAction(ReaderIcons.contentCopy, "复制", "chat_selection_copy", onCopy)
                SelectionToolbarAction(ReaderIcons.selectAll, "全选", "chat_selection_select_all", onSelectAll)
                SelectionToolbarAction(ReaderIcons.formatQuote, "引用", "chat_selection_quote", onQuote)
                if (onRead != null) SelectionToolbarAction(ReaderIcons.volumeUp, "朗读", "chat_selection_read", onRead)
            }
        }
    }
}

@Composable
private fun SelectionToolbarAction(
    icon: ImageVector,
    label: String,
    testTag: String,
    onClick: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    Column(
        modifier = Modifier
            .widthIn(min = 52.dp)
            .heightIn(min = BiliScriptTouchMin)
            .clip(RoundedCornerShape(BiliScriptRadius.sm))
            .clickable(role = Role.Button, onClickLabel = label, onClick = onClick)
            .testTag(testTag)
            .padding(horizontal = BiliScriptSpacing.related, vertical = BiliScriptSpacing.detail),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail, Alignment.CenterVertically)
    ) {
        Icon(
            imageVector = icon,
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
                    imageVector = ReaderIcons.close,
                    contentDescription = null,
                    modifier = Modifier.size(18.dp)
                )
            }
        }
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
