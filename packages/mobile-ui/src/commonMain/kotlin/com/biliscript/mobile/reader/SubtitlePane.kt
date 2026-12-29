package com.biliscript.mobile.reader

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.HorizontalDivider
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.navigation.LocalBottomOverlayPadding
import com.biliscript.mobile.theme.BiliLazyColumn
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliStatusDot
import com.biliscript.mobile.theme.BiliStatusTone
import com.biliscript.mobile.theme.BiliSurfaceCard

@Composable
internal fun SubtitlePane(
    clipKey: String,
    trackId: String?,
    cues: List<ReaderCue>,
    translated: Boolean,
    translationAvailable: Boolean,
    query: String,
    onQueryChange: (String) -> Unit,
    selection: SubtitleSelection?,
    highlighted: Set<Int>,
    onJump: (Int) -> Unit,
    actions: @Composable () -> Unit,
    selectionActions: @Composable () -> Unit,
    modifier: Modifier = Modifier,
    currentIndex: Int = -1,
    onSelect: (Int) -> Unit = {},
    pending: ReaderJump? = null,
    onScrolled: () -> Unit = {},
    isStreamingPreview: Boolean = false,
    previewLabel: String = "实时转写预览 · 完成后将自动切换至正式字幕轨",
    hasOtherTracks: Boolean = false,
    searchShortcut: @Composable (requestFocus: () -> Unit) -> Unit = {},
    onSearchFocus: () -> Unit = {},
    status: (String?) -> Pair<String, BiliStatusTone>? = { label -> label?.let { it to BiliStatusTone.NEUTRAL } },
    statusAction: @Composable () -> Unit = actions,
    beforeSearch: @Composable () -> Unit = {},
    afterSearch: @Composable () -> Unit = {},
    partSearch: PartSearchActions? = null,
    empty: @Composable () -> Unit = {}
) {
    val haptic = LocalHapticFeedback.current
    val indices = selection?.indices ?: if (currentIndex >= 0) setOf(currentIndex) else emptySet()
    val hasSelection = selection != null && indices.isNotEmpty() && !isStreamingPreview
    val leadingItems = if (isStreamingPreview) 1 else 0
    rememberSaveableStateHolder().SaveableStateProvider(trackId.orEmpty()) {
        val list = rememberLazyListState(initialFirstVisibleItemIndex = currentIndex.coerceAtLeast(0))
        var lastTap by rememberSaveable { mutableIntStateOf(-1) }
        val focused = if (currentIndex >= 0) currentIndex else lastTap
        if (hasSelection && focused in indices) KeepSelectionVisible(list, focused)
        LaunchedEffect(list, pending) {
            val target = pending ?: return@LaunchedEffect
            list.scrollToItem(target.index + leadingItems)
            onScrolled()
        }
        // 切轨期间检索词可能已改变，旧游标只适用于原查询、语言及预览状态。
        val search = key(query.trim(), translated, leadingItems) {
            rememberSubtitleSearch(query, cues, list, clipKey, trackId, translated, leadingItems)
        }
        val parts = partSearch?.takeIf { (it.multi || it.season) && !isStreamingPreview }
        var scope by remember(clipKey, trackId, query, translated, parts?.multi, parts?.season, pending) {
            mutableStateOf("local")
        }
        val local = scope == "local"
        Column(modifier.fillMaxSize().testTag("reader_subtitles_panel")) {
            Column(
                modifier = Modifier.fillMaxWidth().padding(
                    horizontal = BiliScriptTheme.pageGutter,
                    vertical = BiliScriptSpacing.related
                ),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
            ) {
                val matches = if (local && search.query.isNotEmpty() && cues.isNotEmpty()) search.status(cues.size) else null
                val message = status(matches)
                if (message != null) {
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        BiliStatusDot(message.first, tone = message.second, modifier = Modifier.weight(1f))
                        if (local) SubtitleSearchCounter(search)
                        statusAction()
                    }
                }
                beforeSearch()
                if (cues.isNotEmpty() || hasOtherTracks || query.isNotEmpty() || parts != null) {
                    val searchFocus = remember { FocusRequester() }
                    searchShortcut { searchFocus.requestFocus() }
                    SubtitleSearchBar(
                        search = search,
                        searchQuery = query,
                        onSearchQueryChange = onQueryChange,
                        placeholder = when {
                            translated -> "搜索译文"
                            translationAvailable -> "搜索原文"
                            cues.isNotEmpty() && !isStreamingPreview -> "搜索 ${cues.size} 条字幕"
                            else -> "搜索字幕"
                        },
                        inputModifier = Modifier.focusRequester(searchFocus),
                        showNavigation = local,
                        onFocus = onSearchFocus,
                        actions = actions
                    )
                }
                if (parts != null && search.query.isNotEmpty()) {
                    val focus = LocalFocusManager.current
                    PartSearchScopes(parts, scope) {
                        focus.clearFocus()
                        scope = it
                    }
                }
                if (local) SubtitleSearchEmpty(search, cues.isNotEmpty())
                afterSearch()
            }
            if (!LocalCompactVideoReader.current) {
                HorizontalDivider(color = BiliScriptTheme.colors.divider, thickness = 0.5.dp)
            }
            Box(Modifier.weight(1f).fillMaxWidth()) {
                if (!local && parts != null) {
                    key(scope) {
                        PartSearchResults(
                            request = PartSearchRequest(search.query, scope),
                            search = parts.search,
                            onCancel = { scope = "local" },
                            onJump = { target ->
                                scope = "local"
                                selection?.clear()
                                onQueryChange("")
                                parts.onJump(target)
                            }
                        )
                    }
                    return@Box
                }
                val bottom = LocalBottomOverlayPadding.current
                var capsuleHeight by remember { mutableIntStateOf(0) }
                val reserve = if (hasSelection) {
                    with(LocalDensity.current) { maxOf(132.dp, capsuleHeight.toDp()) }
                } else BiliScriptSpacing.group
                BiliLazyColumn(
                    state = list,
                    modifier = Modifier.fillMaxSize().testTag("reader_subtitles_list"),
                    contentPadding = subtitlePadding(bottom + reserve),
                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                ) {
                    if (cues.isEmpty()) {
                        item(key = "subtitle_empty_state") {
                            BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) { empty() }
                        }
                    } else {
                        if (isStreamingPreview) {
                            item(key = "asr_preview_banner") {
                                BiliStatusDot(
                                    label = previewLabel,
                                    tone = BiliStatusTone.ACCENT,
                                    modifier = Modifier.padding(bottom = BiliScriptSpacing.detail)
                                        .testTag("subtitle_asr_preview_header")
                                )
                            }
                        }
                        subtitleItems(
                            cues, search, indices, highlighted, isStreamingPreview, onJump,
                            onSelect = { index ->
                                if (selection?.select(index) == true) haptic.performHapticFeedback(HapticFeedbackType.SegmentTick)
                                lastTap = index
                                onSelect(index)
                            },
                            onLongPress = selection?.let { state ->
                                { index ->
                                    state.extend(index)
                                    lastTap = index
                                    onSelect(index)
                                }
                            }
                        )
                    }
                }
                if (hasSelection) {
                    Box(
                        Modifier.align(Alignment.BottomCenter)
                            .padding(bottom = bottom)
                            .onSizeChanged { capsuleHeight = it.height }
                            .padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.related)
                    ) { selectionActions() }
                }
            }
        }
    }
}

@Composable
private fun KeepSelectionVisible(list: LazyListState, index: Int) {
    var wasVisible by rememberSaveable(index) { mutableStateOf(true) }
    LaunchedEffect(list, index) {
        var previous = IntSize.Zero
        snapshotFlow { list.layoutInfo }.collect { layout ->
            val size = IntSize(layout.viewportSize.width, layout.viewportSize.height - layout.afterContentPadding)
            if (size.height <= 0 || index !in 0 until layout.totalItemsCount) return@collect
            val row = layout.visibleItemsInfo.firstOrNull { it.index == index }
            val visible = row != null && row.offset >= layout.viewportStartOffset &&
                row.offset + row.size <= layout.viewportEndOffset - layout.afterContentPadding
            // 操作栏或分栏可能挤掉刚点过的一行。用户主动滚走后保留新的阅读位置。
            if (size != previous && wasVisible && !visible) {
                list.scrollToItem(index)
            } else {
                wasVisible = visible
            }
            previous = size
        }
    }
}

@Composable
internal fun <T : ReaderCue> SubtitleSelectionActions(
    clipKey: String,
    selection: SubtitleSelection,
    cues: List<T>,
    endTime: (T) -> Double,
    highlighted: Set<Int>,
    read: @Composable (SubtitleQuoteDraft) -> Unit,
    onToggleHighlight: ((SubtitleQuoteDraft) -> Unit)?,
    onQuoteToChat: (SubtitleQuoteDraft) -> Unit,
    onCopySubtitle: (SubtitleQuoteDraft) -> Unit,
    onCopyTimestampUrl: (SubtitleQuoteDraft) -> Unit,
    quoteCard: @Composable (SubtitleQuoteDraft) -> (() -> Unit)?,
    onShare: ((SubtitleQuoteDraft) -> Unit)? = null
) {
    val indices = selection.indices
    val draft = remember(clipKey, cues, indices) {
        buildSubtitleQuoteDraft(clipKey, indices, cues, endTime)
    } ?: return
    val haptic = LocalHapticFeedback.current
    SubtitleSelectionCapsule(
        selectedCount = draft.cueIndices.size,
        read = { read(draft) },
        multiSelectMode = selection.multiple,
        allHighlighted = draft.cueIndices.all { it in highlighted },
        onToggleHighlight = onToggleHighlight?.let { action -> { action(draft) } },
        onQuoteToChat = {
            selection.clear()
            onQuoteToChat(draft)
        },
        onCopySubtitle = { onCopySubtitle(draft) },
        onCopyTimestampUrl = { onCopyTimestampUrl(draft) },
        onShare = onShare?.let { action -> { action(draft) } },
        onOpenQuoteCard = quoteCard(draft),
        onClearSelection = {
            haptic.performHapticFeedback(HapticFeedbackType.SegmentTick)
            selection.clear()
        }
    )
}
