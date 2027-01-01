package com.biliscript.android.ui.home

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.android.store.LibraryItem
import com.biliscript.android.store.LibraryKind
import com.biliscript.android.store.LibrarySnapshot
import com.biliscript.android.store.LibraryTopic
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.store.WorkbenchLibrary
import com.biliscript.android.ui.navigation.LocalBottomOverlayPadding
import com.biliscript.mobile.chat.ConversationSearchField
import com.biliscript.mobile.theme.BiliConfirmDialog
import com.biliscript.mobile.theme.BiliEmptyStateText
import com.biliscript.mobile.theme.BiliInputField
import com.biliscript.mobile.theme.BiliLazyColumn
import com.biliscript.mobile.theme.BiliPrimaryButton
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliSegmentOption
import com.biliscript.mobile.theme.BiliSegmentedControl
import com.biliscript.mobile.theme.BiliSubpageScaffold
import com.biliscript.mobile.theme.BiliTouchIconButton
import com.biliscript.mobile.theme.ReaderIcons
import com.biliscript.mobile.theme.dialogShape
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

private enum class Section { ALL, SAVED, TOPICS }

private val sections = listOf(
    BiliSegmentOption(Section.ALL, "全部"),
    BiliSegmentOption(Section.SAVED, "收藏", "library_saved"),
    BiliSegmentOption(Section.TOPICS, "专题", "library_topics")
)

@Composable
internal fun LibraryScreen(
    store: ReaderStore,
    onBack: () -> Unit,
    onOpenVideo: (LibraryItem) -> Unit,
    onQuote: suspend (String, Int) -> Unit
) {
    val library = remember(store) { WorkbenchLibrary(store.host.storage) }
    val scope = rememberCoroutineScope()
    var query by rememberSaveable { mutableStateOf("") }
    var section by rememberSaveable { mutableStateOf(Section.ALL) }
    var topicId by rememberSaveable { mutableStateOf<String?>(null) }
    var selected by rememberSaveable { mutableStateOf(emptyList<String>()) }
    var revision by remember { mutableIntStateOf(0) }
    var snapshot by remember { mutableStateOf(LibrarySnapshot(emptyList(), emptySet(), emptyList())) }
    var loading by remember { mutableStateOf(true) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var preview by remember { mutableStateOf<Pair<LibraryItem, String>?>(null) }
    var creating by rememberSaveable { mutableStateOf(false) }
    var deleting by remember { mutableStateOf<LibraryTopic?>(null) }
    val state = rememberLazyListState()
    val colors = BiliScriptTheme.colors
    val topic = snapshot.topics.find { it.id == topicId }
    val pickingTopic = section == Section.TOPICS && topic == null

    LaunchedEffect(query, revision) {
        loading = true
        error = null
        try {
            snapshot = library.load(query)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            error = "无法读取本地资料，请返回后重试。"
        } finally {
            loading = false
        }
    }
    LaunchedEffect(query, section, topicId) { state.scrollToItem(0) }

    fun execute(action: suspend () -> Unit) {
        if (busy) return
        busy = true
        error = null
        scope.launch {
            try {
                action()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (e: Exception) {
                error = (e as? IllegalArgumentException)?.message ?: (e as? IllegalStateException)?.message
                    ?: "无法更新资料，请检查设备存储后重试。"
            } finally {
                busy = false
            }
        }
    }

    suspend fun resolveSelection(ids: List<String>): List<LibraryItem> {
        val current = library.load().items.associateBy { it.id }
        return ids.map { id -> requireNotNull(current[id]) { "所选资料已更改，请取消选择后重试。" } }
    }

    fun editTopic(action: suspend () -> Unit) = execute {
        action()
        selected = emptyList()
        revision++
    }

    fun back() {
        when {
            selected.isNotEmpty() -> selected = emptyList()
            topic != null -> topicId = null
            else -> onBack()
        }
    }
    BackHandler(enabled = selected.isNotEmpty() || topic != null) { back() }
    val visible = remember(section, snapshot, topic) {
        when (section) {
            Section.ALL -> snapshot.items
            Section.SAVED -> snapshot.items.filter { it.id in snapshot.favorites }
            Section.TOPICS -> snapshot.items.filter { topic?.itemIds?.contains(it.id) == true }
        }
    }

    BiliSubpageScaffold(
        title = topic?.name ?: "我的资料",
        isScrolled = state.canScrollBackward,
        onBack = ::back,
        modifier = Modifier.imePadding().testTag("library_screen")
    ) { inset ->
        Column(
            Modifier.padding(top = inset, bottom = LocalBottomOverlayPadding.current)
                .padding(horizontal = BiliScriptTheme.pageGutter),
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
        ) {
            BiliSegmentedControl(sections, section, { section = it; topicId = null }, enabled = !busy)
            if (!pickingTopic) {
                ConversationSearchField(query, { query = it }, "library_search", "搜索视频、字幕、高亮和对话")
            }
            if (selected.isNotEmpty()) {
                val ids = selected
                SelectionBar(
                    ids.size, snapshot.topics, topic, busy,
                    onCancel = { selected = emptyList() },
                    onCreate = { creating = true },
                    onAdd = { id -> editTopic { library.addTopicItems(id, resolveSelection(ids)) } },
                    onRemove = { id -> editTopic { library.removeTopicItems(id, ids.toSet()) } },
                    onQuote = { execute { onQuote(library.quote(resolveSelection(ids)), ids.size) } }
                )
            } else if (pickingTopic) {
                TextButton(onClick = { creating = true }, enabled = !busy) { Text("新建专题") }
            } else if (topic != null) {
                TextButton(onClick = { deleting = topic }, enabled = !busy) { Text("删除专题", color = colors.danger) }
            }
            error?.let { Text(it, color = colors.danger, style = MaterialTheme.typography.bodyMedium) }
            BiliLazyColumn(
                modifier = Modifier.weight(1f).fillMaxWidth(),
                state = state,
                contentPadding = PaddingValues(bottom = BiliScriptSpacing.section)
            ) {
                if (loading) {
                    item { BiliEmptyStateText("正在读取资料…") }
                } else if (pickingTopic) {
                    if (snapshot.topics.isEmpty()) item { BiliEmptyStateText("选中资料后，可以把它们加入专题。") }
                    items(snapshot.topics, key = { it.id }) { entry ->
                        TextButton(onClick = { query = ""; topicId = entry.id }, modifier = Modifier.fillMaxWidth()) {
                            Text(entry.name, Modifier.weight(1f), overflow = TextOverflow.Ellipsis, maxLines = 2)
                            Text("${entry.itemIds.size} 份", color = colors.textSecondary)
                        }
                    }
                } else {
                    if (visible.isEmpty() && error == null) item {
                        BiliEmptyStateText(when {
                            query.isNotBlank() -> "未找到相关资料"
                            topic != null -> "从「全部」中选择资料加入这个专题。"
                            section == Section.SAVED -> "暂无收藏"
                            else -> "打开视频或开始对话后，就能在这里找到资料。"
                        })
                    }
                    items(visible, key = { it.id }) { source ->
                        LibraryRow(
                            item = source,
                            selected = source.id in selected,
                            saved = source.id in snapshot.favorites,
                            enabled = !busy,
                            toggle = {
                                selected = if (source.id in selected) selected - source.id else selected + source.id
                            },
                            save = { execute { library.toggleFavorite(source); revision++ } },
                            read = { execute { preview = source to library.read(source) } }
                        )
                    }
                }
            }
        }
    }
    if (creating) {
        TopicNameDialog(
            onCancel = { creating = false },
            onSave = { name ->
                creating = false
                val ids = selected
                editTopic { library.createTopic(name, resolveSelection(ids)) }
            }
        )
    }
    deleting?.let { entry ->
        BiliConfirmDialog(
            title = "删除专题「${entry.name}」？", message = "专题中的资料将保留。", confirmLabel = "删除", destructive = true,
            onDismiss = { deleting = null },
            onConfirm = {
                deleting = null
                editTopic { library.deleteTopic(entry.id); topicId = null }
            }
        )
    }
    preview?.let { (item, content) ->
        AlertDialog(
            onDismissRequest = { preview = null },
            shape = colors.dialogShape, containerColor = colors.elevated,
            title = { Text(item.title, maxLines = 2, overflow = TextOverflow.Ellipsis, color = colors.textPrimary) },
            text = {
                val paragraphs = remember(content) { content.lines() }
                BiliLazyColumn {
                    items(paragraphs) { line -> SelectionContainer { Text(line, color = colors.textPrimary) } }
                }
            },
            confirmButton = {
                if (item.kind == LibraryKind.VIDEO && item.input.isNotBlank()) {
                    TextButton(onClick = { preview = null; onOpenVideo(item) }) { Text("打开伴读") }
                }
            },
            dismissButton = { TextButton(onClick = { preview = null }) { Text("关闭") } }
        )
    }
}

@Composable
private fun LibraryRow(
    item: LibraryItem,
    selected: Boolean,
    saved: Boolean,
    enabled: Boolean,
    toggle: () -> Unit,
    save: () -> Unit,
    read: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    val kind = when (item.kind) {
        LibraryKind.VIDEO -> "视频"
        LibraryKind.HIGHLIGHT -> "高亮"
        LibraryKind.CHAT -> "对话"
    }
    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
        BiliTouchIconButton(toggle, if (selected) "取消选择${item.title}" else "选择${item.title}",
            modifier = Modifier.testTag("library_select_${item.id}"), active = selected, enabled = enabled) {
            Icon(if (selected) ReaderIcons.checkBox else ReaderIcons.checkBoxOutlineBlank, null, Modifier.size(22.dp))
        }
        Column(Modifier.weight(1f).clickable(enabled = enabled, onClick = read).padding(vertical = BiliScriptSpacing.item)) {
            Text(item.title, color = colors.textPrimary, style = MaterialTheme.typography.titleSmall,
                maxLines = 2, overflow = TextOverflow.Ellipsis)
            Text(if (item.detail.isBlank()) kind else "$kind · ${item.detail}", color = colors.textSecondary,
                style = MaterialTheme.typography.bodySmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
        BiliTouchIconButton(save, if (saved) "取消收藏${item.title}" else "收藏${item.title}",
            modifier = Modifier.testTag("library_favorite_${item.id}"), active = saved, enabled = enabled) {
            Icon(if (saved) ReaderIcons.bookmarkRemove else ReaderIcons.bookmarkAdd, null, Modifier.size(22.dp))
        }
    }
}

@Composable
private fun SelectionBar(
    count: Int,
    topics: List<LibraryTopic>,
    current: LibraryTopic?,
    busy: Boolean,
    onCancel: () -> Unit,
    onCreate: () -> Unit,
    onAdd: (String) -> Unit,
    onRemove: (String) -> Unit,
    onQuote: () -> Unit
) {
    var menu by remember { mutableStateOf(false) }
    FlowRow(horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)) {
        TextButton(onClick = onCancel, enabled = !busy) { Text("取消 ($count)") }
        Box {
            TextButton(onClick = { menu = true }, enabled = !busy, modifier = Modifier.testTag("library_organize")) {
                Text("加入专题")
            }
            DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                DropdownMenuItem(text = { Text("新建专题") }, onClick = { menu = false; onCreate() })
                topics.filter { it.id != current?.id }.forEach { entry ->
                    DropdownMenuItem(text = { Text(entry.name) }, onClick = { menu = false; onAdd(entry.id) })
                }
                if (current != null) DropdownMenuItem(
                    text = { Text("从当前专题移除") }, onClick = { menu = false; onRemove(current.id) }
                )
            }
        }
        BiliPrimaryButton("提问", onQuote, Modifier.testTag("library_ask"), busy = busy)
    }
}

@Composable
private fun TopicNameDialog(onCancel: () -> Unit, onSave: (String) -> Unit) {
    var name by rememberSaveable { mutableStateOf("") }
    val colors = BiliScriptTheme.colors
    AlertDialog(
        onDismissRequest = onCancel,
        shape = colors.dialogShape, containerColor = colors.elevated,
        title = { Text("新建专题", color = colors.textPrimary) },
        text = { BiliInputField(name, { name = it }, "专题名称", inputTestTag = "library_topic_name") },
        confirmButton = {
            TextButton(onClick = { onSave(name) }, enabled = name.isNotBlank(), modifier = Modifier.testTag("library_create")) {
                Text("创建")
            }
        },
        dismissButton = { TextButton(onClick = onCancel) { Text("取消") } }
    )
}
