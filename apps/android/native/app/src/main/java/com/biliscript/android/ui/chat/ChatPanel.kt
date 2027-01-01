package com.biliscript.android.ui.chat

import com.biliscript.mobile.chat.ChatConversation
import com.biliscript.mobile.chat.ChatMessageActions
import com.biliscript.mobile.chat.ChatRow
import com.biliscript.mobile.chat.ChatRows
import com.biliscript.mobile.widgets.QuizHistory
import com.biliscript.mobile.chat.ChatTranscription
import com.biliscript.mobile.chat.AiSetupPrompt
import com.biliscript.mobile.chat.ChatCostGuardDialog
import com.biliscript.mobile.chat.ChatFollowUpActions
import com.biliscript.mobile.chat.rememberChatComposer
import com.biliscript.mobile.chat.ChatSelection
import com.biliscript.mobile.chat.videoQuestions
import com.biliscript.mobile.chat.rememberChatFollow
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.view.KeyEvent
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.imeAnimationTarget
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import com.biliscript.android.assistantMessageId
import com.biliscript.android.model.ActiveTaskItem
import androidx.compose.ui.graphics.asImageBitmap
import com.biliscript.mobile.chat.ChatAttachmentPreview
import com.biliscript.android.model.ChatMessageRecord
import com.biliscript.mobile.markdown.isSafeMarkdownUrl
import com.biliscript.android.ui.navigation.CtrlShortcut
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.StateFlow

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
    val followUps: ChatFollowUpActions<*>? = null,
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
    val imeVisibleOverride: Boolean? = null,
    val contactSheetActions: ContactSheetActions? = null,
    val quizHistory: ((String) -> QuizHistory)? = null,
    val header: (@Composable () -> Unit)? = null,
    val beforeMessages: (LazyListScope.() -> Unit)? = null,
    val pendingSegmentDividerLabel: String? = null,
    val hasTimelineContent: Boolean = false
)


@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ChatPanel(
    input: ChatPanelInput,
    modifier: Modifier = Modifier,
    dictationTarget: DictationTarget? = null,
    compactionTarget: ChatCompactionTarget? = null,
    beforeComposer: (@Composable () -> Unit)? = null,
    speechEngineFactory: ((Context) -> ChatSpeechEngine)? = null
) {
    val context = LocalContext.current
    val listState = rememberLazyListState()
    val conversationKey = dictationTarget?.conversationId
    val speech = rememberChatSpeech(conversationKey, speechEngineFactory, dictationTarget?.host)
    val messageSelection = remember(conversationKey) { ChatSelection() }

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

    val attachmentPreview = remember(conversationKey) {
        ChatAttachmentPreview { dataUrl, maxEdgePx ->
            ImageWebpCompressor.decodeDataUrlToBitmap(dataUrl, maxEdgePx)?.asImageBitmap()
        }
    }
    var attachmentWarning by remember { mutableStateOf<String?>(null) }
    fun changeDraft(next: ChatComposerDraft) {
        voice?.clearNotices()
        attachmentWarning = null
        input.onDraftChange(next)
    }
    val pendingId = previewId?.let(::assistantMessageId)?.takeUnless { it == displayMessages.lastOrNull()?.id }
    val hasStreamingItem = pendingId != null
    val questions = videoQuestions(
        ready = input.isVideoContext && input.conversationReady && !busy && !hasStreamingItem && !input.draft.hasPayload,
        empty = displayMessages.isEmpty(),
        automatic = input.autoGenerateQuestions,
        initial = input.initialQuickPrompts,
        overview = input.overviewQuestions,
        reply = displayMessages.lastOrNull()?.takeIf { it.role == "assistant" && !it.stopped }?.questions.orEmpty()
    )
    val imeVisible = input.imeVisibleOverride ?: (WindowInsets.imeAnimationTarget.getBottom(LocalDensity.current) > 0)
    val follow = rememberChatFollow(
        listState, displayMessages.firstOrNull()?.id, input.chatStream, input.activeChatTask,
        hasOverview = input.overview != null,
        empty = displayMessages.isEmpty() && !hasStreamingItem,
        overviewRequest = if (input.openAtOverview) 1L else 0L
    )

    fun newConversation() {
        voice?.cancel()
        speech.stop()
        messageSelection.exit()
        attachmentWarning = null
        follow.resume()
        input.onNewConversation()
    }

    val composer = key(conversationKey) {
        rememberChatComposer(
            draft = input.draft,
            onDraftChange = ::changeDraft,
            voice = voice,
            ready = input.conversationReady,
            busy = busy,
            followUps = input.followUps?.takeIf { input.activeChatTask != null && input.transcription == null },
            beforeSend = {
                attachmentWarning = null
                follow.resume()
            },
            onSend = input.onSendMessage
        )
    }

    fun sendQuestion(question: String) {
        attachmentWarning = null
        follow.resume()
        input.onSendQuickPrompt(question)
    }

    CtrlShortcut(KeyEvent.KEYCODE_N, "新建对话", ::newConversation)
    if (composer.enabled && input.draft.hasPayload) {
        CtrlShortcut(KeyEvent.KEYCODE_ENTER, "发送提问") { composer.send(composer.steerByDefault) }
    }
    BackHandler(enabled = messageSelection.id != null) { messageSelection.exit() }

    val activeSpeechId = speech.activeMessageId
    LaunchedEffect(displayMessages, activeSpeechId) {
        if (activeSpeechId != null && displayMessages.none { it.id == activeSpeechId }) {
            speech.stop()
        }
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

    if (!input.costGuardMessage.isNullOrBlank()) {
        ChatCostGuardDialog(
            message = input.costGuardMessage,
            onConfirm = input.onConfirmCostGuard,
            onDismiss = input.onDismissCostGuard
        )
    }

    val rows = ChatRows(
        count = displayMessages.size + if (hasStreamingItem) 1 else 0,
        key = { index -> "chat_${displayMessages.getOrNull(index)?.id ?: pendingId}" },
        isQuestion = { index -> displayMessages.getOrNull(index)?.role == "user" }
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
        } ?: return@ChatRows null
        if (message.role == "user") {
            ChatRow.Question(
                id = message.id,
                text = message.displayUserText(),
                quote = message.quote,
                images = message.images,
                attachments = message.attachments,
                segmentLabel = message.segmentBoundaryLabel()
            ) {
                follow.resume()
                input.onEditAndResend(message, it)
            }
        } else {
            ChatRow.Answer(
                id = message.id, reply = message, streaming = preview != null,
                quizHistory = input.quizHistory?.invoke(message.id),
                notice = preview?.chatNotice, startedAt = preview?.processStartedAtMs,
                regenerate = {
                    speech.stop()
                    messageSelection.exit()
                    follow.resume()
                    input.onRegenerate(message)
                }
            )
        }
    }
    ChatConversation(
        rows = rows,
        messages = listState,
        follow = follow,
        selection = messageSelection,
        preview = attachmentPreview,
        actions = ChatMessageActions(
            onOpenUrl = openUrlHandler,
            onQuote = { quote ->
                input.onDraftChange(input.draft.copy(quote = quote))
                input.onRequestFullSheet()
            },
            onJumpToTime = input.onJumpToTime,
            onExpand = input.onRequestFullSheet,
            activeSpeechId = activeSpeechId,
            onRead = speech::toggle,
            readSelection = { id, text -> speech.speak(id, text) },
            autoReadMenu = { AutoReadMenuItem() }
        ),
        busy = busy,
        sendOnEnter = input.sendOnEnter,
        videoTitle = input.videoTitle.takeIf { input.isVideoContext },
        diagramSeekLimit = input.diagramSeekLimit,
        questions = questions,
        onQuestion = ::sendQuestion,
        imeVisible = imeVisible,
        followUps = input.followUps,
        bannerError = voice?.warning ?: input.errorMessage?.takeIf { it.isNotBlank() } ?: attachmentWarning,
        modifier = modifier,
        overview = input.overview,
        header = input.header,
        beforeMessages = input.beforeMessages,
        pendingSegmentDividerLabel = input.pendingSegmentDividerLabel,
        hasTimelineContent = input.hasTimelineContent,
        setup = input.onConfigureAi?.takeUnless { input.isVideoContext }?.let { configure -> { AiSetupPrompt(configure) } },
        libraryAvailable = true,
        transcription = input.transcription?.let { ChatTranscription(it.progress, input.transcriptionFraction) }
    ) {
        beforeComposer?.invoke()
        AndroidChatComposer(input, composer, imeVisible, attachmentPreview, compactionTarget) {
            attachmentWarning = it
        }
    }
}
