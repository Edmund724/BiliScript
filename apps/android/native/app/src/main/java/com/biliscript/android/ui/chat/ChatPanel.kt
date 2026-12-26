package com.biliscript.android.ui.chat

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.view.KeyEvent
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imeAnimationTarget
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.TextButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.biliscript.android.R
import com.biliscript.android.assistantMessageId
import com.biliscript.android.model.ActiveTaskItem
import com.biliscript.android.model.ChatImageAttachment
import com.biliscript.android.model.ChatMessageRecord
import com.biliscript.android.model.ChatTextAttachment
import com.biliscript.android.ui.markdown.isSafeMarkdownUrl
import com.biliscript.android.ui.navigation.CtrlShortcut
import com.biliscript.android.ui.reader.AsrProgressBar
import com.biliscript.android.ui.theme.BiliLazyColumn
import com.biliscript.android.ui.theme.BiliConfirmDialog
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.biliSurfaceBorder
import com.biliscript.android.ui.theme.biliSurfaceShadow
import com.biliscript.android.ui.theme.rememberBiliHighContrastEnabled
import com.biliscript.android.ui.theme.rememberBiliReducedMotionEnabled
import com.biliscript.android.ui.theme.rememberBoundTextFieldState
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.StateFlow

private data class PendingSend(val text: String, val steer: Boolean?)

@Immutable
internal data class ChatPanelInput(
    val messages: List<ChatMessageRecord>,
    val attachmentLoader: TextAttachmentLoader? = null,
    val videoTitle: String = "",
    val activeChatTask: ActiveTaskItem? = null,
    val transcription: ActiveTaskItem? = null,
    val transcriptionFraction: Double? = null,
    val chatStream: StateFlow<ActiveTaskItem?>? = null,
    val completedReplies: Flow<ChatMessageRecord>? = null,
    val draft: ChatComposerDraft = ChatComposerDraft(),
    val sendOnEnter: Boolean = true,
    val followUps: ChatFollowUpActions? = null,
    val onDraftChange: (ChatComposerDraft) -> Unit = {},
    val overview: (@Composable (emptyModifier: Modifier) -> Unit)? = null,
    val conversationReady: Boolean = true,
    val autoGenerateQuestions: Boolean = true,
    val initialQuickPrompts: List<String> = emptyList(),
    val overviewQuestions: List<String> = emptyList(),
    val openAtOverview: Boolean = false,
    val modelPicker: ChatModelPicker = ChatModelPicker(emptyList(), null, null, false),
    val onModelSelect: ((ChatModelChoice) -> Unit)? = null,
    val onThinkingLevelChange: (String) -> Unit = {},
    val errorMessage: String? = null,
    val costGuardMessage: String? = null,
    val onSendMessage: () -> Unit = {},
    val onSendQuickPrompt: (String) -> Unit = {},
    val onEditAndResend: (ChatMessageRecord, String) -> Unit = { _, _ -> },
    val onRegenerate: (ChatMessageRecord) -> Unit = {},
    val onConfirmCostGuard: () -> Unit = {},
    val onDismissCostGuard: () -> Unit = {},
    val onCancelTask: (String) -> Unit = {},
    val onConfigureAi: (() -> Unit)? = null,
    val onNewConversation: () -> Unit = {},
    val onJumpToTime: (Double) -> Unit = {},
    val onOpenUrl: ((String) -> Unit)? = null,
    val onRequestFullSheet: () -> Unit = {},
    val isVideoContext: Boolean = true,
    val diagramSeekLimit: Double? = null,
    val autoFocusInput: Boolean = false,
    val imeVisibleOverride: Boolean? = null
)

@Composable
internal fun AiSetupPrompt(
    onOpenSettings: () -> Unit,
    modifier: Modifier = Modifier,
    message: String? = null,
    actionModifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    Box(modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
        ) {
            Text(
                text = message ?: "还没有配置 AI 平台",
                style = MaterialTheme.typography.bodyLarge,
                color = colors.textSecondary,
                textAlign = TextAlign.Center
            )
            TextButton(
                onClick = onOpenSettings,
                modifier = actionModifier.heightIn(min = BiliScriptTouchMin),
                shape = CircleShape,
                colors = ButtonDefaults.textButtonColors(
                    containerColor = colors.accentSoft,
                    contentColor = colors.tintedAccentText
                ),
                contentPadding = PaddingValues(horizontal = BiliScriptSpacing.group)
            ) {
                Text("前往设置", style = MaterialTheme.typography.labelLarge)
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ChatPanel(
    input: ChatPanelInput,
    modifier: Modifier = Modifier,
    dictationTarget: DictationTarget? = null,
    compactionTarget: ChatCompactionTarget? = null,
    speechEngineFactory: ((Context) -> ChatSpeechEngine)? = null
) {
    val colors = BiliScriptTheme.colors
    val context = LocalContext.current
    val listState = rememberLazyListState()
    val conversationKey = dictationTarget?.conversationId
    val speech = rememberChatSpeech(conversationKey, speechEngineFactory, dictationTarget?.host)
    var selectingMessageId by remember(conversationKey) { mutableStateOf<String?>(null) }
    var selectingBodyBounds by remember(conversationKey) { mutableStateOf<Rect?>(null) }
    var rootCoordinates by remember { mutableStateOf<LayoutCoordinates?>(null) }

    val voice = dictationTarget?.let { rememberChatDictation(it, input.onDraftChange) }
    input.completedReplies?.let { speech.AutoReadReplies(it, voice) }
    val busy = input.activeChatTask != null || input.transcription != null || voice?.active == true
    val stream = input.chatStream?.collectAsState()
    val previewId by remember(stream, input.activeChatTask) {
        derivedStateOf { (stream?.value ?: input.activeChatTask)?.requestId }
    }
    val displayMessages = remember(input.messages) {
        ChatMessageRecord.buildDisplayMessages(input.messages)
    }

    var selectedSources by remember { mutableStateOf<ChatSourcesSelection?>(null) }
    var previewImage by remember { mutableStateOf<ChatImageAttachment?>(null) }
    var previewTextAttachment by remember { mutableStateOf<ChatTextAttachment?>(null) }
    var attachmentWarning by remember { mutableStateOf<String?>(null) }
    fun changeDraft(next: ChatComposerDraft) {
        voice?.clearNotices()
        attachmentWarning = null
        input.onDraftChange(next)
    }
    val editor = key(conversationKey) {
        rememberBoundTextFieldState(input.draft.text) { changeDraft(input.draft.copy(text = it)) }
    }
    val pendingId = previewId?.let(::assistantMessageId)?.takeUnless { it == displayMessages.lastOrNull()?.id }
    val hasStreamingItem = pendingId != null
    val questions = when {
        !input.isVideoContext || !input.conversationReady || busy || hasStreamingItem || input.draft.hasPayload -> emptyList()
        displayMessages.isEmpty() -> if (input.autoGenerateQuestions && input.overviewQuestions.isNotEmpty()) {
            input.overviewQuestions
        } else {
            input.initialQuickPrompts
        }
        !input.autoGenerateQuestions -> emptyList()
        else -> displayMessages.last().takeIf { it.role == "assistant" && !it.stopped }?.questions.orEmpty()
    }
    val imeVisible = input.imeVisibleOverride ?: (WindowInsets.imeAnimationTarget.getBottom(LocalDensity.current) > 0)
    val showKeyboardQuestions = questions.isNotEmpty() && imeVisible
    var openedFromOverview by rememberSaveable(input.openAtOverview) { mutableStateOf(input.openAtOverview) }
    val readingOverview = input.overview != null && (openedFromOverview || (displayMessages.isEmpty() && !hasStreamingItem))
    val follow = rememberChatFollow(
        listState, displayMessages.firstOrNull()?.id, input.chatStream, input.activeChatTask, readingOverview
    )
    val highContrast = rememberBiliHighContrastEnabled()
    val reducedMotion = rememberBiliReducedMotionEnabled()
    val topFadeAlpha by animateFloatAsState(
        targetValue = if (listState.canScrollBackward) 1f else 0f,
        animationSpec = if (reducedMotion) snap() else tween(durationMillis = 160),
        label = "chat_messages_top_fade_alpha"
    )
    val bottomFadeAlpha by animateFloatAsState(
        targetValue = if (listState.canScrollForward) 1f else 0f,
        animationSpec = if (reducedMotion) snap() else tween(durationMillis = 160),
        label = "chat_messages_bottom_fade_alpha"
    )
    val topFadeBrush = remember(colors.canvas) {
        Brush.verticalGradient(0f to colors.canvas, 1f to colors.canvas.copy(alpha = 0f))
    }
    val bottomFadeBrush = remember(colors.canvas) {
        Brush.verticalGradient(0f to colors.canvas.copy(alpha = 0f), 1f to colors.canvas)
    }
    fun resumeConversation() {
        openedFromOverview = false
        follow.resume()
    }

    fun exitSelection() {
        selectingMessageId = null
        selectingBodyBounds = null
    }

    fun newConversation() {
        voice?.cancel()
        speech.stop()
        exitSelection()
        attachmentWarning = null
        resumeConversation()
        input.onNewConversation()
    }

    val followUps = input.followUps?.takeIf {
        input.activeChatTask != null && input.transcription == null && voice?.active != true && input.conversationReady
    }

    var pendingSend by remember(editor) { mutableStateOf<PendingSend?>(null) }
    fun send(steer: Boolean?) {
        if (!input.conversationReady || (busy && followUps == null)) return
        // 输入法可能在同一帧提交文字并发送，等草稿接收最后一次编辑后再消费。
        if (!editor.text.contentEquals(input.draft.text)) {
            pendingSend = PendingSend(editor.text.toString(), steer)
            return
        }
        if (!input.draft.hasPayload) return
        attachmentWarning = null
        resumeConversation()
        if (steer == null) input.onSendMessage() else followUps?.submit(steer)
    }
    pendingSend?.let { request ->
        LaunchedEffect(request, editor.text, input.draft.text) {
            if (!editor.text.contentEquals(request.text)) {
                pendingSend = null
            } else if (input.draft.text == request.text) {
                pendingSend = null
                send(request.steer)
            }
        }
    }

    fun sendQuestion(question: String) {
        attachmentWarning = null
        resumeConversation()
        input.onSendQuickPrompt(question)
    }

    CtrlShortcut(KeyEvent.KEYCODE_N, "新建对话", ::newConversation)
    if ((!busy || followUps != null) && input.draft.hasPayload) {
        CtrlShortcut(KeyEvent.KEYCODE_ENTER, "发送提问") { send(followUps?.steerByDefault) }
    }
    BackHandler(enabled = selectingMessageId != null) { exitSelection() }

    val activeSpeechId = speech.activeMessageId
    LaunchedEffect(displayMessages, activeSpeechId) {
        if (activeSpeechId != null && displayMessages.none { it.id == activeSpeechId }) {
            speech.stop()
        }
    }
    LaunchedEffect(selectingMessageId) {
        if (selectingMessageId == null) selectingBodyBounds = null
    }

    val openUrlHandler: (String) -> Unit = remember(input.onOpenUrl, context) {
        input.onOpenUrl ?: { url ->
            val trimmed = url.trim()
            if (isSafeMarkdownUrl(trimmed)) {
                runCatching {
                    context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(trimmed)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                }.onFailure {
                    Toast.makeText(context, "无法打开链接，请安装或启用浏览器。", Toast.LENGTH_LONG).show()
                }
            }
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
            .onGloballyPositioned { rootCoordinates = it }
            .pointerInput(selectingMessageId != null) {
                if (selectingMessageId == null) return@pointerInput
                awaitEachGesture {
                    val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
                    var moved = false
                    while (true) {
                        val event = awaitPointerEvent(PointerEventPass.Initial)
                        val change = event.changes.firstOrNull { it.id == down.id } ?: break
                        if (!change.pressed) {
                            if (!moved) {
                                val bounds = selectingBodyBounds
                                val root = rootCoordinates
                                val insideBody = bounds != null && root != null && root.isAttached &&
                                    bounds.contains(root.localToWindow(change.position))
                                if (!insideBody) exitSelection()
                            }
                            break
                        }
                        val dx = change.position.x - down.position.x
                        val dy = change.position.y - down.position.y
                        val slop = viewConfiguration.touchSlop
                        if (dx * dx + dy * dy > slop * slop) moved = true
                    }
                }
            }
    ) {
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
                input.overview?.let { overview ->
                    item(key = "video_overview") {
                        val empty = displayMessages.isEmpty() && !hasStreamingItem && input.transcription == null
                        overview(if (empty) Modifier.fillParentMaxHeight() else Modifier)
                    }
                }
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
                                if (input.onConfigureAi != null) {
                                    AiSetupPrompt(input.onConfigureAi)
                                } else {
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
                    }
                } else {
                    items(
                        count = displayMessages.size + if (hasStreamingItem) 1 else 0,
                        key = { index -> "chat_${displayMessages.getOrNull(index)?.id ?: pendingId}" }
                    ) { index ->
                        val saved = displayMessages.getOrNull(index)
                        val preview = if (saved == null) stream?.value ?: input.activeChatTask else null
                        val message = saved ?: preview?.let {
                            ChatMessageRecord(
                                id = checkNotNull(pendingId),
                                role = "assistant",
                                content = it.partialText,
                                thinking = it.partialThinking,
                                processElapsedMs = it.processElapsedMs,
                                toolSteps = it.partialToolSteps
                            )
                        } ?: return@items
                        if (message.role == "user") {
                            ChatUserMessageView(
                                message = message,
                                busy = busy,
                                sendOnEnter = input.sendOnEnter,
                                onEditAndResend = { target, newText ->
                                    resumeConversation()
                                    input.onEditAndResend(target, newText)
                                },
                                onPreviewImage = { previewImage = it },
                                onPreviewTextAttachment = { previewTextAttachment = it },
                                onRequestFullSheet = input.onRequestFullSheet
                            )
                        } else {
                            ChatAssistantMessageView(
                                message = message,
                                isStreaming = preview != null,
                                notice = preview?.chatNotice,
                                processStartedAtMs = preview?.processStartedAtMs,
                                busy = busy,
                                videoTitle = input.videoTitle,
                                onJumpToTime = input.onJumpToTime,
                                onOpenUrl = openUrlHandler,
                                onShowSources = { selectedSources = ChatSourcesSelection(it, preview?.requestId) },
                                onRegenerate = { target ->
                                    speech.stop()
                                    exitSelection()
                                    resumeConversation()
                                    input.onRegenerate(target)
                                },
                                onQuoteSelection = { quote ->
                                    input.onDraftChange(input.draft.copy(quote = quote))
                                    input.onRequestFullSheet()
                                },
                                isReading = speech.activeMessageId == message.id,
                                onToggleRead = {
                                    speech.toggle(message.id, speechTextFromMarkdown(message.content))
                                },
                                onReadSelection = { selected ->
                                    speech.speak(message.id, selected)
                                },
                                selectionActive = selectingMessageId == message.id,
                                onEnterSelection = {
                                    if (preview == null && message.content.isNotBlank()) {
                                        selectingMessageId = message.id
                                    }
                                },
                                onExitSelection = {
                                    if (selectingMessageId == message.id) exitSelection()
                                },
                                onSelectionBoundsChanged = { bounds ->
                                    if (selectingMessageId == message.id) selectingBodyBounds = bounds
                                },
                                isVideoContext = input.isVideoContext,
                                diagramSeekLimit = input.diagramSeekLimit
                            )
                        }
                    }
                }
                input.transcription?.let { task ->
                    item(key = "chat_transcription") {
                        Column(
                            modifier = Modifier.fillMaxWidth(),
                            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                        ) {
                            Text(
                                text = task.progress.ifBlank { "正在转写视频，完成后将发送问题…" },
                                style = MaterialTheme.typography.bodyMedium,
                                color = colors.textSecondary,
                                modifier = Modifier.testTag("chat_transcription")
                            )
                            AsrProgressBar(
                                fraction = input.transcriptionFraction,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .testTag("chat_transcription_progress_bar")
                            )
                        }
                    }
                }
                if (questions.isNotEmpty() && !showKeyboardQuestions) {
                    item(key = "chat_questions") {
                        ChatQuickPromptsColumn(questions, ::sendQuestion)
                    }
                }
            }

            if (!highContrast && topFadeAlpha > 0.001f) {
                Spacer(
                    modifier = Modifier
                        .align(Alignment.TopCenter)
                        .fillMaxWidth()
                        .height(BiliScriptSpacing.section + BiliScriptSpacing.detail)
                        .drawBehind { drawRect(brush = topFadeBrush, alpha = topFadeAlpha) }
                        .testTag("chat_messages_top_fade")
                )
            }
            if (!highContrast && bottomFadeAlpha > 0.001f) {
                Spacer(
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .fillMaxWidth()
                        .height(BiliScriptSpacing.section)
                        .drawBehind { drawRect(brush = bottomFadeBrush, alpha = bottomFadeAlpha) }
                        .testTag("chat_messages_bottom_fade")
                )
            }

            androidx.compose.animation.AnimatedVisibility(
                visible = follow.showJump && (displayMessages.isNotEmpty() || hasStreamingItem),
                enter = fadeIn(),
                exit = fadeOut(),
                modifier = Modifier
                    .align(Alignment.BottomEnd)
                    .padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.related)
            ) {
                Surface(
                    onClick = { follow.jumpToBottom() },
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
                            painter = painterResource(R.drawable.ms_keyboard_arrow_down),
                            contentDescription = if (follow.hasNewContent) "有新内容，回到底部" else "回到底部",
                            tint = if (follow.hasNewContent) colors.accent else colors.textSecondary,
                            modifier = Modifier.size(22.dp)
                        )
                        if (follow.hasNewContent) {
                            Box(Modifier.align(Alignment.TopEnd).padding(5.dp).size(7.dp).background(colors.accent, CircleShape))
                        }
                    }
                }
            }
        }

        val bannerError = voice?.warning ?: input.errorMessage?.takeIf { it.isNotBlank() } ?: attachmentWarning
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

        if (showKeyboardQuestions) {
            ChatQuickPromptsRow(
                questions, ::sendQuestion,
                modifier = Modifier.padding(horizontal = BiliScriptTheme.pageGutter, vertical = BiliScriptSpacing.detail)
            )
        }

        input.followUps?.let { ChatFollowUpList(it) }

        ChatComposerBar(
            compactionTarget = compactionTarget,
            steerByDefault = followUps?.steerByDefault,
            voice = voice,
            imeVisible = imeVisible,
            editor = editor,
            attachmentLoader = input.attachmentLoader,
            draft = input.draft,
            sendOnEnter = input.sendOnEnter,
            onDraftChange = ::changeDraft,
            busy = (busy && followUps == null) || !input.conversationReady,
            activeTaskRequestId = input.activeChatTask?.requestId ?: input.transcription?.requestId,
            modelPicker = input.modelPicker,
            onModelSelect = input.onModelSelect,
            onThinkingLevelChange = input.onThinkingLevelChange,
            // 同一局部函数的引用可能被 Compose 复用，切换对话后需要捕获当前编辑器。
            onSend = { steer -> send(steer) },
            onCancelTask = input.onCancelTask,
            onAttachmentError = { msg -> attachmentWarning = msg },
            onPreviewImage = { previewImage = it },
            onPreviewTextAttachment = { previewTextAttachment = it },
            onRequestFullSheet = input.onRequestFullSheet,
            autoFocus = input.autoFocusInput,
            isVideoContext = input.isVideoContext
        )
    }
}
