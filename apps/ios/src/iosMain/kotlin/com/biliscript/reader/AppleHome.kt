package com.biliscript.reader

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import com.biliscript.mobile.theme.*

private val shelves = listOf(
    BiliSegmentOption(0, "最近"),
    BiliSegmentOption(1, "收藏"),
    BiliSegmentOption(2, "对话")
)

@Composable
internal fun AppleHome(
    archive: VideoArchive?, sharedLink: String?, loading: Boolean, error: String?,
    progress: String?, onTranscribe: (() -> Unit)?,
    onRead: (String?, String?) -> Unit, onShare: (String) -> Unit,
    onCancel: () -> Unit, onFinish: () -> Unit, onModels: () -> Unit, onAppearance: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    val focus = LocalFocusManager.current
    var input by remember { mutableStateOf(sharedLink.orEmpty()) }
    var query by remember { mutableStateOf("") }
    var shelf by remember { mutableIntStateOf(0) }
    var videos by remember { mutableStateOf(emptyList<LibraryItem>()) }
    var failure by remember { mutableStateOf<String?>(null) }
    var removing by remember { mutableStateOf<LibraryItem?>(null) }
    fun refresh() {
        archive?.refresh()
        videos = archive?.videos.orEmpty()
        failure = archive?.error
    }
    LaunchedEffect(archive) { refresh() }
    LazyColumn(
        Modifier.fillMaxSize().imePadding(),
        contentPadding = PaddingValues(BiliScriptTheme.pageGutter),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
    ) {
        item {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text("BiliScript", Modifier.weight(1f), style = MaterialTheme.typography.headlineLarge)
                BiliTouchIconButton(
                    onClick = onAppearance, contentDescription = "外观与阅读",
                    modifier = Modifier.testTag("appearance-settings")
                ) { Icon(ReaderIcons.palette, contentDescription = null) }
                TextButton(onClick = onModels, enabled = !loading, modifier = Modifier.testTag("model-settings")) { Text("模型") }
                if (sharedLink != null) TextButton(onClick = onFinish) { Text("完成") }
            }
        }
        item {
            BiliInputField(
                value = input, onValueChange = { input = it; onCancel() }, placeholder = "B 站视频链接或编号",
                inputTestTag = "video-link", enabled = !loading && sharedLink == null,
                modifier = Modifier.fillMaxWidth()
            )
        }
        item {
            Row(horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)) {
                if (loading) {
                    BiliSecondaryButton(if (progress == null) "取消读取" else "停止转写", onCancel, Modifier.fillMaxWidth())
                } else {
                    BiliPrimaryButton(
                        "阅读", { focus.clearFocus(); onRead(input, null) },
                        Modifier.weight(1f).testTag("chat")
                    )
                    BiliSecondaryButton(
                        "发给 AI", { focus.clearFocus(); onShare(input) },
                        Modifier.weight(1f).testTag("forward")
                    )
                }
            }
        }
        if (error != null) item { Text(error, Modifier.testTag("video-error"), color = colors.danger) }
        if (progress != null) item { BiliStatusDot(progress, tone = BiliStatusTone.ACCENT) }
        if (!loading && onTranscribe != null) item {
            BiliPrimaryButton("语音转写", onTranscribe, Modifier.fillMaxWidth().testTag("transcribe"))
        }
        if (archive != null) {
            item {
                BiliSegmentedControl(shelves, shelf, { shelf = it }, Modifier.fillMaxWidth())
            }
            if (videos.isNotEmpty()) item {
                BiliInputField(query, { query = it }, "搜索书架", Modifier.fillMaxWidth(), inputTestTag = "shelf-search")
            }
            failure?.let { item { Text(it, color = colors.danger) } }
            val matches = videos.filter {
                val included = when (shelf) {
                    1 -> it.favorite
                    2 -> it.conversationTrack != null
                    else -> it.recent
                }
                included && listOf(it.title, it.author, it.preview).any { text -> text.contains(query.trim(), true) }
            }.let { if (shelf == 2) it.sortedByDescending(LibraryItem::updated) else it }
            if (matches.isEmpty()) item {
                BiliEmptyStateText(if (query.isBlank()) "暂无记录" else "没有匹配的视频")
            }
            items(matches, key = LibraryItem::clip) { video ->
                var menu by remember { mutableStateOf(false) }
                BiliSurfaceCard(onClick = {
                    if (!loading) {
                        input = video.url
                        onRead(video.url, video.conversationTrack.takeIf { shelf == 2 })
                    }
                }) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(video.title, style = BiliScriptTheme.typography.listTitle,
                                maxLines = 2, overflow = TextOverflow.Ellipsis)
                            Text(if (shelf == 2) video.preview else video.author,
                                style = BiliScriptTheme.typography.listMetadata, color = colors.textSecondary,
                                maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        Box {
                            TextButton(enabled = !loading, onClick = { menu = true }) { Text("更多") }
                            DropdownMenu(menu, onDismissRequest = { menu = false }) {
                                DropdownMenuItem(text = { Text(if (video.favorite) "取消收藏" else "收藏") }, onClick = {
                                    menu = false
                                    archive.toggleFavorite(video.clip)
                                    refresh()
                                })
                                if (video.recent) DropdownMenuItem(text = { Text("从最近移除") }, onClick = {
                                    menu = false
                                    archive.hideRecent(video.clip)
                                    refresh()
                                })
                                DropdownMenuItem(text = { Text("删除", color = colors.danger) }, onClick = {
                                    menu = false
                                    removing = video
                                })
                            }
                        }
                    }
                }
            }
            item {
                TextButton(onClick = { onRead(null, null) }, enabled = !loading) { Text("打开离线双语样本") }
            }
        }
    }
    removing?.let { video ->
        AlertDialog(
            onDismissRequest = { removing = null },
            title = { Text("删除《${video.title}》？") },
            text = { Text("本机保存的阅读进度、标记、转写字幕和对话将一起删除。") },
            confirmButton = {
                TextButton(onClick = {
                    archive?.deleteVideo(video.clip)
                    removing = null
                    refresh()
                }) { Text("删除", color = colors.danger) }
            },
            dismissButton = { TextButton(onClick = { removing = null }) { Text("取消") } }
        )
    }
}
