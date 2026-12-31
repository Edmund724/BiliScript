package com.biliscript.android.ui.chat

import android.os.Build
import androidx.activity.compose.BackHandler
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import com.biliscript.android.model.GENERAL_CHAT_CONTEXT_KEY
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.reader.ReaderWorkspaceScreen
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
    val history = remember(results.items, keyword) { results.drawerEntries(keyword) }
    val autoRead = remember(session != null) { AutoReadControl() }

    GeneralChatWorkspace(
        title = uiState.activeConversationTitle,
        items = remember(history) { history.keys.toList() },
        currentId = session?.conversationId ?: uiState.activeConversationId,
        videoKey = videoKey,
        drawer = drawer,
        query = uiState.conversationSearchQuery,
        onQueryChange = controller::updateConversationSearchQuery,
        onNew = controller::startNewGeneralConversation,
        onOpen = { controller.openConversation(history.getValue(it)) },
        itemActions = { item ->
            ConversationDeleteButton(item) { controller.deleteConversation(history.getValue(item)) }
        },
        modifier = modifier,
        historyBusy = results.loading,
        historyEmptyMessage = results.emptyMessage,
        blurSupported = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S,
        showCloseButton = false,
        handleBack = { enabled, close -> BackHandler(enabled = enabled, onBack = close) },
        onOpenHistory = controller::refreshAllConversations,
        headerAction = { autoRead.Button() },
        headerFeedback = { autoRead.Feedback() },
        readOnlyArchive = uiState.isReadOnlyArchive
    ) {
        if (session != null) {
            ReaderWorkspaceScreen(
                route = session.toRoute(),
                store = store,
                controller = workspace,
                onExitVideo = controller::startNewGeneralConversation,
                onOpenSettings = onOpenSettings,
                onOpenAuthLogin = onOpenAuthLogin,
                onOpenConversationHistoryExternal = LocalVideoHistory.current,
                imeVisibleOverride = imeVisibleOverride
            )
        } else {
            GeneralChatPanel(controller, store, uiState, onOpenSettings, imeVisibleOverride = imeVisibleOverride)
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
    imeVisibleOverride: Boolean? = null
) {
    val modelPicker = rememberChatModelPicker(store, uiState.aiModelChoices, uiState.settings)
    val conversationId = uiState.activeConversationId
    ChatPanel(
        modifier = modifier,
        compactionTarget = ChatCompactionTarget(store.host, GENERAL_CHAT_CONTEXT_KEY, conversationId),
        dictationTarget = DictationTarget(store.host, conversationId) {
            controller.state.value.takeIf {
                controller.videoWorkspace.value == null && it.activeConversationId == conversationId
            }?.currentDraft
        },
        input = ChatPanelInput(
            quizHistory = store.quizzes.forConversation(GENERAL_CHAT_CONTEXT_KEY, conversationId),
            attachmentLoader = rememberTextAttachmentLoader(store, uiState.settings.options.textAttachments),
            sendOnEnter = uiState.settings.chatSendOnEnter,
            followUps = controller.followUpActions(),
            messages = uiState.messages,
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
            errorMessage = if (uiState.isReadOnlyArchive) {
                "该旧通用对话为只读归档，点击右上角返回「通用对话」继续提问。"
            } else uiState.errorMessage,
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
        modifier = modifier,
        center = center
    )
}
