package com.biliscript.android.ui.chat

import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.biliscript.android.model.ConversationSummaryModel
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.reader.ReaderWorkspaceController
import com.biliscript.android.ui.reader.ReaderWorkspaceUiState
import com.biliscript.mobile.chat.ConversationHistoryPage

@Composable
internal fun VideoChatHistory(
    store: ReaderStore,
    state: ReaderWorkspaceUiState,
    controller: ReaderWorkspaceController,
    onClose: () -> Unit,
    topOverlayPadding: Dp,
    listState: LazyListState
) {
    val clipKey = state.session.clipKey
    var query by rememberSaveable(clipKey) { mutableStateOf("") }
    val results = rememberConversationResults(store, state.conversations, state.conversationsLoading, clipKey, query)
    ChatHistorySubpage(
        results = results,
        query = query,
        onQueryChange = { query = it },
        activeConversationId = state.session.conversationId,
        onSelectConversation = { item ->
            controller.selectConversation(item.id)
            onClose()
        },
        onNewConversation = {
            controller.startNewConversation(switchToChatTab = true)
            onClose()
        },
        onDeleteConversation = controller::deleteConversation,
        topOverlayPadding = topOverlayPadding,
        listState = listState
    )
}

@Composable
internal fun ChatHistorySubpage(
    results: ConversationResults,
    query: String,
    onQueryChange: (String) -> Unit,
    activeConversationId: String,
    onSelectConversation: (ConversationSummaryModel) -> Unit,
    onNewConversation: () -> Unit,
    onDeleteConversation: (String) -> Unit,
    modifier: Modifier = Modifier,
    topOverlayPadding: Dp = 0.dp,
    listState: LazyListState = rememberLazyListState()
) {
    ConversationHistoryPage(
        entries = results.items,
        id = { it.id },
        describe = { it.entry() },
        loading = results.loading,
        emptyMessage = results.emptyMessage,
        query = query,
        onQueryChange = onQueryChange,
        activeConversationId = activeConversationId,
        onSelectConversation = onSelectConversation,
        onNewConversation = onNewConversation,
        onDeleteConversation = onDeleteConversation,
        modifier = modifier,
        topOverlayPadding = topOverlayPadding,
        listState = listState
    )
}
