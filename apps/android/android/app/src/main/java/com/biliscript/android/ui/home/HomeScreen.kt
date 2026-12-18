package com.biliscript.android.ui.home

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandHorizontally
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkHorizontally
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.FormatListBulleted
import androidx.compose.material.icons.outlined.ArrowUpward
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.GridView
import androidx.compose.material.icons.outlined.Link
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.Tv
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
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
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import com.biliscript.android.VideoOpenMode
import com.biliscript.android.model.HistoryItem
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.navigation.LocalBottomOverlayPadding
import com.biliscript.android.ui.navigation.LocalOpenInReader
import com.biliscript.android.ui.theme.BiliLazyColumn
import com.biliscript.android.ui.theme.biliVerticalScroll
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.BiliSeamlessTopBar
import com.biliscript.android.ui.theme.BiliStatusDot
import com.biliscript.android.ui.theme.BiliStatusTone
import com.biliscript.android.ui.theme.BiliSurfaceCard
import com.biliscript.android.ui.theme.BiliTouchIconButton
import com.biliscript.android.ui.theme.biliSurfaceBorder
import com.biliscript.android.ui.theme.biliSurfaceShadow
import com.biliscript.android.ui.theme.inputRadius
import com.biliscript.android.ui.theme.tabularNumberStyle
import kotlinx.coroutines.launch

internal enum class OpeningSource {
    INPUT,
    CLIPBOARD,
    EXTERNAL
}

private val BILI_CODE_REGEX = Regex("(BV[0-9A-Za-z]{6,}|av\\d+|ep\\d+|ss\\d+)", RegexOption.IGNORE_CASE)
private val EPISODE_STORAGE_REGEX = Regex("^(?:pgc|cheese)~(\\d+)$", RegexOption.IGNORE_CASE)

internal fun extractVideoDisplayCode(item: HistoryItem): String {
    val parts = item.clipKey.split('|')
    if (parts.size >= 2) {
        val idPart = parts[1].trim()
        EPISODE_STORAGE_REGEX.matchEntire(idPart)?.let { match ->
            return "ep${match.groupValues[1]}"
        }
        BILI_CODE_REGEX.find(idPart)?.let { return it.value }
    }
    BILI_CODE_REGEX.find(item.input)?.let { return it.value }
    return "Bilibili"
}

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
        videoInput = videoInput,
        onVideoInputChange = {
            videoInput = it
            if (errorMessage != null) errorMessage = null
        },
        openingSource = openingSource,
        errorMessage = errorMessage,
        onSubmitInput = { openVideo(videoInput, OpeningSource.INPUT) },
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
    onSubmitInput: () -> Unit,
    onPasteClipboard: () -> Unit,
    history: List<HistoryItem>,
    historyKeyword: String,
    onHistoryKeywordChange: (String) -> Unit,
    onOpenHistoryItem: (HistoryItem) -> Unit,
    onDeleteHistory: (String) -> Unit,
    isBookshelfView: Boolean = true,
    onToggleBookshelfView: (Boolean) -> Unit = {},
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    val keyboard = LocalSoftwareKeyboardController.current
    val bottomOverlayPadding = LocalBottomOverlayPadding.current
    var searchExpanded by rememberSaveable { mutableStateOf(false) }
    var pendingDeleteItem by remember { mutableStateOf<HistoryItem?>(null) }

    LaunchedEffect(history.isEmpty()) {
        if (history.isEmpty() && historyKeyword.isBlank()) {
            searchExpanded = false
        }
    }

    val showSearchBar = searchExpanded || historyKeyword.isNotBlank()
    val showSectionHeader = history.isNotEmpty() || showSearchBar

    fun closeSearch() {
        keyboard?.hide()
        searchExpanded = false
        if (historyKeyword.isNotEmpty()) onHistoryKeywordChange("")
    }

    BackHandler(enabled = showSearchBar, onBack = ::closeSearch)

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
            val isWide = maxWidth >= 600.dp
            if (isWide) {
                val leftPaneWidth = ((maxWidth - BiliScriptSpacing.gutter * 2 - BiliScriptSpacing.group) * 0.44f)
                    .coerceIn(260.dp, 380.dp)
                Column(modifier = Modifier.fillMaxSize()) {
                    HomeTitleHeader()
                    Row(
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxWidth()
                            .padding(horizontal = BiliScriptSpacing.gutter)
                            .testTag("home_wide_layout"),
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.group)
                    ) {
                        Column(
                            modifier = Modifier
                                .width(leftPaneWidth)
                                .fillMaxHeight()
                                .biliVerticalScroll()
                                .padding(
                                    top = BiliScriptSpacing.related,
                                    bottom = bottomOverlayPadding + BiliScriptSpacing.section
                                ),
                            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.group)
                        ) {
                            HomeOmniBar(
                                videoInput = videoInput,
                                onVideoInputChange = onVideoInputChange,
                                openingSource = openingSource,
                                errorMessage = errorMessage,
                                onSubmitInput = onSubmitInput,
                                onPasteClipboard = onPasteClipboard
                            )
                        }

                        BiliLazyColumn(
                            modifier = Modifier
                                .weight(1f)
                                .fillMaxHeight()
                                .testTag("home_history_list"),
                            contentPadding = PaddingValues(
                                top = BiliScriptSpacing.detail,
                                bottom = bottomOverlayPadding + BiliScriptSpacing.section
                            ),
                            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
                        ) {
                            if (showSectionHeader) {
                                item(key = "history_header") {
                                    HomeHistorySectionBar(
                                        searchExpanded = showSearchBar,
                                        onOpenSearch = { searchExpanded = true },
                                        onCloseSearch = ::closeSearch,
                                        isBookshelfView = isBookshelfView,
                                        onToggleBookshelfView = { onToggleBookshelfView(!isBookshelfView) },
                                        keyword = historyKeyword,
                                        onKeywordChange = onHistoryKeywordChange
                                    )
                                }
                            }

                            if (history.isEmpty()) {
                                item(key = "history_empty") {
                                    HomeEmptyState(hasKeyword = historyKeyword.isNotBlank())
                                }
                            } else if (isBookshelfView) {
                                items(
                                    items = history.chunked(2),
                                    key = { row -> row.joinToString("|") { it.clipKey } }
                                ) { rowItems ->
                                    BookshelfGridRow(
                                        rowItems = rowItems,
                                        onOpen = { item ->
                                            keyboard?.hide()
                                            onOpenHistoryItem(item)
                                        },
                                        onRequestDelete = { pendingDeleteItem = it }
                                    )
                                }
                            } else {
                                item(key = "history_grouped_list") {
                                    GroupedHistoryListCard(
                                        items = history,
                                        onOpen = { item ->
                                            keyboard?.hide()
                                            onOpenHistoryItem(item)
                                        },
                                        onRequestDelete = { pendingDeleteItem = it }
                                    )
                                }
                            }
                        }
                    }
                }
            } else {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .testTag("home_compact_layout")
                ) {
                    BiliLazyColumn(
                        modifier = Modifier
                            .fillMaxSize()
                            .testTag("home_history_list"),
                        contentPadding = PaddingValues(
                            start = BiliScriptTheme.pageGutter,
                            end = BiliScriptTheme.pageGutter,
                            bottom = bottomOverlayPadding + BiliScriptSpacing.section
                        ),
                        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
                    ) {
                        item(key = "home_header_and_omni") {
                            Column(
                                modifier = Modifier.fillMaxWidth()
                            ) {
                                HomeTitleHeader()
                                Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
                                HomeOmniBar(
                                    videoInput = videoInput,
                                    onVideoInputChange = onVideoInputChange,
                                    openingSource = openingSource,
                                    errorMessage = errorMessage,
                                    onSubmitInput = onSubmitInput,
                                    onPasteClipboard = onPasteClipboard
                                )
                            }
                        }

                        if (showSectionHeader) {
                            item(key = "history_header") {
                                HomeHistorySectionBar(
                                    modifier = Modifier.padding(top = BiliScriptSpacing.section - BiliScriptSpacing.item),
                                    searchExpanded = showSearchBar,
                                    onOpenSearch = { searchExpanded = true },
                                    onCloseSearch = ::closeSearch,
                                    isBookshelfView = isBookshelfView,
                                    onToggleBookshelfView = { onToggleBookshelfView(!isBookshelfView) },
                                    keyword = historyKeyword,
                                    onKeywordChange = onHistoryKeywordChange
                                )
                            }
                        }

                        if (history.isEmpty()) {
                            item(key = "history_empty") {
                                HomeEmptyState(hasKeyword = historyKeyword.isNotBlank())
                            }
                        } else if (isBookshelfView) {
                            items(
                                items = history.chunked(2),
                                key = { row -> row.joinToString("|") { it.clipKey } }
                            ) { rowItems ->
                                BookshelfGridRow(
                                    rowItems = rowItems,
                                    onOpen = { item ->
                                        keyboard?.hide()
                                        onOpenHistoryItem(item)
                                    },
                                    onRequestDelete = { pendingDeleteItem = it }
                                )
                            }
                        } else {
                            item(key = "history_grouped_list") {
                                GroupedHistoryListCard(
                                    items = history,
                                    onOpen = { item ->
                                        keyboard?.hide()
                                        onOpenHistoryItem(item)
                                    },
                                    onRequestDelete = { pendingDeleteItem = it }
                                )
                            }
                        }
                    }
                }
            }
        }
    }

    pendingDeleteItem?.let { target ->
        val openInReader = LocalOpenInReader.current
        AlertDialog(
            onDismissRequest = { pendingDeleteItem = null },
            containerColor = colors.card,
            titleContentColor = colors.textPrimary,
            textContentColor = colors.textSecondary,
            title = {
                Text(
                    text = if (openInReader == null) "移除伴读记录" else "伴读记录",
                    style = MaterialTheme.typography.titleMedium
                )
            },
            text = {
                Text(
                    text = "移除「${target.title.ifBlank { target.input }}」的伴读记录会保留笔记和对话。",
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
                if (openInReader != null) {
                    TextButton(onClick = {
                        pendingDeleteItem = null
                        openInReader(target.input)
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

@Composable
private fun HomeTitleHeader(modifier: Modifier = Modifier) {
    BiliSeamlessTopBar(
        title = "BiliScript",
        titleStyle = MaterialTheme.typography.headlineSmall.copy(
            fontFamily = FontFamily.SansSerif,
            fontWeight = FontWeight.SemiBold,
            letterSpacing = (-0.015).em
        ),
        titleTestTag = "home_brand_title",
        modifier = modifier
    )
}

@Composable
private fun HomeOmniBar(
    videoInput: String,
    onVideoInputChange: (String) -> Unit,
    openingSource: OpeningSource?,
    errorMessage: String?,
    onSubmitInput: () -> Unit,
    onPasteClipboard: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    val keyboard = LocalSoftwareKeyboardController.current
    val interactionSource = remember { MutableInteractionSource() }
    val isFocused by interactionSource.collectIsFocusedAsState()
    val busy = openingSource != null
    val pasteBusy = openingSource == OpeningSource.CLIPBOARD
    val openBusy = openingSource == OpeningSource.INPUT
    val hasInput = videoInput.isNotBlank()

    Column(modifier = Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 56.dp)
                .biliSurfaceShadow(cornerRadius = 28.dp)
                .clip(CircleShape)
                .background(colors.card)
                .border(
                    border = biliSurfaceBorder(
                        colors = colors,
                        focused = isFocused,
                        isError = errorMessage != null
                    ),
                    shape = CircleShape
                )
                .padding(
                    start = BiliScriptSpacing.group,
                    end = BiliScriptSpacing.detail,
                    top = BiliScriptSpacing.detail,
                    bottom = BiliScriptSpacing.detail
                ),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(
                imageVector = Icons.Outlined.Link,
                contentDescription = null,
                tint = colors.textFaint,
                modifier = Modifier.size(20.dp)
            )
            Spacer(modifier = Modifier.width(BiliScriptSpacing.related))
            Box(
                modifier = Modifier.weight(1f),
                contentAlignment = Alignment.CenterStart
            ) {
                BasicTextField(
                    value = videoInput,
                    onValueChange = onVideoInputChange,
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("home_video_input"),
                    enabled = !busy,
                    singleLine = true,
                    textStyle = MaterialTheme.typography.bodyLarge.copy(color = colors.textPrimary),
                    cursorBrush = SolidColor(colors.accent),
                    interactionSource = interactionSource,
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                    keyboardActions = KeyboardActions(
                        onDone = {
                            keyboard?.hide()
                            onSubmitInput()
                        }
                    ),
                    decorationBox = { innerTextField ->
                        if (videoInput.isEmpty()) {
                            Text(
                                text = "粘贴 B 站链接、短链或 BV 号",
                                style = MaterialTheme.typography.bodyMedium,
                                color = colors.textFaint,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                        innerTextField()
                    }
                )
            }
            Spacer(modifier = Modifier.width(BiliScriptSpacing.detail))

            if (!hasInput) {
                val neutralPillBg = if (colors.isDark) colors.surface3 else colors.surface2
                Box(
                    contentAlignment = Alignment.Center,
                    modifier = Modifier
                        .heightIn(min = BiliScriptTouchMin)
                        .clip(CircleShape)
                        .semantics {
                            if (pasteBusy) stateDescription = "处理中"
                        }
                        .clickable(
                            enabled = !busy,
                            role = Role.Button,
                            onClick = {
                                keyboard?.hide()
                                onPasteClipboard()
                            }
                        )
                        .padding(horizontal = BiliScriptSpacing.detail)
                        .testTag("home_paste_button")
                ) {
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier
                            .height(40.dp)
                            .clip(CircleShape)
                            .background(neutralPillBg)
                            .padding(horizontal = BiliScriptSpacing.group)
                    ) {
                        if (pasteBusy) {
                            CircularProgressIndicator(
                                modifier = Modifier.size(15.dp),
                                strokeWidth = 1.8.dp,
                                color = colors.accent
                            )
                        } else {
                            Text(
                                text = "粘贴",
                                style = MaterialTheme.typography.labelLarge.copy(
                                    fontWeight = FontWeight.Medium
                                ),
                                color = if (busy) colors.textFaint else colors.textPrimary,
                                maxLines = 1
                            )
                        }
                    }
                }
            } else {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                ) {
                    if (!busy) {
                        BiliTouchIconButton(
                            onClick = { onVideoInputChange("") },
                            contentDescription = "清空输入",
                            tint = colors.textSecondary
                        ) {
                            Icon(
                                imageVector = Icons.Outlined.Close,
                                contentDescription = null,
                                modifier = Modifier.size(18.dp)
                            )
                        }
                    }
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier
                            .size(BiliScriptTouchMin)
                            .clip(CircleShape)
                            .semantics {
                                contentDescription = "打开伴读"
                                if (openBusy) stateDescription = "处理中"
                            }
                            .clickable(
                                enabled = !busy,
                                role = Role.Button,
                                onClick = {
                                    keyboard?.hide()
                                    onSubmitInput()
                                }
                            )
                            .testTag("home_open_button")
                    ) {
                        Box(
                            contentAlignment = Alignment.Center,
                            modifier = Modifier
                                .size(40.dp)
                                .clip(CircleShape)
                                .background(if (busy && !openBusy) colors.surface3 else colors.accent)
                        ) {
                            if (openBusy) {
                                CircularProgressIndicator(
                                    modifier = Modifier.size(16.dp),
                                    strokeWidth = 2.dp,
                                    color = colors.onAccent
                                )
                            } else {
                                Icon(
                                    imageVector = Icons.Outlined.ArrowUpward,
                                    contentDescription = null,
                                    tint = colors.onAccent,
                                    modifier = Modifier.size(20.dp)
                                )
                            }
                        }
                    }
                }
            }
        }

        if (errorMessage != null) {
            Spacer(modifier = Modifier.height(BiliScriptSpacing.related))
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(BiliScriptRadius.md))
                    .background(colors.dangerSoft)
                    .padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.related)
                    .testTag("home_input_error")
            ) {
                Text(
                    text = errorMessage,
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.danger
                )
            }
        }
    }
}

@Composable
private fun HomeHistorySectionBar(
    searchExpanded: Boolean,
    onOpenSearch: () -> Unit,
    onCloseSearch: () -> Unit,
    isBookshelfView: Boolean,
    onToggleBookshelfView: () -> Unit,
    keyword: String,
    onKeywordChange: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    val focusRequester = remember { FocusRequester() }
    var focusOnOpen by remember { mutableStateOf(false) }
    Row(
        modifier = modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
    ) {
        Box(
            modifier = Modifier.weight(1f),
            contentAlignment = Alignment.CenterEnd
        ) {
            androidx.compose.animation.AnimatedVisibility(
                visible = !searchExpanded,
                enter = fadeIn(tween(120)),
                exit = fadeOut(tween(100))
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        text = "最近伴读",
                        modifier = Modifier.weight(1f).padding(start = BiliScriptSpacing.detail),
                        style = MaterialTheme.typography.labelLarge.copy(
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold,
                            letterSpacing = 0.02.em
                        ),
                        color = colors.textFaint,
                        maxLines = 1
                    )
                    BiliTouchIconButton(
                        onClick = {
                            focusOnOpen = true
                            onOpenSearch()
                        },
                        contentDescription = "搜索最近伴读",
                        tint = colors.textSecondary,
                        modifier = Modifier.testTag("home_history_search_toggle")
                    ) {
                        Icon(Icons.Outlined.Search, contentDescription = null, modifier = Modifier.size(20.dp))
                    }
                }
            }
            androidx.compose.animation.AnimatedVisibility(
                visible = searchExpanded,
                enter = expandHorizontally(tween(200), expandFrom = Alignment.End) + fadeIn(tween(120)),
                exit = shrinkHorizontally(tween(160), shrinkTowards = Alignment.End) + fadeOut(tween(120))
            ) {
                HistorySearchField(keyword, onKeywordChange, onCloseSearch, focusRequester)
                LaunchedEffect(searchExpanded) {
                    if (searchExpanded && focusOnOpen) {
                        focusRequester.requestFocus()
                        focusOnOpen = false
                    }
                }
            }
        }
        BiliTouchIconButton(
            onClick = onToggleBookshelfView,
            contentDescription = if (isBookshelfView) "切换为列表视图" else "切换为封面书架视图",
            tint = colors.textSecondary,
            modifier = Modifier.testTag("home_view_mode_toggle")
        ) {
            Icon(
                imageVector = if (isBookshelfView) {
                    Icons.AutoMirrored.Outlined.FormatListBulleted
                } else {
                    Icons.Outlined.GridView
                },
                contentDescription = null,
                modifier = Modifier.size(20.dp)
            )
        }
    }
}

@Composable
private fun HistorySearchField(
    keyword: String,
    onKeywordChange: (String) -> Unit,
    onCloseSearch: () -> Unit,
    focusRequester: FocusRequester
) {
    val colors = BiliScriptTheme.colors
    val keyboard = LocalSoftwareKeyboardController.current
    val interactionSource = remember { MutableInteractionSource() }
    val focused by interactionSource.collectIsFocusedAsState()
    val shape = RoundedCornerShape(colors.inputRadius)
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .height(BiliScriptTouchMin)
            .biliSurfaceShadow(cornerRadius = colors.inputRadius, subtle = true)
            .clip(shape)
            .background(colors.card)
            .border(biliSurfaceBorder(colors, focused), shape),
        verticalAlignment = Alignment.CenterVertically
    ) {
        BiliTouchIconButton(
            onClick = onCloseSearch,
            contentDescription = "退出搜索",
            tint = colors.textSecondary
        ) {
            Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = null, modifier = Modifier.size(20.dp))
        }
        BasicTextField(
            value = keyword,
            onValueChange = onKeywordChange,
            modifier = Modifier
                .weight(1f)
                .focusRequester(focusRequester)
                .testTag("home_history_search_input"),
            interactionSource = interactionSource,
            singleLine = true,
            textStyle = MaterialTheme.typography.bodyMedium.copy(color = colors.textPrimary),
            cursorBrush = SolidColor(colors.accent),
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
            keyboardActions = KeyboardActions(onSearch = { keyboard?.hide() }),
            decorationBox = { innerTextField ->
                Box(
                    modifier = Modifier.fillMaxHeight(),
                    contentAlignment = Alignment.CenterStart
                ) {
                    if (keyword.isEmpty()) {
                        Text(
                            text = "搜索最近伴读",
                            style = MaterialTheme.typography.bodyMedium,
                            color = colors.textFaint,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                    innerTextField()
                }
            }
        )
        if (keyword.isNotEmpty()) {
            BiliTouchIconButton(
                onClick = { onKeywordChange("") },
                contentDescription = "清空筛选",
                tint = colors.textSecondary,
                modifier = Modifier.testTag("home_history_filter_clear")
            ) {
                Icon(Icons.Outlined.Close, contentDescription = null, modifier = Modifier.size(18.dp))
            }
        }
    }
}

@Composable
private fun HomeEmptyState(hasKeyword: Boolean) {
    val colors = BiliScriptTheme.colors
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .padding(
                top = if (hasKeyword) BiliScriptSpacing.section else BiliScriptSpacing.section * 2,
                bottom = BiliScriptSpacing.section,
                start = BiliScriptSpacing.group,
                end = BiliScriptSpacing.group
            )
            .testTag(if (hasKeyword) "home_history_empty_filtered" else "home_history_empty"),
        contentAlignment = Alignment.Center
    ) {
        Text(
            text = if (hasKeyword) "无匹配伴读记录" else "也可以在 B 站分享视频时选择 BiliScript",
            style = MaterialTheme.typography.bodySmall.copy(
                fontSize = 13.sp,
                lineHeight = 20.sp
            ),
            color = if (hasKeyword) colors.textSecondary else colors.textFaint,
            textAlign = TextAlign.Center
        )
    }
}

@Composable
private fun BookshelfGridRow(
    rowItems: List<HistoryItem>,
    onOpen: (HistoryItem) -> Unit,
    onRequestDelete: (HistoryItem) -> Unit
) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
    ) {
        rowItems.forEach { item ->
            BookshelfItemCell(
                item = item,
                onOpen = { onOpen(item) },
                onLongPress = { onRequestDelete(item) },
                modifier = Modifier.weight(1f)
            )
        }
        if (rowItems.size == 1) {
            Spacer(modifier = Modifier.weight(1f))
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun BookshelfItemCell(
    item: HistoryItem,
    onOpen: () -> Unit,
    onLongPress: () -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    Column(
        modifier = modifier
            .clip(RoundedCornerShape(topStart = BiliScriptRadius.lg, topEnd = BiliScriptRadius.lg))
            .semantics {
                customActions = listOf(
                    CustomAccessibilityAction("删除历史记录") {
                        onLongPress()
                        true
                    }
                )
            }
            .combinedClickable(
                role = Role.Button,
                onClick = onOpen,
                onLongClick = onLongPress
            )
            .testTag("home_history_item_${item.clipKey}")
    ) {
        VideoCoverThumbnail(
            coverUrl = item.coverUrl,
            cornerRadius = BiliScriptRadius.lg,
            fallbackCode = extractVideoDisplayCode(item),
            modifier = Modifier
                .fillMaxWidth()
                .aspectRatio(16f / 9f)
        )
        Spacer(modifier = Modifier.height(BiliScriptSpacing.related))
        Text(
            text = item.title.ifBlank { item.input },
            style = MaterialTheme.typography.titleSmall.copy(
                fontSize = 15.sp,
                lineHeight = 20.sp,
                fontWeight = FontWeight.SemiBold
            ),
            color = colors.textPrimary,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis
        )
        if (item.author.isNotBlank()) {
            Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
            Text(
                text = item.author,
                style = MaterialTheme.typography.bodySmall.copy(
                    fontSize = 13.sp,
                    lineHeight = 18.sp
                ),
                color = colors.textSecondary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
        if (item.hasDraft || item.hasOverview || item.hasChat) {
            Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
            HistoryAssetStatusRow(item = item)
        }
    }
}

private val historyCoverWidth = 76.dp

@Composable
private fun GroupedHistoryListCard(
    items: List<HistoryItem>,
    onOpen: (HistoryItem) -> Unit,
    onRequestDelete: (HistoryItem) -> Unit
) {
    val colors = BiliScriptTheme.colors
    BiliSurfaceCard(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("home_history_grouped_list"),
        contentPadding = PaddingValues(0.dp)
    ) {
        items.forEachIndexed { index, item ->
            GroupedHistoryListRow(
                item = item,
                onOpen = { onOpen(item) },
                onLongPress = { onRequestDelete(item) }
            )
            if (index < items.lastIndex) {
                HorizontalDivider(
                    modifier = Modifier.padding(
                        start = BiliScriptSpacing.group + historyCoverWidth + BiliScriptSpacing.item,
                        end = BiliScriptSpacing.group
                    ),
                    thickness = 0.5.dp,
                    color = colors.divider
                )
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun GroupedHistoryListRow(
    item: HistoryItem,
    onOpen: () -> Unit,
    onLongPress: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .semantics {
                customActions = listOf(
                    CustomAccessibilityAction("删除历史记录") {
                        onLongPress()
                        true
                    }
                )
            }
            .combinedClickable(
                role = Role.Button,
                onClick = onOpen,
                onLongClick = onLongPress
            )
            .padding(horizontal = BiliScriptSpacing.group, vertical = BiliScriptSpacing.item)
            .testTag("home_history_item_${item.clipKey}"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
    ) {
        VideoCoverThumbnail(
            coverUrl = item.coverUrl,
            cornerRadius = 10.dp,
            modifier = Modifier
                .width(historyCoverWidth)
                .aspectRatio(16f / 9f)
        )
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
        ) {
            Text(
                text = item.title.ifBlank { item.input },
                style = MaterialTheme.typography.titleSmall.copy(
                    fontSize = 15.sp,
                    lineHeight = 20.sp,
                    fontWeight = FontWeight.SemiBold
                ),
                color = colors.textPrimary,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis
            )
            if (item.author.isNotBlank()) {
                Text(
                    text = item.author,
                    style = MaterialTheme.typography.bodySmall.copy(fontSize = 13.sp),
                    color = colors.textSecondary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
            if (item.hasDraft || item.hasOverview || item.hasChat) {
                HistoryAssetStatusRow(item = item)
            }
        }
    }
}

@Composable
internal fun VideoCoverThumbnail(
    coverUrl: String?,
    cornerRadius: androidx.compose.ui.unit.Dp,
    modifier: Modifier = Modifier,
    fallbackCode: String? = null
) {
    val colors = BiliScriptTheme.colors
    val shape = RoundedCornerShape(cornerRadius)
    val coverBitmap = if (!coverUrl.isNullOrBlank()) rememberBiliCoverBitmap(coverUrl) else null
    val innerStroke = if (colors.isDark) {
        Color.White.copy(alpha = 0.08f)
    } else {
        Color.Black.copy(alpha = 0.06f)
    }
    val fallbackBg = if (colors.isDark) colors.surface3 else colors.surface2

    Box(
        modifier = modifier
            .clip(shape)
            .background(fallbackBg)
            .border(width = 0.5.dp, color = innerStroke, shape = shape),
        contentAlignment = Alignment.Center
    ) {
        if (coverBitmap != null) {
            Image(
                bitmap = coverBitmap,
                contentDescription = null,
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize()
            )
        } else {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center,
                modifier = Modifier.padding(horizontal = BiliScriptSpacing.related)
            ) {
                Icon(
                    imageVector = Icons.Outlined.Tv,
                    contentDescription = null,
                    tint = colors.textFaint,
                    modifier = Modifier.size(if (fallbackCode != null) 24.dp else 18.dp)
                )
                if (fallbackCode != null) {
                    Spacer(modifier = Modifier.height(BiliScriptSpacing.related))
                    Text(
                        text = fallbackCode,
                        style = tabularNumberStyle(MaterialTheme.typography.labelMedium).copy(
                            fontFamily = FontFamily.Monospace,
                            fontSize = 12.sp
                        ),
                        color = colors.textFaint,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
            }
        }
    }
}

@Composable
private fun HistoryAssetStatusRow(item: HistoryItem) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related),
        verticalAlignment = Alignment.CenterVertically
    ) {
        if (item.hasDraft) {
            BiliStatusDot(label = "笔记", tone = BiliStatusTone.ACCENT)
        }
        if (item.hasOverview) {
            BiliStatusDot(label = "总结", tone = BiliStatusTone.SUCCESS)
        }
        if (item.hasChat) {
            BiliStatusDot(label = "对话", tone = BiliStatusTone.NEUTRAL)
        }
    }
}
