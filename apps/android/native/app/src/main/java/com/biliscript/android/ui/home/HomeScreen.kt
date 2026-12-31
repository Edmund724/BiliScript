package com.biliscript.android.ui.home

import android.view.KeyEvent
import androidx.activity.compose.BackHandler
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.lifecycle.viewmodel.compose.viewModel
import com.biliscript.android.VideoOpenMode
import com.biliscript.android.ui.chat.ChatDrafts
import com.biliscript.android.ui.reader.ArticleWorkspace
import com.biliscript.mobile.core.ReadingInput
import com.biliscript.android.sharedReadingTarget
import com.biliscript.android.model.HistoryItem
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.navigation.CtrlShortcut
import com.biliscript.android.ui.navigation.LocalBottomOverlayPadding
import com.biliscript.android.ui.navigation.LocalOpenInReader
import com.biliscript.mobile.home.CompanionTabContent as SharedCompanionTabContent
import com.biliscript.mobile.home.OpeningSource
import com.biliscript.mobile.home.ShelfItem
import com.biliscript.mobile.home.VideoCoverThumbnail as SharedVideoCoverThumbnail
import com.biliscript.mobile.theme.BiliSecondaryButton
import kotlinx.coroutines.launch

@Composable
internal fun HomeScreen(
    store: ReaderStore,
    onOpenReader: (input: String, clipKey: String) -> Unit,
    onOpenSettings: (initialGroup: String) -> Unit = {},
    @Suppress("UNUSED_PARAMETER") onOpenAuthLogin: () -> Unit = {}
) {
    CompanionTabScreen(
        store = store,
        onOpenVideo = onOpenReader,
        onOpenSettings = onOpenSettings
    )
}

@Composable
internal fun CompanionTabScreen(
    store: ReaderStore,
    onOpenVideo: (input: String, clipKey: String) -> Unit,
    onOpenSettings: (String) -> Unit,
    onOpenLibrary: (() -> Unit)? = null,
    onOpenTasks: (() -> Unit)? = null,
    modifier: Modifier = Modifier
) {
    val scope = rememberCoroutineScope()
    val history by store.history.collectAsState()
    val opening by store.videoOpening.collectAsState()
    val isBookshelfView by store.homeBookshelfView.collectAsState()

    var videoInput by rememberSaveable { mutableStateOf("") }
    var historyKeyword by rememberSaveable { mutableStateOf("") }
    var openingSource by remember { mutableStateOf<OpeningSource?>(null) }
    var errorMessage by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(historyKeyword) {
        store.refreshHistory(historyKeyword)
    }

    val articleDrafts = viewModel<ChatDrafts>(key = "article")
    articleDrafts.article?.let { article ->
        ArticleWorkspace(
            article = article,
            drafts = articleDrafts,
            store = store,
            onOpenSettings = onOpenSettings,
            onExit = { articleDrafts.selectArticle(null) },
            modifier = modifier
        )
        return
    }

    fun openInput(input: String, source: OpeningSource) {
        val trimmed = input.trim()
        if (trimmed.isEmpty()) {
            errorMessage = "请输入 B 站图文链接、视频链接、短链或 BV/av 号。"
            return
        }
        if (openingSource != null) return
        openingSource = source
        errorMessage = null
        scope.launch {
            try {
                val target = store.resolveReadingInput(trimmed).getOrElse {
                    errorMessage = it.message
                    return@launch
                }
                when (target) {
                    is ReadingInput.Article -> articleDrafts.selectArticle(target.article)
                    is ReadingInput.Video -> {
                        if (store.videoOpening.value?.mode != VideoOpenMode.READER) {
                            onOpenVideo(target.input, "")
                            return@launch
                        }
                        store.openVideo(target.input).onSuccess { snapshot ->
                            store.refreshHistory(historyKeyword)
                            onOpenVideo(target.input, snapshot.clipKey)
                        }.onFailure { error ->
                            errorMessage = error.message?.takeIf { it.isNotBlank() }
                                ?: "无法打开该视频，请检查链接或网络后重试。"
                        }
                    }
                }
            } finally {
                openingSource = null
            }
        }
    }

    fun pasteFromClipboard() {
        if (openingSource != null) return
        openingSource = OpeningSource.CLIPBOARD
        errorMessage = null
        scope.launch {
            val pasted = store.pasteVideoFromClipboard()
            openingSource = null
            pasted.onSuccess { value ->
                videoInput = value
                if (store.videoOpening.value?.mode != VideoOpenMode.READER) openInput(value, OpeningSource.CLIPBOARD)
            }.onFailure { error ->
                errorMessage = error.message?.takeIf { it.isNotBlank() }
                    ?: "剪贴板中未找到 B 站内容，请复制图文链接、视频链接或视频编号后重试。"
            }
        }
    }

    CompanionTabContent(
        headerActions = {
            if (onOpenTasks != null) {
                val tasks by store.host.tasks.collectAsState()
                val count = tasks.count { !it.finished }
                TextButton(onClick = onOpenTasks, modifier = Modifier.testTag("open_tasks")) {
                    Text(if (count == 0) "任务" else "任务 $count")
                }
            }
            if (onOpenLibrary != null) {
                BiliSecondaryButton("全部资料", onOpenLibrary, Modifier.testTag("open_library"))
            }
        },
        openMode = opening?.mode ?: VideoOpenMode.SHARE,
        videoInput = videoInput,
        onVideoInputChange = {
            videoInput = it
            if (errorMessage != null) errorMessage = null
        },
        openingSource = openingSource,
        errorMessage = errorMessage,
        onSubmitInput = { openInput(sharedReadingTarget(it) ?: it, OpeningSource.INPUT) },
        onPasteClipboard = ::pasteFromClipboard,
        history = history,
        historyKeyword = historyKeyword,
        onHistoryKeywordChange = { historyKeyword = it },
        onOpenHistoryItem = { item -> openInput(item.input, OpeningSource.EXTERNAL) },
        onDeleteHistory = { clipKey ->
            scope.launch {
                store.deleteHistory(clipKey).onFailure { error ->
                    errorMessage = error.message?.takeIf { it.isNotBlank() }
                        ?: "无法删除历史记录，请稍后重试。"
                }
            }
        },
        isBookshelfView = isBookshelfView,
        onToggleBookshelfView = store::setHomeBookshelfView,
        modifier = modifier
    )
}

@Composable
internal fun CompanionTabContent(
    videoInput: String,
    onVideoInputChange: (String) -> Unit,
    openingSource: OpeningSource?,
    errorMessage: String?,
    onSubmitInput: (String) -> Unit,
    onPasteClipboard: () -> Unit,
    history: List<HistoryItem>,
    historyKeyword: String,
    onHistoryKeywordChange: (String) -> Unit,
    onOpenHistoryItem: (HistoryItem) -> Unit,
    onDeleteHistory: (String) -> Unit,
    isBookshelfView: Boolean = true,
    onToggleBookshelfView: (Boolean) -> Unit = {},
    openMode: VideoOpenMode = VideoOpenMode.READER,
    headerActions: (@Composable () -> Unit)? = null,
    modifier: Modifier = Modifier
) {
    val items = remember(history) {
        history.map { item ->
            ShelfItem(
                clipKey = item.clipKey,
                input = item.input,
                title = if (item.unfinishedAsr) "转写未完成 · ${item.title}" else item.title,
                author = item.author,
                coverUrl = item.coverUrl,
                excerpt = item.excerpt,
                hasOverview = item.hasOverview,
                hasChat = item.hasChat
            )
        }
    }
    SharedCompanionTabContent(
        headerActions = headerActions,
        openMode = openMode,
        videoInput = videoInput,
        onVideoInputChange = onVideoInputChange,
        openingSource = openingSource,
        errorMessage = errorMessage,
        onSubmitInput = onSubmitInput,
        onPasteClipboard = onPasteClipboard,
        history = items,
        historyKeyword = historyKeyword,
        onHistoryKeywordChange = onHistoryKeywordChange,
        onOpenHistoryItem = { entry, _ ->
            history.firstOrNull { it.clipKey == entry.clipKey }?.let(onOpenHistoryItem)
        },
        onDeleteHistory = onDeleteHistory,
        isBookshelfView = isBookshelfView,
        onToggleBookshelfView = onToggleBookshelfView,
        modifier = modifier,
        bottomPadding = LocalBottomOverlayPadding.current,
        onOpenInReader = LocalOpenInReader.current,
        searchShortcut = { open -> CtrlShortcut(KeyEvent.KEYCODE_F, "搜索最近伴读", open) },
        backHandler = { enabled, close -> BackHandler(enabled = enabled, onBack = close) },
        coverBitmap = { rememberBiliCoverBitmap(it) }
    )
}

@Composable
internal fun VideoCoverThumbnail(
    coverUrl: String?,
    cornerRadius: androidx.compose.ui.unit.Dp,
    modifier: Modifier = Modifier,
    fallbackCode: String? = null
) {
    SharedVideoCoverThumbnail(
        coverUrl = coverUrl,
        cornerRadius = cornerRadius,
        modifier = modifier,
        fallbackCode = fallbackCode,
        coverBitmap = { rememberBiliCoverBitmap(it) }
    )
}
