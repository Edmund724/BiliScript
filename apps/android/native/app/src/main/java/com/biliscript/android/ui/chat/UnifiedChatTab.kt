package com.biliscript.android.ui.chat

import android.os.Build
import androidx.activity.compose.BackHandler
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.foundation.layout.padding
import androidx.lifecycle.viewmodel.compose.viewModel
import android.widget.Toast
import com.biliscript.android.model.GENERAL_CHAT_CONTEXT_KEY
import com.biliscript.android.sharedReadingTarget
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.navigation.ReaderRoute
import com.biliscript.android.ui.reader.ArticleWorkspace
import com.biliscript.android.ui.reader.ReaderWorkspaceScreen
import com.biliscript.mobile.core.ReadingInput
import com.biliscript.mobile.reader.READER_TAB_SUBTITLES
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliSecondaryButton
import kotlinx.coroutines.launch
import com.biliscript.mobile.chat.ChatWorkspaceTopBar
import com.biliscript.mobile.chat.ConversationDeleteButton
import com.biliscript.mobile.chat.GeneralChatWorkspace
import com.biliscript.mobile.chat.LocalVideoHistory
import com.biliscript.mobile.chat.rememberConversationDrawerState
import com.biliscript.mobile.settings.SettingsSection

@Composable
internal fun UnifiedChatTab(
    controller: UnifiedChatController,
    store: ReaderStore,
    onOpenSettings: (String) -> Unit,
    onOpenAuthLogin: () -> Unit,
    modifier: Modifier = Modifier,
    imeVisibleOverride: Boolean? = null
) {
    val uiState by controller.state.collectAsState()
    val workspace by controller.videoWorkspace.collectAsState()
    val session = workspace?.state?.collectAsState()?.value?.session
    val videoKey = session?.clipKey
    val drawer = rememberConversationDrawerState(videoKey)
    val keyword = if (drawer.open) uiState.conversationSearchQuery.trim() else ""
    val results = rememberConversationResults(
        store = store,
        conversations = uiState.allConversations,
        loading = uiState.conversationsLoading,
        clipKey = drawer.videoScope,
        query = keyword
    )
    val videos = remember(results.items, keyword) {
        results.drawerEntries(keyword).filterKeys { it.videoKey != null }
    }
    val segments = remember(uiState.messages) { buildGeneralSegmentCards(uiState.messages) }
    val history = remember(segments, videos) { segments + videos.keys }
    val context = LocalContext.current
    fun canChangeSegment(): Boolean {
        if (controller.state.value.activeChatTask == null && workspace?.state?.value?.activeChatTask == null) return true
        Toast.makeText(context, "请等待回答完成或停止生成后再操作。", Toast.LENGTH_SHORT).show()
        return false
    }
    fun newGeneralChat() {
        if (!canChangeSegment()) return
        ChatSpeech.stopActive()
        controller.startNewGeneralConversation()
    }
    val autoRead = remember(session != null) { AutoReadControl() }
    val articleDrafts = viewModel<ChatDrafts>(key = "chat-link")
    if (session == null) articleDrafts.article?.let { article ->
        ArticleWorkspace(
            article = article, drafts = articleDrafts, store = store,
            onOpenSettings = onOpenSettings, onExit = { articleDrafts.selectArticle(null) },
            modifier = modifier
        )
        return
    }
    BackHandler(enabled = session != null, onBack = controller::returnToGeneralChat)
    GeneralChatWorkspace(
        title = segments.firstOrNull { it.id == uiState.currentSegmentId }?.title.orEmpty(),
        items = history,
        currentId = session?.conversationId ?: uiState.currentSegmentId,
        videoKey = videoKey,
        drawer = drawer,
        query = uiState.conversationSearchQuery,
        onQueryChange = controller::updateConversationSearchQuery,
        onNew = ::newGeneralChat,
        onOpen = { item ->
            if (canChangeSegment()) {
                ChatSpeech.stopActive()
                if (item.videoKey == null) controller.selectGeneralSegment(item.id)
                else controller.openVideoConversation(videos.getValue(item))
            }
        },
        itemActions = { item ->
            ConversationDeleteButton(item) {
                if (canChangeSegment()) {
                    if (item.videoKey == null) controller.deleteGeneralSegment(item.id)
                    else controller.deleteVideoConversation(videos.getValue(item))
                }
            }
        },
        modifier = modifier,
        historyBusy = results.loading,
        historyEmptyMessage = results.emptyMessage,
        blurSupported = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S,
        showCloseButton = session == null,
        handleBack = { enabled, close -> BackHandler(enabled = enabled, onBack = close) },
        onOpenHistory = controller::refreshAllConversations,
        headerAction = { autoRead.Button() },
        headerFeedback = { autoRead.Feedback() }
    ) {
        if (session != null) {
            ReaderWorkspaceScreen(
                route = session.toRoute(),
                store = store,
                controller = workspace,
                onExitVideo = ::newGeneralChat,
                onOpenSettings = onOpenSettings,
                onOpenAuthLogin = onOpenAuthLogin,
                onOpenConversationHistoryExternal = LocalVideoHistory.current,
                imeVisibleOverride = imeVisibleOverride
            )
        } else {
            GeneralChatPanel(
                controller, store, uiState, onOpenSettings, onNewConversation = ::newGeneralChat,
                imeVisibleOverride = imeVisibleOverride,
                onOpenReading = { target ->
                    when (target) {
                        is ReadingInput.Article -> articleDrafts.selectArticle(target.article)
                        is ReadingInput.Video -> controller.openVideoForChat(
                            ReaderRoute(input = target.input, initialTab = READER_TAB_SUBTITLES, skipAutoOverview = true)
                        )
                    }
                }
            )
        }
    }
}

@Composable
internal fun GeneralChatPanel(
    controller: UnifiedChatController,
    store: ReaderStore,
    uiState: UnifiedChatUiState,
    onOpenSettings: (String) -> Unit,
    modifier: Modifier = Modifier,
    onNewConversation: () -> Unit = controller::startNewGeneralConversation,
    onOpenReading: ((ReadingInput) -> Unit)? = null,
    imeVisibleOverride: Boolean? = null
) {
    val modelPicker = rememberChatModelPicker(store, uiState.aiModelChoices, uiState.settings)
    val conversationId = uiState.activeConversationId
    val visibleMessages = remember(uiState.messages, uiState.currentSegmentId) {
        uiState.messages.filter { it.generalSegmentId() == uiState.currentSegmentId }
    }
    ChatPanel(
        modifier = modifier,
        beforeComposer = {
            if (onOpenReading != null) {
                val text = uiState.currentDraft.text
                remember(text) { sharedReadingTarget(text) }?.let { input ->
                    key(input) { OpenReadingAction(store, input, onOpenReading) }
                }
            }
        },
        compactionTarget = if (uiState.pendingManualSegment) null
            else ChatCompactionTarget(store.host, GENERAL_CHAT_CONTEXT_KEY, conversationId, uiState.currentSegmentId),
        dictationTarget = DictationTarget(store.host, uiState.editorId) {
            controller.state.value.takeIf {
                controller.videoWorkspace.value == null && it.editorId == uiState.editorId
            }?.currentDraft
        },
        input = ChatPanelInput(
            quizHistory = store.quizzes.forConversation(GENERAL_CHAT_CONTEXT_KEY, conversationId),
            attachmentLoader = rememberTextAttachmentLoader(store, uiState.settings.options.textAttachments),
            sendOnEnter = uiState.settings.chatSendOnEnter,
            followUps = controller.followUpActions(),
            messages = visibleMessages,
            onConfigureAi = if (modelPicker.active != null) null else {
                { onOpenSettings(SettingsSection.AI_PROVIDERS.wireKey) }
            },
            conversationReady = uiState.conversationReady,
            activeChatTask = uiState.activeChatTask,
            chatStream = controller.chatStream,
            completedReplies = controller.completedReplies,
            draft = uiState.currentDraft,
            onDraftChange = controller::updateDraft,
            modelPicker = modelPicker,
            onModelSelect = controller::selectChatModel,
            onThinkingLevelChange = controller::selectThinkingLevel,
            errorMessage = uiState.errorMessage,
            costGuardMessage = uiState.costGuardMessage,
            onSendMessage = { controller.sendMessage() },
            onEditAndResend = controller::editAndResendMessage,
            onRegenerate = controller::regenerateMessage,
            onConfirmCostGuard = controller::confirmCostGuard,
            onDismissCostGuard = controller::dismissCostGuard,
            onCancelTask = controller::cancelTask,
            onNewConversation = onNewConversation,
            isVideoContext = false,
            autoFocusInput = false,
            imeVisibleOverride = imeVisibleOverride
        )
    )
}

@Composable
private fun OpenReadingAction(store: ReaderStore, input: String, open: (ReadingInput) -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    BiliSecondaryButton(
        text = "打开伴读",
        onClick = {
            busy = true
            scope.launch {
                try {
                    store.resolveReadingInput(input).onSuccess(open).onFailure { error ->
                        Toast.makeText(context, error.message ?: "无法读取链接，请检查地址后重试。", Toast.LENGTH_LONG).show()
                    }
                } finally {
                    busy = false
                }
            }
        },
        busy = busy,
        modifier = Modifier.padding(horizontal = BiliScriptTheme.pageGutter).testTag("chat_open_reading")
    )
}

@Composable
internal fun UnifiedChatTopBar(
    onOpenHistory: () -> Unit,
    onNewConversation: () -> Unit,
    autoRead: AutoReadControl,
    modifier: Modifier = Modifier,
    center: @Composable () -> Unit
) {
    ChatWorkspaceTopBar(
        onOpenHistory = onOpenHistory,
        onNewConversation = onNewConversation,
        headerAction = { autoRead.Button() },
        video = true,
        modifier = modifier,
        center = center
    )
}
