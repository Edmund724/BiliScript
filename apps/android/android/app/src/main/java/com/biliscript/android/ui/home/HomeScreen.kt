package com.biliscript.android.ui.home

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Article
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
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
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import com.biliscript.android.model.HistoryItem
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.theme.BiliInputField
import com.biliscript.android.ui.theme.BiliPrimaryButton
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.BiliSeamlessTopBar
import com.biliscript.android.ui.theme.BiliSectionHeader
import com.biliscript.android.ui.theme.BiliStatusDot
import com.biliscript.android.ui.theme.BiliStatusTone
import com.biliscript.android.ui.theme.BiliSurfaceCard
import com.biliscript.android.ui.theme.BiliTouchIconButton
import com.biliscript.android.ui.theme.tabularNumberStyle
import kotlinx.coroutines.launch

internal enum class OpeningSource {
    INPUT,
    CLIPBOARD,
    EXTERNAL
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
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    val keyboard = LocalSoftwareKeyboardController.current

    Surface(
        modifier = modifier
            .fillMaxSize()
            .testTag("home_screen"),
        color = colors.canvas
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .testTag("companion_tab_screen")
        ) {
            BiliSeamlessTopBar(
                title = "BiliScript",
                titleStyle = MaterialTheme.typography.headlineMedium.copy(
                    fontFamily = FontFamily.SansSerif,
                    fontWeight = FontWeight.Bold,
                    letterSpacing = (-0.02).em
                ),
                titleTestTag = "home_brand_title"
            )

            BoxWithConstraints(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .imePadding()
            ) {
                val isWide = maxWidth >= 600.dp
                if (isWide) {
                    val leftPaneWidth = ((maxWidth - BiliScriptSpacing.xl * 3) * 0.44f)
                        .coerceIn(260.dp, 380.dp)
                    Row(
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(
                                start = BiliScriptSpacing.xl,
                                end = BiliScriptSpacing.xl,
                                top = BiliScriptSpacing.lg
                            )
                            .testTag("home_wide_layout"),
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.xl)
                    ) {
                        Column(
                            modifier = Modifier
                                .width(leftPaneWidth)
                                .fillMaxHeight()
                                .verticalScroll(rememberScrollState())
                                .padding(bottom = BiliScriptSpacing.xxl),
                            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.lg)
                        ) {
                            VideoInputCard(
                                videoInput = videoInput,
                                onVideoInputChange = onVideoInputChange,
                                openingSource = openingSource,
                                errorMessage = errorMessage,
                                onSubmitInput = onSubmitInput,
                                onPasteClipboard = onPasteClipboard
                            )
                        }

                        Column(
                            modifier = Modifier
                                .weight(1f)
                                .fillMaxHeight(),
                            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.md)
                        ) {
                            HistoryHeaderAndFilter(
                                count = history.size,
                                keyword = historyKeyword,
                                onKeywordChange = onHistoryKeywordChange
                            )
                            LazyColumn(
                                modifier = Modifier
                                    .weight(1f)
                                    .fillMaxWidth()
                                    .testTag("home_history_list"),
                                contentPadding = PaddingValues(bottom = BiliScriptSpacing.xxl),
                                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)
                            ) {
                                if (history.isEmpty()) {
                                    item(key = "history_empty") {
                                        HistoryEmptyState(hasKeyword = historyKeyword.isNotBlank())
                                    }
                                } else {
                                    items(
                                        items = history,
                                        key = { it.clipKey }
                                    ) { item ->
                                        HistoryRowItem(
                                            item = item,
                                            onOpen = {
                                                keyboard?.hide()
                                                onOpenHistoryItem(item)
                                            },
                                            onDelete = { onDeleteHistory(item.clipKey) }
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
                        LazyColumn(
                            modifier = Modifier
                                .fillMaxSize()
                                .testTag("home_history_list"),
                            contentPadding = PaddingValues(
                                start = BiliScriptSpacing.lg,
                                end = BiliScriptSpacing.lg,
                                top = BiliScriptSpacing.lg,
                                bottom = BiliScriptSpacing.xxl
                            ),
                            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)
                        ) {
                            item(key = "video_input") {
                                Column {
                                    VideoInputCard(
                                        videoInput = videoInput,
                                        onVideoInputChange = onVideoInputChange,
                                        openingSource = openingSource,
                                        errorMessage = errorMessage,
                                        onSubmitInput = onSubmitInput,
                                        onPasteClipboard = onPasteClipboard
                                    )
                                    Spacer(modifier = Modifier.height(BiliScriptSpacing.sm))
                                }
                            }

                            item(key = "history_header") {
                                HistoryHeaderAndFilter(
                                    count = history.size,
                                    keyword = historyKeyword,
                                    onKeywordChange = onHistoryKeywordChange
                                )
                            }

                            if (history.isEmpty()) {
                                item(key = "history_empty") {
                                    HistoryEmptyState(hasKeyword = historyKeyword.isNotBlank())
                                }
                            } else {
                                items(
                                    items = history,
                                    key = { it.clipKey }
                                ) { item ->
                                    HistoryRowItem(
                                        item = item,
                                        onOpen = {
                                            keyboard?.hide()
                                            onOpenHistoryItem(item)
                                        },
                                        onDelete = { onDeleteHistory(item.clipKey) }
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun VideoInputCard(
    videoInput: String,
    onVideoInputChange: (String) -> Unit,
    openingSource: OpeningSource?,
    errorMessage: String?,
    onSubmitInput: () -> Unit,
    onPasteClipboard: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    val keyboard = LocalSoftwareKeyboardController.current
    val busy = openingSource != null
    val pasteBusy = openingSource == OpeningSource.CLIPBOARD

    Column(modifier = Modifier.fillMaxWidth()) {
        BiliInputField(
            value = videoInput,
            onValueChange = onVideoInputChange,
            placeholder = "输入 B 站链接、短链或 BV/av 号",
            inputTestTag = "home_video_input",
            enabled = !busy,
            isError = errorMessage != null,
            minHeight = 52.dp,
            textStyle = MaterialTheme.typography.bodyLarge,
            placeholderStyle = MaterialTheme.typography.bodyMedium,
            trailing = {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(2.dp)
                ) {
                    if (videoInput.isNotEmpty() && !busy) {
                        BiliTouchIconButton(
                            onClick = { onVideoInputChange("") },
                            contentDescription = "清空输入",
                            tint = colors.textSecondary
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.Close,
                                contentDescription = null,
                                modifier = Modifier.size(18.dp)
                            )
                        }
                    }
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier
                            .heightIn(min = BiliScriptTouchMin)
                            .clip(RoundedCornerShape(BiliScriptRadius.pill))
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
                            .padding(horizontal = BiliScriptSpacing.xs)
                            .testTag("home_paste_button")
                    ) {
                        Box(
                            contentAlignment = Alignment.Center,
                            modifier = Modifier
                                .heightIn(min = 32.dp)
                                .clip(RoundedCornerShape(BiliScriptRadius.pill))
                                .background(if (busy && !pasteBusy) colors.surface3 else colors.accentSoft)
                                .padding(horizontal = BiliScriptSpacing.md)
                        ) {
                            if (pasteBusy) {
                                CircularProgressIndicator(
                                    modifier = Modifier.size(14.dp),
                                    strokeWidth = 1.8.dp,
                                    color = colors.accent
                                )
                            } else {
                                Text(
                                    text = "粘贴",
                                    style = MaterialTheme.typography.labelMedium.copy(
                                        fontWeight = FontWeight.SemiBold
                                    ),
                                    color = if (busy) colors.textFaint else colors.accent,
                                    maxLines = 1
                                )
                            }
                        }
                    }
                }
            },
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(
                onDone = {
                    keyboard?.hide()
                    onSubmitInput()
                }
            )
        )

        Spacer(modifier = Modifier.height(BiliScriptSpacing.md))

        Box(
            modifier = Modifier.fillMaxWidth(),
            contentAlignment = Alignment.Center
        ) {
            BiliPrimaryButton(
                text = "文摘",
                onClick = {
                    keyboard?.hide()
                    onSubmitInput()
                },
                enabled = !busy,
                busy = openingSource == OpeningSource.INPUT,
                minHeight = 42.dp,
                leadingIcon = {
                    Icon(
                        imageVector = Icons.AutoMirrored.Rounded.Article,
                        contentDescription = null,
                        modifier = Modifier.size(16.dp)
                    )
                },
                modifier = Modifier
                    .fillMaxWidth(0.76f)
                    .testTag("home_open_button")
            )
        }

        if (errorMessage != null) {
            Spacer(modifier = Modifier.height(BiliScriptSpacing.md))
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(BiliScriptRadius.md))
                    .background(colors.dangerSoft)
                    .padding(horizontal = BiliScriptSpacing.md, vertical = BiliScriptSpacing.sm)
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
private fun HistoryHeaderAndFilter(
    count: Int,
    keyword: String,
    onKeywordChange: (String) -> Unit
) {
    val colors = BiliScriptTheme.colors
    Column(verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)) {
        BiliSectionHeader(
            title = "最近伴读",
            trailing = if (count > 0) {
                {
                    Text(
                        text = "$count",
                        style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                        color = colors.textFaint,
                        modifier = Modifier.testTag("home_history_count")
                    )
                }
            } else {
                null
            }
        )
        BiliInputField(
            value = keyword,
            onValueChange = onKeywordChange,
            placeholder = "筛选最近伴读",
            inputTestTag = "home_history_search_input",
            minHeight = 46.dp,
            leading = {
                Icon(
                    imageVector = Icons.Rounded.Search,
                    contentDescription = null,
                    tint = colors.textFaint,
                    modifier = Modifier.size(19.dp)
                )
            },
            trailing = if (keyword.isNotEmpty()) {
                {
                    BiliTouchIconButton(
                        onClick = { onKeywordChange("") },
                        contentDescription = "清空筛选",
                        tint = colors.textSecondary,
                        modifier = Modifier.testTag("home_history_filter_clear")
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.Close,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp)
                        )
                    }
                }
            } else {
                null
            }
        )
    }
}

@Composable
private fun HistoryEmptyState(hasKeyword: Boolean) {
    val colors = BiliScriptTheme.colors
    BiliSurfaceCard(
        modifier = Modifier
            .fillMaxWidth()
            .testTag(if (hasKeyword) "home_history_empty_filtered" else "home_history_empty")
    ) {
        Text(
            text = if (hasKeyword) "无匹配伴读记录" else "暂无最近伴读",
            style = MaterialTheme.typography.bodyMedium,
            color = colors.textSecondary
        )
    }
}

@Composable
private fun HistoryRowItem(
    item: HistoryItem,
    onOpen: () -> Unit,
    onDelete: () -> Unit
) {
    val colors = BiliScriptTheme.colors

    BiliSurfaceCard(
        onClick = onOpen,
        modifier = Modifier
            .fillMaxWidth()
            .testTag("home_history_item_${item.clipKey}"),
        contentPadding = PaddingValues(
            start = BiliScriptSpacing.lg,
            end = BiliScriptSpacing.xs,
            top = BiliScriptSpacing.md,
            bottom = BiliScriptSpacing.md
        )
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.Top
        ) {
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.xs)
            ) {
                Text(
                    text = item.title.ifBlank { item.input },
                    style = MaterialTheme.typography.titleMedium,
                    color = colors.textPrimary,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis
                )
                if (item.author.isNotBlank()) {
                    Text(
                        text = item.author,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.textSecondary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
                if (item.excerpt.isNotBlank()) {
                    Text(
                        text = item.excerpt,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.textFaint,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis
                    )
                }
                if (item.hasDraft || item.hasOverview || item.hasChat) {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.md),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        if (item.hasDraft) {
                            BiliStatusDot(label = "笔记", tone = BiliStatusTone.ACCENT)
                        }
                        if (item.hasOverview) {
                            BiliStatusDot(label = "概览", tone = BiliStatusTone.SUCCESS)
                        }
                        if (item.hasChat) {
                            BiliStatusDot(label = "对话", tone = BiliStatusTone.NEUTRAL)
                        }
                    }
                }
            }
            Spacer(modifier = Modifier.width(BiliScriptSpacing.xs))
            BiliTouchIconButton(
                onClick = onDelete,
                contentDescription = "删除历史记录：${item.title.ifBlank { item.clipKey }}",
                tint = colors.textSecondary,
                modifier = Modifier.testTag("home_history_delete_${item.clipKey}")
            ) {
                Icon(
                    imageVector = Icons.Rounded.DeleteOutline,
                    contentDescription = null,
                    modifier = Modifier.size(20.dp)
                )
            }
        }
    }
}
