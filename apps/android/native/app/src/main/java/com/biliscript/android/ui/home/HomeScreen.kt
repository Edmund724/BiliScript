package com.biliscript.android.ui.home

import android.view.KeyEvent
import androidx.activity.compose.BackHandler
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
import com.biliscript.android.VideoOpenMode
import com.biliscript.android.sharedVideoTarget
import com.biliscript.android.model.HistoryItem
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.navigation.CtrlShortcut
import com.biliscript.android.ui.navigation.LocalBottomOverlayPadding
import com.biliscript.android.ui.navigation.LocalOpenInReader
import com.biliscript.mobile.home.CompanionTabContent as SharedCompanionTabContent
import com.biliscript.mobile.home.OpeningSource
import com.biliscript.mobile.home.ShelfItem
import com.biliscript.mobile.home.VideoCoverThumbnail as SharedVideoCoverThumbnail
import kotlinx.coroutines.launch

@Composable
internal fun HomeScreen(
    store: ReaderStore,
    onOpenReader: (input: String, clipKey: String) -> Unit,
    @Suppress("UNUSED_PARAMETER") onOpenSettings: (initialGroup: String) -> Unit = {},
    @Suppress("UNUSED_PARAMETER") onOpenAuthLogin: () -> Unit = {}
) {
    CompanionTabScreen(
        store = store,
        onOpenVideo = onOpenReader
    )
}

@Composable
internal fun CompanionTabScreen(
    store: ReaderStore,
    onOpenVideo: (input: String, clipKey: String) -> Unit,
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

    fun openVideo(input: String, source: OpeningSource) {
        val trimmed = input.trim()
        if (trimmed.isEmpty()) {
            errorMessage = "请输入 B 站视频链接、短链或 BV/av 号。"
            return
        }
        if (openingSource != null) return
        if (store.videoOpening.value?.mode != VideoOpenMode.READER) {
            onOpenVideo(trimmed, "")
            return
        }
        openingSource = source
        errorMessage = null
        scope.launch {
            val result = store.openVideo(trimmed)
            openingSource = null
            result.onSuccess { snapshot ->
                store.refreshHistory(historyKeyword)
                onOpenVideo(trimmed, snapshot.clipKey)
            }.onFailure { error ->
                errorMessage = error.message?.takeIf { it.isNotBlank() }
                    ?: "无法打开该视频，请检查链接或网络后重试。"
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
                if (store.videoOpening.value?.mode != VideoOpenMode.READER) openVideo(value, OpeningSource.CLIPBOARD)
            }.onFailure { error ->
                errorMessage = error.message?.takeIf { it.isNotBlank() }
                    ?: "剪贴板中未找到 B 站视频，请复制视频链接或编号后重试。"
            }
        }
    }

    CompanionTabContent(
        openMode = opening?.mode ?: VideoOpenMode.SHARE,
        videoInput = videoInput,
        onVideoInputChange = {
            videoInput = it
            if (errorMessage != null) errorMessage = null
        },
        openingSource = openingSource,
        errorMessage = errorMessage,
        onSubmitInput = { openVideo(sharedVideoTarget(it) ?: it, OpeningSource.INPUT) },
        onPasteClipboard = ::pasteFromClipboard,
        history = history,
        historyKeyword = historyKeyword,
        onHistoryKeywordChange = { historyKeyword = it },
        onOpenHistoryItem = { item -> openVideo(item.input, OpeningSource.EXTERNAL) },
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
    modifier: Modifier = Modifier
) {
    val items = remember(history) {
        history.map { item ->
            ShelfItem(
                clipKey = item.clipKey,
                input = item.input,
                title = item.title,
                author = item.author,
                coverUrl = item.coverUrl,
                excerpt = item.excerpt,
                hasOverview = item.hasOverview,
                hasChat = item.hasChat
            )
        }
    }
    SharedCompanionTabContent(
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
