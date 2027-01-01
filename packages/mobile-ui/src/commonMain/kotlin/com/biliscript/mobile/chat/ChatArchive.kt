package com.biliscript.mobile.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.navigation.LocalBottomOverlayPadding
import com.biliscript.mobile.theme.BiliLazyColumn
import com.biliscript.mobile.theme.biliSurfaceBorder
import com.biliscript.mobile.theme.biliSurfaceShadow
import com.biliscript.mobile.theme.inputRadius
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliSectionHeader
import com.biliscript.mobile.theme.BiliSegmentOption
import com.biliscript.mobile.theme.BiliSegmentedControl
import com.biliscript.mobile.theme.BiliSurfaceCard
import com.biliscript.mobile.theme.BiliTouchIconButton
import com.biliscript.mobile.theme.ReaderIcons
import com.biliscript.mobile.theme.safeTopPadding
import com.biliscript.mobile.theme.tabularNumberStyle

@Immutable
internal data class ConversationEntry(
    val id: String,
    val title: String,
    val excerpt: String,
    val updatedLabel: String = "",
    val contextTitle: String = "",
    val messageCount: Int? = null,
    val url: String = "",
    val videoKey: String? = null,
    // 核心会折叠空白并截短预览，命中的正文可能没有完整显示在摘录中。
    val matchedQuery: String? = null,
    val createdAtMs: Long = 0L,
    val updatedAtMs: Long = 0L,
    val dateLabel: String = "",
    val searchText: String = ""
) {
    // 不同视频与普通对话允许使用相同 id，列表键还要能由 Android Bundle 保存。
    val listKey: String get() = if (videoKey == null) "chat:$id" else "video:${videoKey.length}:$videoKey:$id"
}

@Composable
internal fun ChatArchive(
    items: List<ConversationEntry>,
    query: String,
    onQueryChange: (String) -> Unit,
    onOpen: (ConversationEntry) -> Unit,
    modifier: Modifier = Modifier,
    itemActions: (@Composable (ConversationEntry) -> Unit)? = null,
    currentId: String? = null,
    loading: Boolean = false,
    error: String? = null,
    emptyMessage: String? = null,
    videoKey: String? = null,
    currentVideoOnly: Boolean = false,
    onFilter: ((Boolean) -> Unit)? = null,
    onNewConversation: (() -> Unit)? = null,
    onClose: (() -> Unit)? = null
) {
    val keyword = query.trim()
    val matches = remember(items, keyword, currentVideoOnly, videoKey) {
        val terms = segmentSearchTerms(keyword)
        if (keyword.isEmpty() && !currentVideoOnly) items else items.filter {
            if (currentVideoOnly && it.videoKey != videoKey) return@filter false
            if (keyword.isEmpty() || it.matchedQuery == keyword) return@filter true
            if (it.searchText.isNotEmpty()) return@filter it.matchesSegment(terms)
            it.title.contains(keyword, true) || it.excerpt.contains(keyword, true) ||
                it.contextTitle.contains(keyword, true) || it.url.contains(keyword, true)
        }
    }
    val keyboard = LocalSoftwareKeyboardController.current
    ConversationList(
        entries = matches,
        query = query,
        onQueryChange = onQueryChange,
        emptyMessage = emptyMessage ?: when {
            keyword.isNotEmpty() -> "没有找到匹配的对话。"
            currentVideoOnly -> "当前视频暂无历史对话。"
            else -> "暂无历史对话。"
        },
        error = error,
        currentVideoOnly = currentVideoOnly,
        onFilter = onFilter,
        onNewConversation = onNewConversation,
        modifier = modifier.imePadding(),
        loading = loading,
        onClose = onClose
    ) { item ->
        ConversationRow(
            item = item,
            selected = item.id == currentId && item.videoKey == videoKey,
            onSelect = {
                keyboard?.hide()
                onOpen(item)
            },
            actions = { itemActions?.invoke(item) }
        )
    }
}

@Composable
private fun ConversationList(
    entries: List<ConversationEntry>,
    query: String,
    onQueryChange: (String) -> Unit,
    emptyMessage: String,
    modifier: Modifier = Modifier,
    loading: Boolean = false,
    error: String? = null,
    currentVideoOnly: Boolean = false,
    onFilter: ((Boolean) -> Unit)? = null,
    onNewConversation: (() -> Unit)? = null,
    onClose: (() -> Unit)? = null,
    row: @Composable (ConversationEntry) -> Unit
) {
    val colors = BiliScriptTheme.colors
    val bottomOverlayPadding = LocalBottomOverlayPadding.current
    val sections = remember(entries) {
        val (recent, videos) = entries.sortedByDescending { it.updatedAtMs }.partition { it.videoKey == null }
        listOf("最近" to recent, "视频会话" to videos).filter { it.second.isNotEmpty() }
    }
    Column(modifier = modifier.fillMaxSize()) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .safeTopPadding()
                .padding(
                    horizontal = BiliScriptTheme.pageGutter,
                    vertical = BiliScriptSpacing.item
                ),
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
        ) {
            if (onFilter == null && onNewConversation != null) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Surface(
                        onClick = onNewConversation,
                        color = colors.card,
                        contentColor = colors.textPrimary,
                        shape = RoundedCornerShape(colors.inputRadius),
                        border = biliSurfaceBorder(colors),
                        modifier = Modifier.weight(1f)
                            .heightIn(min = 46.dp)
                            .biliSurfaceShadow(colors.inputRadius, subtle = true)
                            .testTag("drawer_new_conversation")
                    ) {
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related, Alignment.CenterHorizontally),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            NewChatComposeIcon(colors.textPrimary, Modifier.size(20.dp))
                            Text("新聊天", style = MaterialTheme.typography.labelLarge)
                        }
                    }
                    if (onClose != null) CloseHistoryButton(onClose, general = true)
                }
            } else {
                BiliSectionHeader(
                    title = if (onFilter == null) "全部对话" else "对话历史",
                    trailing = if (onNewConversation != null || entries.isNotEmpty() || onClose != null) {
                        {
                            if (onNewConversation != null) Text(
                                text = "新建对话",
                                color = colors.tintedAccentText,
                                style = MaterialTheme.typography.labelLarge,
                                modifier = Modifier
                                    .clickable(role = Role.Button, onClick = onNewConversation)
                                    .testTag("drawer_new_conversation")
                                    .padding(vertical = BiliScriptSpacing.item)
                            ) else if (entries.isNotEmpty()) {
                                Text(
                                    text = "${entries.size}",
                                    style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                                    color = colors.textFaint
                                )
                            }
                            if (onClose != null) CloseHistoryButton(onClose, general = false)
                        }
                    } else {
                        null
                    }
                )
            }
            if (onFilter != null) {
                BiliSegmentedControl(
                    options = listOf(BiliSegmentOption(false, "全部"), BiliSegmentOption(true, "当前视频")),
                    selected = currentVideoOnly,
                    onSelect = onFilter
                )
            }
            ConversationSearchField(
                query = query,
                onQueryChange = onQueryChange,
                tag = "unified_chat_drawer_search",
                placeholder = if (onFilter == null) "搜索聊天" else "搜索标题、链接或消息正文"
            )
        }

        BiliLazyColumn(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .testTag("unified_chat_drawer_list"),
            contentPadding = PaddingValues(
                start = BiliScriptTheme.pageGutter,
                top = BiliScriptTheme.pageGutter,
                end = BiliScriptTheme.pageGutter,
                bottom = BiliScriptTheme.pageGutter + bottomOverlayPadding
            ),
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
        ) {
            if (error != null) item(key = "drawer_error") {
                Text(error, style = MaterialTheme.typography.bodyMedium, color = colors.danger)
            }
            if (loading && entries.isEmpty()) {
                item(key = "drawer_loading") {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = BiliScriptSpacing.section),
                        contentAlignment = Alignment.Center
                    ) {
                        CircularProgressIndicator(
                            modifier = Modifier.size(22.dp),
                            strokeWidth = 2.dp,
                            color = colors.accent
                        )
                    }
                }
            } else if (entries.isEmpty() && error == null) {
                item(key = "drawer_empty") {
                    BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                        Text(
                            text = emptyMessage,
                            style = MaterialTheme.typography.bodyMedium,
                            color = colors.textSecondary
                        )
                    }
                }
            } else {
                sections.forEach { (title, section) ->
                    if (!currentVideoOnly) item(key = "section:$title") {
                        BiliSectionHeader(title, Modifier.padding(horizontal = BiliScriptSpacing.item))
                    }
                    section.groupBy { it.dateLabel }.forEach { (date, group) ->
                        if (date.isNotEmpty()) item(key = "date:$title:$date") {
                            Text(
                                text = date,
                                style = MaterialTheme.typography.labelLarge,
                                color = colors.textSecondary,
                                modifier = Modifier.padding(horizontal = BiliScriptSpacing.item)
                            )
                        }
                        items(group, key = { it.listKey }) { row(it) }
                    }
                }
            }
        }
    }
}

@Composable
private fun CloseHistoryButton(onClose: () -> Unit, general: Boolean) {
    BiliTouchIconButton(
        onClick = onClose,
        contentDescription = if (general) "收起侧栏" else "关闭全部对话",
        modifier = Modifier.testTag("unified_chat_drawer_close")
    ) {
        Icon(if (general) ReaderIcons.leftPanelClose else ReaderIcons.close, contentDescription = null)
    }
}

@Composable
private fun ConversationRow(
    item: ConversationEntry,
    selected: Boolean,
    onSelect: () -> Unit,
    actions: @Composable () -> Unit
) {
    val colors = BiliScriptTheme.colors

    Column(modifier = Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(14.dp))
                .background(if (selected) colors.accentSoft else Color.Transparent)
                .clickable(role = Role.Button, onClick = onSelect)
                .semantics { this.selected = selected }
                .padding(
                    start = BiliScriptSpacing.item,
                    end = BiliScriptSpacing.detail,
                    top = BiliScriptSpacing.related,
                    bottom = BiliScriptSpacing.related
                )
                .testTag("unified_chat_item_${item.id}"),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
            ) {
                Text(
                    text = item.title.ifBlank { "未命名对话" },
                    style = BiliScriptTheme.typography.historyTitle(selected),
                    color = if (selected) colors.tintedAccentText else colors.textPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                if (item.contextTitle.isNotBlank()) {
                    Text(
                        text = item.contextTitle,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.textSecondary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
                ConversationExcerpt(item.excerpt)
                val meta = buildList {
                    item.messageCount?.let { add("$it 条消息") }
                    if (item.updatedLabel.isNotBlank()) add(item.updatedLabel)
                }.joinToString(" · ")
                if (meta.isNotEmpty()) Text(
                    text = meta,
                    style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                    color = colors.textFaint,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
            actions()
        }
        if (!selected) {
            HorizontalDivider(
                color = colors.divider,
                thickness = 0.5.dp,
                modifier = Modifier.padding(horizontal = BiliScriptSpacing.item)
            )
        }
    }
}
