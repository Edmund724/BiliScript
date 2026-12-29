package com.biliscript.mobile.home

import com.biliscript.mobile.settings.VideoOpenMode
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsTopHeight
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.itemsIndexed
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.theme.BiliLazyVerticalGrid
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.biliVerticalScroll
import com.biliscript.mobile.theme.fullWidthItem
import kotlinx.coroutines.launch

@Composable
internal fun CompanionTabContent(
    videoInput: String,
    onVideoInputChange: (String) -> Unit,
    openingSource: OpeningSource?,
    errorMessage: String?,
    onSubmitInput: (String) -> Unit,
    onPasteClipboard: (() -> Unit)?,
    history: List<ShelfItem>?,
    historyKeyword: String,
    onHistoryKeywordChange: (String) -> Unit,
    onOpenHistoryItem: (ShelfItem, ShelfGroup) -> Unit,
    isBookshelfView: Boolean,
    onToggleBookshelfView: (Boolean) -> Unit,
    modifier: Modifier = Modifier,
    bottomPadding: Dp = 0.dp,
    readOnly: Boolean = false,
    libraryActions: LibraryActions? = null,
    onForward: ((String) -> Unit)? = null,
    onCancel: (() -> Unit)? = null,
    progress: String? = null,
    onTranscribe: (() -> Unit)? = null,
    subtitleActions: (@Composable () -> Unit)? = null,
    onOpenSample: (() -> Unit)? = null,
    headerActions: (@Composable () -> Unit)? = null,
    tags: HomeTags = HomeTags(),
    openMode: VideoOpenMode = VideoOpenMode.READER,
    libraryError: String? = null,
    matchingOverviewKeys: Set<String> = emptySet(),
    group: ShelfGroup = ShelfGroup.RECENT,
    onGroupChange: ((ShelfGroup) -> Unit)? = null,
    availableGroups: List<ShelfGroup> = emptyList(),
    recentEmptyText: String = "也可以在 B 站分享视频时选择 BiliScript",
    onDeleteHistory: ((String) -> Unit)? = null,
    onOpenInReader: ((String) -> Unit)? = null,
    searchShortcut: @Composable (() -> Unit) -> Unit = { _ -> },
    backHandler: @Composable (Boolean, () -> Unit) -> Unit = { _, _ -> },
    coverBitmap: @Composable (String) -> ImageBitmap? = { null }
) {
    val colors = BiliScriptTheme.colors
    val keyboard = LocalSoftwareKeyboardController.current
    val filteredByHost = libraryActions == null
    val records = remember(history, group, filteredByHost, historyKeyword, matchingOverviewKeys) {
        if (filteredByHost) history.orEmpty() else history.orEmpty().shelfEntries(group, historyKeyword, matchingOverviewKeys)
    }
    val grouped = !isBookshelfView && records.isNotEmpty()
    val sectionGap = if (grouped) BiliScriptSpacing.item else 0.dp
    val enabled = filteredByHost || openingSource == null
    var searchExpanded by rememberSaveable { mutableStateOf(false) }
    var pendingDeleteItem by remember { mutableStateOf<ShelfItem?>(null) }

    LaunchedEffect(history.isNullOrEmpty()) {
        if (history.isNullOrEmpty() && historyKeyword.isBlank()) searchExpanded = false
    }

    val showSearchBar = searchExpanded || historyKeyword.isNotBlank()
    val showSectionHeader = history != null && (history.isNotEmpty() || showSearchBar || availableGroups.isNotEmpty())
    var requestSearchFocus by remember { mutableStateOf(false) }
    val historyState = rememberLazyGridState()
    val scope = rememberCoroutineScope()
    if (showSectionHeader) {
        searchShortcut {
            searchExpanded = true
            requestSearchFocus = true
            scope.launch { historyState.scrollToItem(0) }
        }
    }

    fun closeSearch() {
        requestSearchFocus = false
        keyboard?.hide()
        searchExpanded = false
        if (historyKeyword.isNotEmpty()) onHistoryKeywordChange("")
    }

    backHandler(showSearchBar, ::closeSearch)

    Surface(
        modifier = modifier
            .fillMaxSize()
            .testTag("home_screen"),
        color = colors.canvas
    ) {
        BoxWithConstraints(
            modifier = Modifier
                .fillMaxSize()
                .imePadding()
                .testTag("companion_tab_screen")
        ) {
            val availableWidth = maxWidth
            val isWide = availableWidth >= 600.dp && history != null
            val topInset = WindowInsets.safeDrawing.only(WindowInsetsSides.Top)
            val gutter = if (isWide) 0.dp else BiliScriptTheme.pageGutter
            val input: @Composable () -> Unit = {
                HomeOmniBar(
                    videoInput = videoInput,
                    onVideoInputChange = onVideoInputChange,
                    openingSource = openingSource,
                    errorMessage = errorMessage,
                    onSubmitInput = onSubmitInput,
                    onPasteClipboard = onPasteClipboard,
                    readOnly = readOnly,
                    onForward = onForward,
                    onCancel = onCancel,
                    progress = progress,
                    onTranscribe = onTranscribe,
                    mode = openMode,
                    tags = tags
                )
                subtitleActions?.invoke()
            }
            val record: @Composable (ShelfItem) -> Unit = { item ->
                HistoryRecord(
                    item = item,
                    bookshelf = isBookshelfView,
                    enabled = enabled,
                    libraryActions = libraryActions,
                    onOpen = {
                        keyboard?.hide()
                        onOpenHistoryItem(item, group)
                    },
                    onRequestDelete = if (onDeleteHistory == null) null else {
                        { pendingDeleteItem = item }
                    },
                    coverBitmap = coverBitmap
                )
            }
            Column(modifier = Modifier.fillMaxSize()) {
                if (isWide) HomeTitleHeader(headerActions)
                Row(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth()
                        .padding(horizontal = if (isWide) BiliScriptSpacing.gutter else 0.dp)
                        .testTag(if (isWide) "home_wide_layout" else "home_compact_layout"),
                    horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.group)
                ) {
                    if (isWide) {
                        val leftPaneWidth = ((availableWidth - BiliScriptSpacing.gutter * 2 - BiliScriptSpacing.group) * 0.44f)
                            .coerceIn(260.dp, 380.dp)
                        Column(
                            modifier = Modifier
                                .width(leftPaneWidth)
                                .fillMaxHeight()
                                .biliVerticalScroll()
                                .padding(
                                    top = BiliScriptSpacing.related,
                                    bottom = bottomPadding + BiliScriptSpacing.section
                                )
                        ) {
                            input()
                        }
                    }

                    BiliLazyVerticalGrid(
                        columns = if (grouped) GridCells.Fixed(1) else GridCells.Adaptive(140.dp),
                        rowSpacing = if (grouped) 0.dp else BiliScriptSpacing.item,
                        state = historyState,
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxHeight()
                            .consumeWindowInsets(topInset)
                            .testTag("home_history_list"),
                        contentPadding = PaddingValues(
                            start = gutter,
                            end = gutter,
                            top = if (isWide) BiliScriptSpacing.detail else topInset.asPaddingValues().calculateTopPadding(),
                            bottom = bottomPadding + BiliScriptSpacing.section
                        )
                    ) {
                        if (!isWide) {
                            fullWidthItem(key = "home_header_and_omni") {
                                Column(modifier = Modifier.fillMaxWidth().padding(bottom = sectionGap)) {
                                    HomeTitleHeader(headerActions)
                                    Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
                                    input()
                                }
                            }
                        }

                        if (showSectionHeader) {
                            fullWidthItem(key = "history_header") {
                                HomeHistorySectionBar(
                                    modifier = Modifier.padding(
                                        top = if (isWide) 0.dp else BiliScriptSpacing.section - BiliScriptSpacing.item,
                                        bottom = sectionGap
                                    ),
                                    searchExpanded = showSearchBar,
                                    onOpenSearch = {
                                        requestSearchFocus = true
                                        searchExpanded = true
                                    },
                                    requestSearchFocus = requestSearchFocus,
                                    onFocusRequested = { requestSearchFocus = false },
                                    onCloseSearch = ::closeSearch,
                                    isBookshelfView = isBookshelfView,
                                    onToggleBookshelfView = { onToggleBookshelfView(!isBookshelfView) },
                                    keyword = historyKeyword,
                                    onKeywordChange = onHistoryKeywordChange,
                                    group = group,
                                    availableGroups = availableGroups,
                                    onGroupChange = onGroupChange,
                                    enabled = enabled,
                                    searchTag = tags.search
                                )
                            }
                        }
                        if (libraryError != null) {
                            fullWidthItem(key = "history_error") {
                                Text(libraryError, modifier = Modifier.padding(bottom = sectionGap), color = colors.danger)
                            }
                        }
                        if (history != null) {
                            if (records.isEmpty()) {
                                fullWidthItem(key = "history_empty") {
                                    HomeEmptyState(
                                        hasKeyword = historyKeyword.isNotBlank(), group = group,
                                        recentEmptyText = recentEmptyText
                                    )
                                }
                            } else if (isBookshelfView) {
                                items(records, key = { it.clipKey }) { item -> record(item) }
                            } else {
                                itemsIndexed(records, key = { _, item -> item.clipKey }) { index, item ->
                                    GroupedHistoryListCell(first = index == 0, last = index == records.lastIndex) {
                                        record(item)
                                    }
                                }
                            }
                        }
                        if (onOpenSample != null) {
                            fullWidthItem(key = "offline_sample") {
                                TextButton(onClick = onOpenSample, enabled = openingSource == null, modifier = Modifier.padding(top = sectionGap)) {
                                    Text("打开离线双语样本")
                                }
                            }
                        }
                    }
                }
            }
            if (!isWide && historyState.canScrollBackward) {
                Spacer(
                    Modifier.fillMaxWidth()
                        .windowInsetsTopHeight(topInset)
                        .background(Brush.verticalGradient(listOf(colors.canvas, colors.canvas.copy(alpha = 0.8f))))
                )
            }
        }
    }

    pendingDeleteItem?.let { target ->
        if (onDeleteHistory != null) {
            AlertDialog(
                onDismissRequest = { pendingDeleteItem = null },
                containerColor = colors.card,
                titleContentColor = colors.textPrimary,
                textContentColor = colors.textSecondary,
                title = {
                    Text(
                        text = if (onOpenInReader == null) "移除伴读记录" else "伴读记录",
                        style = MaterialTheme.typography.titleMedium
                    )
                },
                text = {
                    Text(
                        text = "移除「${target.title.ifBlank { target.input }}」的伴读记录会保留高亮和对话。",
                        style = MaterialTheme.typography.bodyMedium
                    )
                },
                confirmButton = {
                    TextButton(
                        onClick = {
                            pendingDeleteItem = null
                            onDeleteHistory(target.clipKey)
                        },
                        modifier = Modifier.testTag("home_history_delete_confirm")
                    ) {
                        Text(
                            text = "移除",
                            color = colors.danger,
                            style = MaterialTheme.typography.labelLarge
                        )
                    }
                },
                dismissButton = {
                    if (onOpenInReader != null) {
                        TextButton(onClick = {
                            pendingDeleteItem = null
                            onOpenInReader(target.input)
                        }) { Text("在 BiliScript 内打开") }
                    }
                    TextButton(
                        onClick = { pendingDeleteItem = null },
                        modifier = Modifier.testTag("home_history_delete_cancel")
                    ) {
                        Text(
                            text = "取消",
                            color = colors.textSecondary,
                            style = MaterialTheme.typography.labelLarge
                        )
                    }
                }
            )
        }
    }
}
