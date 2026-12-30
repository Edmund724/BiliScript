@file:OptIn(androidx.compose.ui.ExperimentalComposeUiApi::class)

package com.biliscript.harmony

import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.backhandler.BackHandler
import com.biliscript.mobile.chat.*
import com.biliscript.mobile.core.buildChatModelPicker
import com.biliscript.mobile.core.findCueIndexAt
import com.biliscript.mobile.reader.buildSubtitleQuoteDraft
import com.biliscript.mobile.settings.TextAttachmentLimits
import com.biliscript.mobile.theme.BiliConfirmDialog
import com.biliscript.mobile.theme.BiliStatusDot
import com.biliscript.mobile.theme.BiliStatusTone
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

@Composable
internal fun HarmonyGeneralChat(
    chat: HarmonyChat,
    models: HarmonyModelSnapshot,
    onRefresh: () -> Unit,
    onSettings: () -> Unit,
    asrStore: HarmonyAsrStore? = null,
    modelStore: HarmonyModelStore? = null,
    workerSource: String? = null
) {
    val current by chat.general.collectAsState()
    val entries by chat.entries.collectAsState()
    val error by chat.historyError.collectAsState()
    var deleting by remember { mutableStateOf<ConversationEntry?>(null) }
    var query by rememberSaveable { mutableStateOf("") }
    LaunchedEffect(chat) { chat.openGeneral() }
    GeneralChatWorkspace(
        title = "对话", items = entries, currentId = current?.id?.thread,
        query = query, onQueryChange = { query = it },
        onNew = { chat.newGeneral() },
        onOpen = { chat.openGeneral(it.id) },
        onOpenHistory = { chat.openGeneral() },
        historyError = error,
        itemActions = { entry -> ConversationDeleteButton(entry) { deleting = entry } },
        handleBack = { enabled, action -> BackHandler(enabled, action) },
        blurSupported = false
    ) {
        current?.let { thread ->
            key(thread.id) {
                ChatPanel(chat, thread, models, onRefresh, onSettings, null, 0, null, asrStore, modelStore, workerSource)
            }
        } ?: error?.let { BiliStatusDot(it, tone = BiliStatusTone.WARN) }
    }
    deleting?.let { target ->
        BiliConfirmDialog(
            title = "删除对话",
            message = "将停止正在生成的回答，并删除「${target.title}」的全部消息。",
            confirmLabel = "删除",
            destructive = true,
            onConfirm = { chat.deleteGeneral(target.id); deleting = null },
            onDismiss = { deleting = null }
        )
    }
}

@Composable
internal fun HarmonyVideoChat(
    chat: HarmonyChat,
    page: ReaderPage,
    selected: Int,
    models: HarmonyModelSnapshot,
    onRefresh: () -> Unit,
    onSettings: () -> Unit,
    onJump: (Int) -> Unit,
    overview: (@Composable () -> Unit)? = null,
    questions: List<String> = emptyList(),
    asrStore: HarmonyAsrStore? = null,
    modelStore: HarmonyModelStore? = null,
    workerSource: String? = null
) = key(chat, page.clip.clipKey, page.track.id) {
    var session by remember { mutableStateOf<HarmonyChatThread?>(null) }
    var failed by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        try {
            session = chat.video(page)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            failed = true
        }
    }
    if (failed) BiliStatusDot("读取视频对话失败，请检查设备存储后重新打开。", tone = BiliStatusTone.WARN)
    val thread = session ?: return@key
    val cues = page.track.cues
    val cue = cues.getOrNull(selected) ?: return@key
    val context = VideoChatContext(
        selectedSeconds = cue.from,
        trackLabel = page.track.label,
        title = page.clip.title,
        onAsk = { chat.draftQuestion(page, it) },
        onJump = { onJump(findCueIndexAt(cues, it)) },
        onQuoteContext = {
            buildSubtitleQuoteDraft(page.clip.clipKey, listOf(selected), cues) {
                it.endTime(cues.getOrNull(selected + 1))
            }?.let { chat.quote(page, it) }
        },
        overview = overview,
        overviewQuestions = questions,
        diagramSeekLimit = page.clip.duration.takeIf { page.track.timestampsReliable && it > 0 }
    )
    ChatPanel(chat, thread, models, onRefresh, onSettings, page, selected, context, asrStore, modelStore, workerSource)
}

@Composable
private fun ChatPanel(
    chat: HarmonyChat,
    thread: HarmonyChatThread,
    models: HarmonyModelSnapshot,
    onRefresh: () -> Unit,
    onSettings: () -> Unit,
    page: ReaderPage?,
    selected: Int,
    video: VideoChatContext?,
    asrStore: HarmonyAsrStore?,
    modelStore: HarmonyModelStore?,
    workerSource: String?
) {
    val state by thread.state.collectAsState()
    val speech = LocalHarmonySpeech.current
    val voice = rememberHarmonyDictation(asrStore, modelStore, workerSource, thread, speech)
    DisposableEffect(thread, speech) {
        onDispose { if (speech?.active != "quote") speech?.stop() }
    }
    val frame by thread.stream.state.collectAsState()
    val draft by thread.draft.collectAsState()
    val scope = rememberCoroutineScope()
    val busy = state.requestId != null
    var limits by remember(chat) { mutableStateOf<TextAttachmentLimits?>(null) }
    var picking by remember(thread) { mutableStateOf(false) }
    var attachmentError by remember(thread) { mutableStateOf<String?>(null) }
    LaunchedEffect(chat) {
        try {
            limits = chat.attachmentLimits()
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            attachmentError = "无法读取文本附件限制，请重新进入对话。"
        }
    }
    fun pick(photo: Boolean, limit: Int) {
        if (busy || picking) return
        picking = true
        attachmentError = null
        scope.launch {
            try {
                chat.pick(thread, photo, limit)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: AttachmentError) {
                attachmentError = error.message
            } catch (_: Exception) {
                attachmentError = "无法读取所选附件，请检查文件后重试。"
            } finally {
                picking = false
            }
        }
    }
    val picker = remember(models) {
        buildChatModelPicker(models.providerItems, models.selectedProviderId, models.selectedModel, null, false)
    }
    val setup: (@Composable () -> Unit)? = if (models.selected == null && !busy) {
        { AiSetupPrompt(onOpenSettings = onSettings) }
    } else null
    state.cost?.let { cost ->
        ChatCostGuardDialog(cost.message, { cost.answer.complete(true) }, { cost.answer.complete(false) })
    }
    MobileChat(
        turns = state.displaying(frame), busy = busy, blocked = picking,
        draft = draft, error = attachmentError ?: state.error,
        conversationKey = thread.id.key, video = video, modifier = Modifier.fillMaxSize(),
        onDraft = { thread.draft.value = it },
        onSubmit = {
            attachmentError = null
            chat.submit(thread, page, selected, draft.copy(text = it))
        },
        onEdit = { index, text -> chat.retry(thread, page, index, text) },
        onStop = { chat.stop(thread) },
        onRetry = { chat.retry(thread, page, it) },
        imageDecoder = harmonyImageDecoder,
        activeSpeechId = speech?.active,
        onRead = speech?.let { it::toggle },
        voice = voice,
        attachmentActions = ChatAttachmentActions(
            images = draft.images, attachments = draft.attachments,
            onImagesChange = { images -> thread.draft.update { it.copy(images = images) } },
            onAttachmentsChange = { files -> thread.draft.update { it.copy(attachments = files) } },
            onPickImages = { pick(true, CHAT_IMAGE_MAX_BYTES) },
            onPickFiles = limits?.let { bound -> { pick(false, bound.maxBytes) } },
            maxFiles = limits?.maxCount ?: 0
        ),
        unconfigured = setup,
        composerAction = {
            ChatModelMenu(
                picker, busy,
                onModelSelect = { choice -> scope.launch { if (chat.selectModel(choice)) onRefresh() } },
                onThinkingLevelChange = {},
                onManageModels = onSettings
            )
        }
    )
}
