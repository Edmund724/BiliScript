package com.biliscript.android.ui.chat

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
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
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.BookmarkAdd
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.MoreHoriz
import androidx.compose.material.icons.outlined.FormatQuote
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.biliscript.android.model.ChatImageAttachment
import com.biliscript.android.model.ChatMessageRecord
import com.biliscript.android.model.ChatSearchSourceItem
import com.biliscript.android.model.ChatQuoteAttachment
import com.biliscript.android.model.ChatTextAttachment
import com.biliscript.android.model.stripMarkdownToPlainText
import com.biliscript.android.ui.markdown.MarkdownView
import com.biliscript.android.ui.theme.biliHorizontalScroll
import com.biliscript.android.ui.theme.biliVerticalScroll
import com.biliscript.android.ui.theme.BiliPrimaryButton
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.BiliSecondaryButton
import com.biliscript.android.ui.theme.BiliStatusDot
import com.biliscript.android.ui.theme.biliFormFieldColors
import com.biliscript.android.ui.theme.biliSurfaceBorder
import com.biliscript.android.ui.theme.biliSurfaceShadow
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
    val displayText = remember(message) { message.displayUserText() }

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
                        onClickLabel = "提问操作",
                        onLongClickLabel = "提问操作",
                        onLongClick = { menuOpen = true },
                        onClick = { menuOpen = true }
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
                    if (message.slashSkill != null) {
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(BiliScriptRadius.xs))
                                .background(colors.accentSoft)
                                .padding(horizontal = BiliScriptSpacing.related, vertical = BiliScriptSpacing.detail)
                                .testTag("chat_msg_slash_pill_${message.id}")
                        ) {
                            Text(
                                text = "/${message.slashSkill.command}",
                                style = codeTextStyle(MaterialTheme.typography.labelSmall),
                                color = colors.accent,
                                maxLines = 1
                            )
                        }
                    }

                    if (message.quote != null) {
                        ChatQuoteCapsule(
                            quote = message.quote,
                            modifier = Modifier.testTag("chat_msg_quote_${message.id}")
                        )
                    }

                    if (editing) {
                        OutlinedTextField(
                            value = editDraft,
                            onValueChange = { editDraft = it },
                            modifier = Modifier
                                .fillMaxWidth()
                                .testTag("chat_msg_edit_input_${message.id}"),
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
                                enabled = editDraft.isNotBlank() || message.images.isNotEmpty() || message.attachments.isNotEmpty() || message.slashSkill != null,
                                busy = busy,
                                onClick = {
                                    val trimmed = editDraft.trim()
                                    editing = false
                                    onEditAndResend(message, trimmed)
                                },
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
                if (displayText.isNotBlank()) {
                    DropdownMenuItem(
                        text = { Text("复制提问", color = colors.textPrimary) },
                        leadingIcon = { Icon(Icons.Outlined.ContentCopy, null, tint = colors.textSecondary) },
                        onClick = {
                            menuOpen = false
                            copyPlainToClipboard(context, "提问内容", displayText)
                        },
                        modifier = Modifier.testTag("chat_user_copy_${message.id}")
                    )
                }
                DropdownMenuItem(
                    text = { Text("编辑重发", color = if (busy) colors.textFaint else colors.textPrimary) },
                    leadingIcon = { Icon(Icons.Outlined.Edit, null, tint = colors.textSecondary) },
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
    onSaveToNotes: (String) -> Unit,
    onCopyFeedback: (String) -> Unit = {},
    modifier: Modifier = Modifier,
    isVideoContext: Boolean
) {
    val colors = BiliScriptTheme.colors
    val context = LocalContext.current
    var showCopyMenu by remember(message.id) { mutableStateOf(false) }
    var copiedLabel by remember(message.id) { mutableStateOf<String?>(null) }
    var moreOpen by remember(message.id) { mutableStateOf(false) }
    var savedNote by remember(message.id) { mutableStateOf(false) }
    var showPartialSelect by remember(message.id) { mutableStateOf(false) }

    LaunchedEffect(copiedLabel) {
        if (copiedLabel != null) {
            delay(1600L)
            copiedLabel = null
        }
    }
    LaunchedEffect(savedNote) {
        if (savedNote) {
            delay(1800L)
            savedNote = false
        }
    }

    if (showPartialSelect) {
        PartialSelectionDialog(
            sourceText = message.content,
            onCopySelection = { selected ->
                copyPlainToClipboard(context, "AI 回复片段", selected)
                onCopyFeedback(selected)
                copiedLabel = "已复制"
                showPartialSelect = false
            },
            onQuoteSelection = { selected ->
                onQuoteSelection(
                    ChatQuoteAttachment(
                        text = selected,
                        sourceLabel = "引用 AI 回复",
                        sourceRole = "assistant"
                    )
                )
                showPartialSelect = false
            },
            onDismiss = { showPartialSelect = false }
        )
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
            MarkdownView(
                markdown = text,
                isStreaming = isStreaming,
                videoTitle = videoTitle,
                onJumpToTime = onJumpToTime,
                onOpenUrl = onOpenUrl,
                timestampsEnabled = isVideoContext,
                citationUrls = citationUrls,
                selectable = true
            )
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
                                imageVector = if (copiedLabel != null) Icons.Outlined.Check else Icons.Outlined.ContentCopy,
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

                    Box {
                        BiliTouchIconButton(
                            onClick = { moreOpen = true },
                            contentDescription = if (savedNote) "已存入笔记" else "更多回复操作",
                            active = savedNote,
                            tint = colors.textFaint,
                            modifier = Modifier.testTag("chat_msg_more_${message.id}")
                        ) {
                            Icon(
                                imageVector = if (savedNote) Icons.Outlined.Check else Icons.Outlined.MoreHoriz,
                                contentDescription = null,
                                modifier = Modifier.size(22.dp)
                            )
                        }
                        ChatFloatingMenu(expanded = moreOpen, onDismissRequest = { moreOpen = false }) {
                            DropdownMenuItem(
                                text = { Text("划选引用", color = colors.textPrimary) },
                                leadingIcon = { Icon(Icons.Outlined.FormatQuote, null, tint = colors.textSecondary) },
                                onClick = {
                                    moreOpen = false
                                    showPartialSelect = true
                                },
                                modifier = Modifier.testTag("chat_msg_partial_select_${message.id}")
                            )
                            if (isVideoContext) {
                                DropdownMenuItem(
                                    text = { Text("存入笔记", color = colors.textPrimary) },
                                    leadingIcon = { Icon(Icons.Outlined.BookmarkAdd, null, tint = colors.textSecondary) },
                                    onClick = {
                                        moreOpen = false
                                        onSaveToNotes(message.content)
                                        savedNote = true
                                    },
                                    modifier = Modifier.testTag("chat_msg_save_note_${message.id}")
                                )
                            }
                        }
                    }

                    BiliTouchIconButton(
                        onClick = { onRegenerate(message) },
                        contentDescription = "重新生成",
                        busy = busy,
                        showBusyIndicator = false,
                        tint = colors.textSecondary,
                        modifier = Modifier.testTag("chat_msg_regenerate_${message.id}")
                    ) {
                        Icon(
                            imageVector = Icons.Outlined.Refresh,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp)
                        )
                    }
                }
                ChatSourcesButton(message.toolSteps, onShowSources)
            }
        }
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
                    imageVector = Icons.Outlined.Close,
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
            imageVector = Icons.Outlined.Description,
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
internal fun PartialSelectionDialog(
    sourceText: String,
    onCopySelection: (String) -> Unit,
    onQuoteSelection: (String) -> Unit,
    onDismiss: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    var fieldValue by remember(sourceText) {
        mutableStateOf(
            TextFieldValue(
                text = sourceText,
                selection = TextRange(0, sourceText.length)
            )
        )
    }
    val selectedText = remember(fieldValue) {
        val start = minOf(fieldValue.selection.start, fieldValue.selection.end).coerceIn(0, sourceText.length)
        val end = maxOf(fieldValue.selection.start, fieldValue.selection.end).coerceIn(0, sourceText.length)
        if (end > start) sourceText.substring(start, end).trim() else ""
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        modifier = Modifier.testTag("chat_partial_selection_dialog"),
        shape = RoundedCornerShape(BiliScriptRadius.xl),
        containerColor = colors.elevated,
        titleContentColor = colors.textPrimary,
        textContentColor = colors.textSecondary,
        tonalElevation = 0.dp,
        title = {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = "划选引用片段",
                    style = MaterialTheme.typography.titleLarge,
                    color = colors.textPrimary
                )
                Text(
                    text = "已选 ${selectedText.length} 字",
                    style = tabularNumberStyle(MaterialTheme.typography.labelMedium),
                    color = colors.accent,
                    modifier = Modifier.testTag("chat_partial_selection_count")
                )
            }
        },
        text = {
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
            ) {
                Text(
                    text = "拖动选择手柄调整区间，随后复制或引用追问。",
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.textSecondary
                )
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 120.dp, max = 300.dp)
                        .clip(RoundedCornerShape(BiliScriptRadius.md))
                        .background(colors.surface2)
                        .biliVerticalScroll()
                        .padding(BiliScriptSpacing.item)
                ) {
                    BasicTextField(
                        value = fieldValue,
                        onValueChange = { next ->
                            fieldValue = fieldValue.copy(selection = next.selection)
                        },
                        readOnly = true,
                        textStyle = MaterialTheme.typography.bodyMedium.copy(color = colors.textPrimary),
                        cursorBrush = SolidColor(colors.accent),
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("chat_partial_selection_field")
                    )
                }
            }
        },
        confirmButton = {
            Row(
                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related),
                verticalAlignment = Alignment.CenterVertically
            ) {
                BiliSecondaryButton(
                    text = "复制所选片段",
                    enabled = selectedText.isNotEmpty(),
                    onClick = { onCopySelection(selectedText) },
                    modifier = Modifier.testTag("chat_partial_copy_button")
                )
                BiliPrimaryButton(
                    text = "引用追问",
                    enabled = selectedText.isNotEmpty(),
                    onClick = { onQuoteSelection(selectedText) },
                    modifier = Modifier.testTag("chat_partial_quote_button")
                )
            }
        },
        dismissButton = {
            BiliSecondaryButton(
                text = "取消",
                onClick = onDismiss
            )
        }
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
        properties = DialogProperties(usePlatformDefaultWidth = false)
    ) {
        Surface(
            modifier = Modifier
                .fillMaxSize()
                .testTag("chat_image_preview_dialog"),
            color = colors.canvas
        ) {
            Column(modifier = Modifier.fillMaxSize()) {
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
                        Icon(imageVector = Icons.Outlined.Close, contentDescription = null)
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
                    style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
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
