package com.biliscript.android.ui.chat

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import com.biliscript.android.model.ConversationSummaryModel
import com.biliscript.android.model.GENERAL_CHAT_CONTEXT_KEY
import com.biliscript.android.store.ReaderStore
import com.biliscript.mobile.chat.ConversationEntry
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlinx.coroutines.delay

internal data class ConversationResults(
    val items: List<ConversationSummaryModel>,
    val loading: Boolean,
    val emptyMessage: String
)

@Composable
internal fun rememberConversationResults(
    store: ReaderStore,
    conversations: List<ConversationSummaryModel>,
    loading: Boolean,
    clipKey: String?,
    query: String
): ConversationResults {
    val keyword = query.trim()
    if (keyword.isEmpty()) {
        val items = remember(conversations, clipKey) {
            if (clipKey == null) conversations else conversations.filter { it.contextKey == clipKey }
        }
        return ConversationResults(items, loading, if (clipKey == null) "暂无历史对话。" else "当前视频暂无历史对话。")
    }
    val pending = ConversationResults(emptyList(), true, "")
    if (loading) return pending
    var results by remember(store, clipKey, keyword, conversations) { mutableStateOf(pending) }
    LaunchedEffect(store, clipKey, keyword, conversations) {
        delay(200)
        val matches = if (clipKey == null) store.listAllConversations(keyword) else store.listConversations(clipKey, keyword)
        results = matches.fold(
            onSuccess = { ConversationResults(it, false, "没有找到匹配的对话。") },
            onFailure = { ConversationResults(emptyList(), false, "无法读取本地对话，请清空搜索后重试。") }
        )
    }
    return results
}

private fun conversationTimeFormat() = SimpleDateFormat("MM-dd HH:mm", Locale.getDefault())

internal fun ConversationResults.drawerEntries(keyword: String): Map<ConversationEntry, ConversationSummaryModel> {
    if (items.isEmpty()) return emptyMap()
    val format = conversationTimeFormat()
    val match = keyword.ifEmpty { null }
    return items.associateBy { it.entry(format, match) }
}

internal fun ConversationSummaryModel.entry() = entry(conversationTimeFormat(), null)

private fun ConversationSummaryModel.entry(format: SimpleDateFormat, matchedQuery: String?) = ConversationEntry(
    id = id,
    title = title,
    excerpt = excerpt,
    contextTitle = contextTitle.takeIf { isVideoContext && contextKey != GENERAL_CHAT_CONTEXT_KEY }.orEmpty(),
    messageCount = messageCount,
    updatedLabel = if (updatedAtMs <= 0L) "" else runCatching { format.format(Date(updatedAtMs)) }.getOrDefault(""),
    url = contextUrl,
    videoKey = contextKey.takeIf { it.isNotBlank() && it != GENERAL_CHAT_CONTEXT_KEY },
    matchedQuery = matchedQuery
)
