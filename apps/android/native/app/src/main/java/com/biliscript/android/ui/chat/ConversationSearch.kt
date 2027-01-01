package com.biliscript.android.ui.chat

import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import com.biliscript.android.model.ConversationSummaryModel
import com.biliscript.android.model.GENERAL_CHAT_CONTEXT_KEY
import com.biliscript.android.store.ReaderStore
import com.biliscript.mobile.chat.ConversationEntry
import com.biliscript.mobile.chat.rememberConversationSearch
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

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
    if (loading) return ConversationResults(emptyList(), true, "")
    val matches = rememberConversationSearch(store, conversations, keyword, clipKey) { term, scope ->
        if (scope == null) store.listAllConversations(term).getOrNull()
        else store.listConversations(scope, term).getOrNull()
    }
    return ConversationResults(
        matches.items, matches.loading,
        if (matches.failed) "无法读取本地对话，请清空搜索后重试。" else "没有找到匹配的对话。"
    )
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
    updatedAtMs = updatedAtMs,
    updatedLabel = if (updatedAtMs <= 0L) "" else runCatching { format.format(Date(updatedAtMs)) }.getOrDefault(""),
    url = contextUrl,
    videoKey = contextKey.takeIf { isVideoContext && it.isNotBlank() && it != GENERAL_CHAT_CONTEXT_KEY },
    matchedQuery = matchedQuery
)
