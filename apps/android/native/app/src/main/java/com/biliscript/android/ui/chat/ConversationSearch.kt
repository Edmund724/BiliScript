package com.biliscript.android.ui.chat

import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.android.R
import com.biliscript.android.model.ConversationSummaryModel
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.theme.BiliInputField
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliTouchIconButton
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

@Composable
internal fun ConversationSearchField(query: String, onQueryChange: (String) -> Unit, tag: String) {
    val colors = BiliScriptTheme.colors
    BiliInputField(
        value = query,
        onValueChange = onQueryChange,
        placeholder = "搜索标题、链接或消息正文",
        inputTestTag = tag,
        leading = {
            Icon(
                painter = painterResource(R.drawable.ms_search),
                contentDescription = null,
                tint = colors.textFaint,
                modifier = Modifier.size(19.dp)
            )
        },
        trailing = if (query.isNotEmpty()) {
            {
                BiliTouchIconButton(
                    onClick = { onQueryChange("") },
                    contentDescription = "清空搜索",
                    tint = colors.textSecondary,
                    modifier = Modifier.testTag("${tag}_clear")
                ) {
                    Icon(
                        painter = painterResource(R.drawable.ms_close),
                        contentDescription = null,
                        modifier = Modifier.size(18.dp)
                    )
                }
            }
        } else null
    )
}

@Composable
internal fun ConversationExcerpt(text: String) {
    if (text.isBlank()) return
    Text(
        text = text,
        style = MaterialTheme.typography.bodySmall,
        color = BiliScriptTheme.colors.textSecondary,
        maxLines = 2,
        overflow = TextOverflow.Ellipsis
    )
}
