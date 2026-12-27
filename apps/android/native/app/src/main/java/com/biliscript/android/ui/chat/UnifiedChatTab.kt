package com.biliscript.android.ui.chat

import android.os.Build
import androidx.activity.compose.BackHandler
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import com.biliscript.android.model.GENERAL_CHAT_CONTEXT_KEY
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.reader.ReaderWorkspaceScreen
import com.biliscript.mobile.chat.ChatWorkspaceDrawer
import com.biliscript.mobile.chat.ChatWorkspaceTopBar
import com.biliscript.mobile.chat.ConversationDeleteButton
import com.biliscript.mobile.chat.ConversationList
import com.biliscript.mobile.chat.ConversationRow
import com.biliscript.mobile.chat.GeneralChatPage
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
    val keyboard = LocalSoftwareKeyboardController.current
    val uiState by controller.state.collectAsState()
    val workspace by controller.videoWorkspace.collectAsState()
    val session = workspace?.state?.collectAsState()?.value?.session

    val videoKey = session?.clipKey?.takeIf { it.isNotBlank() }
    var currentVideoOnly by rememberSaveable(videoKey) { mutableStateOf(false) }

    ChatWorkspaceDrawer(
        modifier = modifier,
        blurSupported = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S,
        handleBack = { enabled, close -> BackHandler(enabled = enabled, onBack = close) },
        onOpenHistory = controller::refreshAllConversations,
        onCloseHistory = {
            currentVideoOnly = false
            if (uiState.conversationSearchQuery.isNotEmpty()) controller.updateConversationSearchQuery("")
        },
        drawerContent = { drawerOpen, close ->
            val results = rememberConversationResults(
                store = store,
                conversations = uiState.allConversations,
                loading = uiState.conversationsLoading,
                clipKey = if (currentVideoOnly) videoKey else null,
                query = if (drawerOpen) uiState.conversationSearchQuery else ""
            )
            ConversationList(
                entries = results.items,
                key = { "${it.contextKey.ifBlank { GENERAL_CHAT_CONTEXT_KEY }}:${it.id}" },
                query = uiState.conversationSearchQuery,
                onQueryChange = controller::updateConversationSearchQuery,
                emptyMessage = results.emptyMessage,
                loading = results.loading,
                currentVideoOnly = currentVideoOnly,
                onFilter = if (videoKey == null) null else ({ currentVideoOnly = it }),
                onNewConversation = if (session == null) null else ({
                    close()
                    controller.startNewGeneralConversation()
                })
            ) { item ->
                val contextKey = item.contextKey.ifBlank { GENERAL_CHAT_CONTEXT_KEY }
                val entry = remember(item) { item.entry() }
                ConversationRow(
                    item = entry,
                    selected = item.id == (session?.conversationId ?: uiState.activeConversationId) &&
                        contextKey == (session?.clipKey ?: GENERAL_CHAT_CONTEXT_KEY),
                    onSelect = {
                        keyboard?.hide()
                        close()
                        controller.openConversation(item)
                    }
                ) {
                    ConversationDeleteButton(entry) { controller.deleteConversation(item) }
                }
            }
        }
    ) { openHistory ->
        if (session != null) {
            ReaderWorkspaceScreen(
                route = session.toRoute(),
                store = store,
                controller = workspace,
                onExitVideo = controller::startNewGeneralConversation,
                onOpenSettings = onOpenSettings,
                onOpenAuthLogin = onOpenAuthLogin,
                onOpenConversationHistoryExternal = openHistory,
                imeVisibleOverride = imeVisibleOverride
            )
        } else {
            val autoRead = remember { AutoReadControl() }
            GeneralChatPage(
                title = uiState.activeConversationTitle,
                onOpenHistory = openHistory,
                onNew = controller::startNewGeneralConversation,
                headerAction = { autoRead.Button() }
            ) { panel ->
                val modelPicker = rememberChatModelPicker(store, uiState.aiModelChoices, uiState.settings)
                val conversationId = uiState.activeConversationId
                ChatPanel(
                    compactionTarget = ChatCompactionTarget(store.host, GENERAL_CHAT_CONTEXT_KEY, conversationId),
                    dictationTarget = DictationTarget(store.host, conversationId) {
                        controller.state.value.takeIf {
                            controller.videoWorkspace.value == null && it.activeConversationId == conversationId
                        }?.currentDraft
                    },
                    input = ChatPanelInput(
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
                        errorMessage = uiState.errorMessage,
                        costGuardMessage = uiState.costGuardMessage,
                        onSendMessage = { controller.sendMessage() },
                        onEditAndResend = controller::editAndResendMessage,
                        onRegenerate = controller::regenerateMessage,
                        onConfirmCostGuard = controller::confirmCostGuard,
                        onDismissCostGuard = controller::dismissCostGuard,
                        onCancelTask = controller::cancelTask,
                        onNewConversation = controller::startNewGeneralConversation,
                        isVideoContext = false,
                        autoFocusInput = false,
                        imeVisibleOverride = imeVisibleOverride
                    ),
                    modifier = panel
                )
            }
            autoRead.Feedback()
        }
    }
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
