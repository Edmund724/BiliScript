package com.biliscript.android.ui.chat

import android.content.Intent
import android.net.Uri
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.History
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material.icons.outlined.Stop
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.android.model.ActiveTaskItem
import com.biliscript.android.model.ChatImageAttachment
import com.biliscript.android.model.ChatMessageRecord
import com.biliscript.android.model.ChatQuoteAttachment
import com.biliscript.android.model.ChatTextAttachment
import com.biliscript.android.model.SlashSkillItem
import com.biliscript.android.ui.markdown.MarkdownView
import com.biliscript.android.ui.markdown.isSafeMarkdownUrl
import com.biliscript.android.ui.theme.BiliLazyColumn
import com.biliscript.android.ui.theme.BiliConfirmDialog
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.BiliStatusDot
import com.biliscript.android.ui.theme.BiliStatusTone
import com.biliscript.android.ui.theme.BiliTouchIconButton
import com.biliscript.android.ui.theme.biliSurfaceBorder
import com.biliscript.android.ui.theme.biliSurfaceShadow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch

@Immutable
internal data class ChatPanelInput(
    val messages: List<ChatMessageRecord>,
    val activeConversationTitle: String,
    val videoTitle: String = "",
    val activeChatTask: ActiveTaskItem? = null,
    val chatStream: StateFlow<ActiveTaskItem?>? = null,
    val draft: ChatComposerDraft = ChatComposerDraft(),
    val onDraftChange: (ChatComposerDraft) -> Unit = {},
    val slashSkills: List<SlashSkillItem> = emptyList(),
    val modelChoices: List<ChatModelChoice> = emptyList(),
    val defaultProviderId: String = "",
    val defaultModel: String = "",
    val defaultThinkingLevel: String = "default",
    val chatThinkingLevel: String? = null,
    val onThinkingLevelChange: (String) -> Unit = {},
    val errorMessage: String? = null,
    val costGuardMessage: String? = null,
    val onSendMessage: () -> Unit = {},
    val onSendQuickPrompt: (String) -> Unit = {},
    val onEditAndResend: (ChatMessageRecord, String) -> Unit = { _, _ -> },
    val onRegenerate: (ChatMessageRecord) -> Unit = {},
    val onSaveToNotes: (String) -> Unit = {},
    val onConfirmCostGuard: () -> Unit = {},
    val onDismissCostGuard: () -> Unit = {},
    val onCancelTask: (String) -> Unit = {},
    val onOpenConversationHistory: () -> Unit = {},
    val onNewConversation: () -> Unit = {},
    val onJumpToTime: (Double) -> Unit = {},
    val onOpenUrl: ((String) -> Unit)? = null,
    val onRequestFullSheet: () -> Unit = {},
    val isVideoContext: Boolean = true,
    val showHeader: Boolean = true,
    val autoFocusInput: Boolean = false,
    val imeVisibleOverride: Boolean? = null
)

@Composable
internal fun ChatPanel(
    input: ChatPanelInput,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val listState = rememberLazyListState()

    val busy = input.activeChatTask != null
    val stream = input.chatStream?.collectAsState()
    val hasPreview by remember(stream) {
        derivedStateOf {
            val preview = stream?.value
            preview != null && (preview.partialText.isNotBlank() ||
                preview.partialThinking.isNotBlank() || preview.partialToolSteps.isNotEmpty())
        }
    }
    val hasStreamingItem = busy || hasPreview

    val displayMessages = remember(input.messages) {
        ChatMessageRecord.buildDisplayMessages(input.messages)
    }

    var selectedSources by remember { mutableStateOf<ChatSourcesSelection?>(null) }
    var previewImage by remember { mutableStateOf<ChatImageAttachment?>(null) }
    var previewTextAttachment by remember { mutableStateOf<ChatTextAttachment?>(null) }
    var attachmentWarning by remember { mutableStateOf<String?>(null) }
    var autoFollow by remember { mutableStateOf(true) }

    val openUrlHandler: (String) -> Unit = remember(input.onOpenUrl, context) {
        input.onOpenUrl ?: { url ->
            val trimmed = url.trim()
            if (isSafeMarkdownUrl(trimmed)) {
                runCatching {
                    context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(trimmed)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                }
            }
        }
    }

    val isNearBottom by remember {
        derivedStateOf {
            if (!listState.canScrollForward) return@derivedStateOf true
            val layout = listState.layoutInfo
            val total = layout.totalItemsCount
            if (total == 0) return@derivedStateOf true
            val lastVisible = layout.visibleItemsInfo.lastOrNull() ?: return@derivedStateOf true
            lastVisible.index >= total - 1 &&
                lastVisible.offset + lastVisible.size <= layout.viewportEndOffset + 120
        }
    }

    LaunchedEffect(listState.isScrollInProgress, isNearBottom) {
        if (listState.isScrollInProgress && !isNearBottom) {
            autoFollow = false
        } else if (isNearBottom) {
            autoFollow = true
        }
    }

    val expectedItemCount = if (displayMessages.isEmpty() && !hasStreamingItem) {
        1
    } else {
        displayMessages.size + if (hasStreamingItem) 1 else 0
    }

    LaunchedEffect(expectedItemCount, hasStreamingItem, stream, displayMessages.isEmpty()) {
        if (displayMessages.isEmpty() && !hasStreamingItem) return@LaunchedEffect
        snapshotFlow {
            val preview = stream?.value
            Triple(preview?.partialText?.length, preview?.partialThinking?.length, preview?.partialToolSteps)
        }.collectLatest {
            if (autoFollow) listState.scrollToItem(expectedItemCount - 1, 10_000)
        }
    }

    selectedSources?.let { selection ->
        LaunchedEffect(selection.requestId, stream) {
            val requestId = selection.requestId ?: return@LaunchedEffect
            snapshotFlow { stream?.value?.takeIf { it.requestId == requestId }?.partialToolSteps }
                .collect { steps ->
                    if (steps != null) selectedSources = selection.copy(items = collectChatSources(steps))
                }
        }
        ChatSourcesSheet(
            sources = selection.items,
            onOpenUrl = openUrlHandler,
            onDismiss = { selectedSources = null }
        )
    }
    previewImage?.let { img ->
        ChatImagePreviewDialog(image = img, onDismiss = { previewImage = null })
    }
    previewTextAttachment?.let { file ->
        ChatTextAttachmentPreviewDialog(attachment = file, onDismiss = { previewTextAttachment = null })
    }
    if (!input.costGuardMessage.isNullOrBlank()) {
        BiliConfirmDialog(
            title = "费用确认",
            message = input.costGuardMessage,
            confirmLabel = "确认继续",
            onConfirm = input.onConfirmCostGuard,
            onDismiss = input.onDismissCostGuard,
            modifier = Modifier.testTag("chat_cost_guard_dialog")
        )
    }

    Column(
        modifier = modifier
            .fillMaxSize()
            .testTag("reader_chat_panel")
    ) {
        if (input.showHeader) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.detail),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
            ) {
                Text(
                    text = input.activeConversationTitle.ifBlank { "当前对话" },
                    style = MaterialTheme.typography.titleSmall,
                    color = colors.textSecondary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier
                        .weight(1f)
                        .padding(start = BiliScriptSpacing.detail)
                        .testTag("reader_chat_title")
                )
                BiliTouchIconButton(
                    onClick = input.onOpenConversationHistory,
                    contentDescription = "历史对话",
                    tint = colors.textSecondary,
                    modifier = Modifier.testTag("reader_chat_history_button")
                ) {
                    Icon(
                        imageVector = Icons.Outlined.History,
                        contentDescription = null,
                        modifier = Modifier.size(20.dp)
                    )
                }
                BiliTouchIconButton(
                    onClick = {
                        attachmentWarning = null
                        autoFollow = true
                        input.onNewConversation()
                    },
                    contentDescription = "新建对话",
                    tint = colors.textSecondary,
                    modifier = Modifier.testTag("reader_chat_new_button")
                ) {
                    Icon(
                        imageVector = Icons.Outlined.Add,
                        contentDescription = null,
                        modifier = Modifier.size(20.dp)
                    )
                }
            }

            HorizontalDivider(color = colors.border, thickness = 1.dp)
        }

        Box(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
        ) {
            BiliLazyColumn(
                state = listState,
                modifier = Modifier
                    .fillMaxSize()
                    .testTag("reader_chat_messages"),
                contentPadding = PaddingValues(
                    horizontal = BiliScriptTheme.pageGutter,
                    vertical = BiliScriptSpacing.item
                ),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.group)
            ) {
                if (displayMessages.isEmpty() && !hasStreamingItem) {
                    if (!input.isVideoContext) {
                        item(key = "chat_empty") {
                            Box(
                                modifier = Modifier
                                    .fillParentMaxSize()
                                    .padding(horizontal = BiliScriptSpacing.detail)
                                    .testTag("chat_empty_general"),
                                contentAlignment = Alignment.Center
                            ) {
                                Column(
                                    horizontalAlignment = Alignment.CenterHorizontally,
                                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                                ) {
                                    Text(
                                        text = "有什么可以帮你？",
                                        style = MaterialTheme.typography.headlineSmall,
                                        color = colors.textPrimary,
                                        textAlign = TextAlign.Center
                                    )
                                    Text(
                                        text = "可直接提问，或粘贴 B 站视频链接、查询收藏与观看历史",
                                        style = MaterialTheme.typography.bodyMedium,
                                        color = colors.textSecondary,
                                        textAlign = TextAlign.Center
                                    )
                                }
                            }
                        }
                    }
                } else {
                    items(
                        items = displayMessages,
                        key = { msg -> "chat_${msg.id}" }
                    ) { message ->
                        if (message.role == "user") {
                            ChatUserMessageView(
                                message = message,
                                busy = busy,
                                onEditAndResend = { target, newText ->
                                    autoFollow = true
                                    input.onEditAndResend(target, newText)
                                },
                                onPreviewImage = { previewImage = it },
                                onPreviewTextAttachment = { previewTextAttachment = it },
                                onRequestFullSheet = input.onRequestFullSheet
                            )
                        } else {
                            ChatAssistantMessageView(
                                message = message,
                                isStreaming = false,
                                busy = busy,
                                videoTitle = input.videoTitle,
                                onJumpToTime = input.onJumpToTime,
                                onOpenUrl = openUrlHandler,
                                onShowSources = { selectedSources = ChatSourcesSelection(it) },
                                onRegenerate = { target ->
                                    autoFollow = true
                                    input.onRegenerate(target)
                                },
                                onQuoteSelection = { quote ->
                                    input.onDraftChange(input.draft.copy(quote = quote))
                                    input.onRequestFullSheet()
                                },
                                onSaveToNotes = input.onSaveToNotes,
                                showSaveToNotes = input.isVideoContext
                            )
                        }
                    }
                }

                if (hasStreamingItem) {
                    item(key = "chat_streaming") {
                        val preview = stream?.value ?: input.activeChatTask ?: return@item
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .testTag("reader_chat_streaming"),
                            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                BiliStatusDot(
                                    label = preview.progress.ifBlank { "正在生成回答..." },
                                    tone = BiliStatusTone.ACCENT,
                                    modifier = Modifier.weight(1f)
                                )
                                if (input.activeChatTask != null) {
                                    BiliTouchIconButton(
                                        onClick = { input.onCancelTask(input.activeChatTask.requestId) },
                                        contentDescription = "停止生成",
                                        tint = colors.danger,
                                        modifier = Modifier.testTag("reader_chat_cancel")
                                    ) {
                                        Icon(
                                            imageVector = Icons.Outlined.Stop,
                                            contentDescription = null,
                                            modifier = Modifier.size(18.dp)
                                        )
                                    }
                                }
                            }

                            if (preview.partialThinking.isNotBlank() || preview.partialToolSteps.isNotEmpty()) {
                                ChatThoughtChain(
                                    thinking = preview.partialThinking,
                                    toolSteps = preview.partialToolSteps,
                                    isStreaming = true
                                )
                            }

                            if (preview.partialText.isNotBlank()) {
                                MarkdownView(
                                    markdown = preview.partialText,
                                    isStreaming = true,
                                    videoTitle = input.videoTitle,
                                    onJumpToTime = input.onJumpToTime,
                                    onOpenUrl = openUrlHandler,
                                    selectable = false
                                )
                            }
                            ChatSourcesButton(preview.partialToolSteps) {
                                selectedSources = ChatSourcesSelection(it, preview.requestId)
                            }
                        }
                    }
                }
            }

            // Floating circular jump-to-bottom button matching web .chat-scroll-bottom
            androidx.compose.animation.AnimatedVisibility(
                visible = !isNearBottom && (displayMessages.isNotEmpty() || hasStreamingItem),
                enter = fadeIn(),
                exit = fadeOut(),
                modifier = Modifier
                    .align(Alignment.BottomEnd)
                    .padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.related)
            ) {
                Surface(
                    onClick = {
                        autoFollow = true
                        scope.launch {
                            val total = listState.layoutInfo.totalItemsCount
                            if (total > 0) {
                                listState.animateScrollToItem(total - 1)
                                if (listState.canScrollForward) {
                                    listState.scrollToItem(total - 1, 10_000)
                                }
                            }
                        }
                    },
                    shape = CircleShape,
                    color = colors.card,
                    border = biliSurfaceBorder(colors = colors),
                    tonalElevation = 0.dp,
                    shadowElevation = 0.dp,
                    modifier = Modifier
                        .size(BiliScriptTouchMin)
                        .biliSurfaceShadow(cornerRadius = 22.dp, elevated = true)
                        .testTag("chat_scroll_to_bottom")
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        Icon(
                            imageVector = Icons.Outlined.KeyboardArrowDown,
                            contentDescription = "回到底部",
                            tint = colors.textSecondary,
                            modifier = Modifier.size(22.dp)
                        )
                    }
                }
            }
        }

        val bannerError = input.errorMessage?.takeIf { it.isNotBlank() } ?: attachmentWarning
        if (!bannerError.isNullOrBlank()) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.detail)
                    .clip(RoundedCornerShape(BiliScriptRadius.sm))
                    .background(colors.dangerSoft)
                    .padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.related)
                    .testTag("chat_error_banner")
            ) {
                Text(
                    text = bannerError,
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.danger
                )
            }
        }

        ChatComposerBar(
            draft = input.draft,
            onDraftChange = { next ->
                attachmentWarning = null
                input.onDraftChange(next)
            },
            busy = busy,
            activeTaskRequestId = input.activeChatTask?.requestId,
            showQuickPrompts = input.isVideoContext && displayMessages.isEmpty() && !hasStreamingItem,
            slashSkills = input.slashSkills,
            modelChoices = input.modelChoices,
            defaultProviderId = input.defaultProviderId,
            defaultModel = input.defaultModel,
            defaultThinkingLevel = input.defaultThinkingLevel,
            chatThinkingLevel = input.chatThinkingLevel,
            onThinkingLevelChange = input.onThinkingLevelChange,
            onSend = {
                attachmentWarning = null
                autoFollow = true
                input.onSendMessage()
            },
            onSendQuickPrompt = { prompt ->
                attachmentWarning = null
                autoFollow = true
                input.onSendQuickPrompt(prompt)
            },
            onCancelTask = input.onCancelTask,
            onAttachmentError = { msg -> attachmentWarning = msg },
            onPreviewImage = { previewImage = it },
            onPreviewTextAttachment = { previewTextAttachment = it },
            onRequestFullSheet = input.onRequestFullSheet,
            autoFocus = input.autoFocusInput,
            imeVisibleOverride = input.imeVisibleOverride,
            isVideoContext = input.isVideoContext
        )
    }
}
