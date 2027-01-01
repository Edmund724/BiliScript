@file:OptIn(androidx.compose.ui.ExperimentalComposeUiApi::class)

package com.biliscript.harmony

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.backhandler.BackHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.chat.*
import com.biliscript.mobile.core.buildChatModelPicker
import com.biliscript.mobile.core.findCueIndexAt
import com.biliscript.mobile.reader.ContactSheetMode
import com.biliscript.mobile.reader.buildSubtitleQuoteDraft
import com.biliscript.mobile.settings.TextAttachmentLimits
import com.biliscript.mobile.theme.BiliConfirmDialog
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliStatusDot
import com.biliscript.mobile.theme.BiliStatusTone
import com.biliscript.mobile.theme.BiliTouchIconButton
import com.biliscript.mobile.theme.ReaderIcons
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

@Composable
internal fun HarmonyGeneralChat(
    reader: ReadingController,
    chat: HarmonyChat,
    models: HarmonyModelSnapshot,
    onRefresh: () -> Unit,
    onSettings: () -> Unit,
    asrStore: HarmonyAsrStore? = null,
    modelStore: HarmonyModelStore? = null,
    workerSource: String? = null
) {
    val current by chat.general.collectAsState()
    val state by reader.state.collectAsState()
    HarmonyChatWorkspace(reader, null, onGeneral = {}) {
        Column(Modifier.fillMaxSize()) {
            if (state.loading) BiliStatusDot("正在打开视频会话…")
            state.error?.let { BiliStatusDot(it, tone = BiliStatusTone.WARN) }
            current?.let { thread ->
                key(thread.id) {
                    ChatPanel(chat, thread, models, onRefresh, onSettings, null, 0, null, asrStore, modelStore, workerSource)
                }
            }
        }
    }
}

@Composable
internal fun HarmonyChatWorkspace(
    reader: ReadingController,
    page: ReaderPage?,
    onGeneral: () -> Unit,
    content: @Composable () -> Unit
) {
    val chat = reader.chat
    if (chat == null) {
        content()
        return
    }
    val current by chat.general.collectAsState()
    val entries by chat.entries.collectAsState()
    val error by chat.historyError.collectAsState()
    val revision by chat.videoRevision.collectAsState()
    val scope = rememberCoroutineScope()
    val videoKey = page?.clip?.clipKey
    val drawer = rememberConversationDrawerState(videoKey)
    var deleting by remember { mutableStateOf<ConversationEntry?>(null) }
    var query by rememberSaveable { mutableStateOf("") }
    val currentId = page?.track?.id ?: current?.id?.entryId
    val videos = if (!drawer.open) null else rememberConversationSearch(reader, revision, query, drawer.videoScope) { keyword, clip ->
        reader.videoConversations(keyword, clip)
    }
    LaunchedEffect(chat, drawer.open) {
        if (current == null && (page == null || drawer.open)) chat.openGeneral()
    }
    fun navigate(target: ConversationEntry?) {
        val active = current?.state?.value
        if (active?.requestId != null || active?.compacting == true) {
            chat.historyError.value = "请等待当前回答完成或停止生成后再切换对话。"
            return
        }
        if (target?.videoKey != null) {
            chat.historyError.value = null
            reader.openVideoConversation(target)
            return
        }
        if (target == null) chat.newGeneral() else chat.openGeneral(target.id)
        onGeneral()
    }
    GeneralChatWorkspace(
        title = entries.firstOrNull { it.id == currentId }?.title.orEmpty(),
        items = entries + videos?.items.orEmpty(), currentId = currentId,
        videoKey = videoKey, drawer = drawer,
        query = query, onQueryChange = { query = it },
        onNew = { navigate(null) },
        onOpen = { navigate(it) },
        historyBusy = videos?.loading == true,
        historyError = error ?: if (videos?.failed == true) "读取视频会话失败，请重新打开历史记录。" else null,
        itemActions = { entry -> ConversationDeleteButton(entry) { deleting = entry } },
        handleBack = { enabled, action -> BackHandler(enabled, action) },
        blurSupported = false
    ) {
        Column(Modifier.fillMaxSize()) {
            error?.let { BiliStatusDot(it, tone = BiliStatusTone.WARN) }
            content()
        }
    }
    deleting?.let { target ->
        BiliConfirmDialog(
            title = "删除对话",
            message = "将停止正在生成的回答，并删除「${target.title}」的全部消息。",
            confirmLabel = "删除",
            destructive = true,
            onConfirm = {
                deleting = null
                if (target.videoKey == null) chat.deleteGeneral(target.id)
                else scope.launch {
                    val removed = chat.deleteVideoConversation(HarmonyThreadId(target.videoKey, target.id))
                    if (!removed) chat.historyError.value = "删除视频对话失败，请检查设备存储后重试。"
                }
            },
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
    biliSession: (() -> HarmonyBiliRequestSession?)? = null,
    asrStore: HarmonyAsrStore? = null,
    modelStore: HarmonyModelStore? = null,
    workerSource: String? = null
) = key(chat, page.clip.clipKey, page.track.id, chat.videoRevision.collectAsState().value) {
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
    var contactSheetAction by remember(thread) { mutableStateOf<Pair<ContactSheetMode, Boolean>?>(null) }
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
        headerAction = {
            ContactSheetHeaderMenu(
                enabled = thread.state.collectAsState().value.requestId == null && contactSheetAction == null,
                onSelect = { mode, pickLocal -> contactSheetAction = mode to pickLocal }
            )
        },
        overviewQuestions = questions,
        diagramSeekLimit = page.clip.duration.takeIf { page.track.timestampsReliable && it > 0 }
    )
    ChatPanel(
        chat, thread, models, onRefresh, onSettings, page, selected, context,
        asrStore = asrStore,
        modelStore = modelStore,
        workerSource = workerSource,
        pendingContactSheet = contactSheetAction,
        onContactSheetConsumed = { contactSheetAction = null },
        biliSession = biliSession
    )
}

@Composable
private fun ContactSheetHeaderMenu(
    enabled: Boolean,
    onSelect: (ContactSheetMode, Boolean) -> Unit
) {
    var expanded by remember { mutableStateOf(false) }
    val colors = BiliScriptTheme.colors
    Box {
        BiliTouchIconButton(
            onClick = { expanded = true },
            contentDescription = "视频拼图",
            enabled = enabled,
            tint = colors.textSecondary,
            modifier = Modifier.testTag("chat_contact_sheet_button")
        ) {
            Icon(ReaderIcons.image, contentDescription = null, modifier = Modifier.size(19.dp))
        }
        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
            DropdownMenuItem(
                text = { Text("板书/PPT 拼图", style = MaterialTheme.typography.bodyMedium) },
                onClick = { expanded = false; onSelect(ContactSheetMode.SLIDES, false) },
                modifier = Modifier.testTag("chat_sheet_slides")
            )
            DropdownMenuItem(
                text = { Text("高能弹幕拼图", style = MaterialTheme.typography.bodyMedium) },
                onClick = { expanded = false; onSelect(ContactSheetMode.PEAKS, false) },
                modifier = Modifier.testTag("chat_sheet_peaks")
            )
            DropdownMenuItem(
                text = { Text("均匀分镜拼图", style = MaterialTheme.typography.bodyMedium) },
                onClick = { expanded = false; onSelect(ContactSheetMode.STORYBOARD, false) },
                modifier = Modifier.testTag("chat_sheet_storyboard")
            )
            HorizontalDivider(color = colors.border)
            DropdownMenuItem(
                text = { Text("本地视频 · 板书/PPT", style = MaterialTheme.typography.bodyMedium) },
                onClick = { expanded = false; onSelect(ContactSheetMode.SLIDES, true) },
                modifier = Modifier.testTag("chat_sheet_local_slides")
            )
            DropdownMenuItem(
                text = { Text("本地视频 · 均匀分镜", style = MaterialTheme.typography.bodyMedium) },
                onClick = { expanded = false; onSelect(ContactSheetMode.STORYBOARD, true) },
                modifier = Modifier.testTag("chat_sheet_local_storyboard")
            )
        }
    }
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
    workerSource: String?,
    pendingContactSheet: Pair<ContactSheetMode, Boolean>? = null,
    onContactSheetConsumed: () -> Unit = {},
    biliSession: (() -> HarmonyBiliRequestSession?)? = null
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
    LaunchedEffect(pendingContactSheet, busy, picking) {
        val request = pendingContactSheet ?: return@LaunchedEffect
        if (busy || picking) return@LaunchedEffect
        onContactSheetConsumed()
        picking = true
        attachmentError = null
        try {
            chat.attachContactSheet(thread, page, request.first, request.second, biliSession?.invoke())
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: AttachmentError) {
            attachmentError = error.message
        } catch (_: Exception) {
            attachmentError = "生成视频拼图失败，请检查视频或网络后重试。"
        } finally {
            picking = false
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
        turns = state.displaying(frame), busy = busy, blocked = picking || state.compacting,
        followUps = if (page == null) chat.followUps(thread) else null,
        compaction = if (page == null) chat.compaction(thread, state) else null,
        onEditFollowUp = { row, questionIndex, replacement -> chat.editFollowUp(thread, row, questionIndex, replacement) },
        draft = draft, error = attachmentError ?: state.error,
        conversationKey = thread.id.entryId, video = video, modifier = Modifier.fillMaxSize(),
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
