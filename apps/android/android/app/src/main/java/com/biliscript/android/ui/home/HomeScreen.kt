package com.biliscript.android.ui.home

import android.app.Activity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.ContentPaste
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.Menu
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.ModalNavigationDrawer
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.rememberDrawerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.android.libraryEntry
import com.biliscript.android.libraryIntent
import com.biliscript.android.model.HistoryItem
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.theme.BiliPrimaryButton
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliSecondaryButton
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
    onOpenSettings: (initialGroup: String) -> Unit,
    onOpenAuthLogin: () -> Unit
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val settings by store.settings.collectAsState()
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
                onOpenReader(trimmed, snapshot.clipKey)
            }.onFailure { error ->
                errorMessage = error.message?.takeIf { it.isNotBlank() }
                    ?: "无法打开该视频，请检查链接或网络后重试。"
            }
        }
    }

    fun pasteAndOpen() {
        if (openingSource != null) return
        openingSource = OpeningSource.CLIPBOARD
        errorMessage = null
        scope.launch {
            val pasted = store.pasteVideoFromClipboard()
            pasted.onSuccess { value ->
                videoInput = value
                val opened = store.openVideo(value)
                openingSource = null
                opened.onSuccess { snapshot ->
                    store.refreshHistory(historyKeyword)
                    onOpenReader(value, snapshot.clipKey)
                }.onFailure { error ->
                    errorMessage = error.message?.takeIf { it.isNotBlank() }
                        ?: "无法打开剪贴板中的视频，请检查链接或网络后重试。"
                }
            }.onFailure { error ->
                openingSource = null
                errorMessage = error.message?.takeIf { it.isNotBlank() }
                    ?: "剪贴板中未找到 B 站视频，请复制视频链接或编号后重试。"
            }
        }
    }

    val libraryLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode != Activity.RESULT_OK) return@rememberLauncherForActivityResult
        val selectedVideo = result.data?.getStringExtra("video")?.takeIf { it.isNotBlank() }
            ?: return@rememberLauncherForActivityResult
        videoInput = selectedVideo
        openVideo(selectedVideo, OpeningSource.EXTERNAL)
    }

    fun launchOfficialLibrary(page: String) {
        if (libraryEntry(page) == null) {
            errorMessage = "暂不支持该官方片单入口，请从页面按钮重新打开。"
            return
        }
        errorMessage = null
        runCatching {
            libraryLauncher.launch(
                libraryIntent(
                    context = context,
                    page = page,
                    themeMode = settings.readerTheme,
                    palette = settings.readerPalette
                )
            )
        }.onFailure {
            errorMessage = "无法打开官方片单页面，请稍后重试。"
        }
    }

    HomeScreenContent(
        videoInput = videoInput,
        onVideoInputChange = {
            videoInput = it
            if (errorMessage != null) errorMessage = null
        },
        openingSource = openingSource,
        errorMessage = errorMessage,
        onSubmitInput = { openVideo(videoInput, OpeningSource.INPUT) },
        onPasteClipboard = ::pasteAndOpen,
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
        onRefreshHistory = {
            scope.launch {
                store.refreshHistory(historyKeyword)
            }
        },
        onOpenSettings = { onOpenSettings("") },
        personalLibrarySlot = {
            PersonalLibrarySection(
                store = store,
                onOpenVideo = { input -> openVideo(input, OpeningSource.EXTERNAL) },
                onOpenOfficialLibrary = ::launchOfficialLibrary,
                onOpenAuthLogin = onOpenAuthLogin
            )
        }
    )
}

@Composable
internal fun HomeScreenContent(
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
    onOpenSettings: () -> Unit,
    personalLibrarySlot: @Composable () -> Unit,
    onRefreshHistory: () -> Unit = {}
) {
    val colors = BiliScriptTheme.colors
    val scope = rememberCoroutineScope()
    val keyboard = LocalSoftwareKeyboardController.current
    val drawerState = rememberDrawerState(initialValue = DrawerValue.Closed)
    var wasDrawerOpen by remember { mutableStateOf(false) }
    val latestRefreshHistory by rememberUpdatedState(onRefreshHistory)
    val latestHistoryKeyword by rememberUpdatedState(historyKeyword)
    val latestOnHistoryKeywordChange by rememberUpdatedState(onHistoryKeywordChange)

    LaunchedEffect(drawerState.currentValue) {
        when (drawerState.currentValue) {
            DrawerValue.Open -> {
                wasDrawerOpen = true
                latestRefreshHistory()
            }
            DrawerValue.Closed -> {
                if (wasDrawerOpen) {
                    wasDrawerOpen = false
                    keyboard?.hide()
                    if (latestHistoryKeyword.isNotEmpty()) {
                        latestOnHistoryKeywordChange("")
                    }
                }
            }
        }
    }

    BackHandler(enabled = drawerState.isOpen) {
        scope.launch { drawerState.close() }
    }

    ModalNavigationDrawer(
        drawerState = drawerState,
        // Keep edge-swipe disabled while closed so system back gestures and horizontal library chips remain unblocked.
        gesturesEnabled = drawerState.isOpen,
        scrimColor = colors.scrim,
        drawerContent = {
            ModalDrawerSheet(
                drawerContainerColor = colors.canvas,
                drawerContentColor = colors.textPrimary,
                drawerTonalElevation = 0.dp,
                drawerShape = RoundedCornerShape(
                    topEnd = BiliScriptRadius.xl,
                    bottomEnd = BiliScriptRadius.xl
                ),
                windowInsets = WindowInsets(0, 0, 0, 0),
                modifier = Modifier
                    .fillMaxHeight()
                    .fillMaxWidth(0.84f)
                    .widthIn(max = 360.dp)
                    .testTag("home_history_drawer")
            ) {
                Column(modifier = Modifier.fillMaxSize()) {
                    Surface(
                        color = colors.card,
                        tonalElevation = 0.dp,
                        shadowElevation = 0.dp
                    ) {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .statusBarsPadding()
                                .padding(
                                    horizontal = BiliScriptSpacing.lg,
                                    vertical = BiliScriptSpacing.md
                                )
                        ) {
                            HistoryHeaderAndFilter(
                                count = history.size,
                                keyword = historyKeyword,
                                onKeywordChange = onHistoryKeywordChange
                            )
                        }
                    }
                    HorizontalDivider(color = colors.border, thickness = 1.dp)
                    LazyColumn(
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxWidth()
                            .navigationBarsPadding()
                            .imePadding()
                            .testTag("home_history_list"),
                        contentPadding = PaddingValues(BiliScriptSpacing.lg),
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
                                        scope.launch { drawerState.close() }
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
    ) {
        Surface(
            modifier = Modifier
                .fillMaxSize()
                .testTag("home_screen"),
            color = colors.canvas
        ) {
            Column(modifier = Modifier.fillMaxSize()) {
                // Top bar
                Surface(
                    color = colors.card,
                    tonalElevation = 0.dp,
                    shadowElevation = 0.dp
                ) {
                    Column(modifier = Modifier.statusBarsPadding()) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(
                                    horizontal = BiliScriptSpacing.xs,
                                    vertical = BiliScriptSpacing.xs
                                ),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            BiliTouchIconButton(
                                onClick = {
                                    keyboard?.hide()
                                    scope.launch { drawerState.open() }
                                },
                                contentDescription = "阅读历史",
                                modifier = Modifier.testTag("home_history_drawer_button")
                            ) {
                                Icon(
                                    imageVector = Icons.Rounded.Menu,
                                    contentDescription = null
                                )
                            }
                            Spacer(modifier = Modifier.width(BiliScriptSpacing.xs))
                            Text(
                                text = "BiliScript",
                                style = MaterialTheme.typography.headlineMedium,
                                color = colors.textPrimary,
                                modifier = Modifier.weight(1f)
                            )
                            BiliTouchIconButton(
                                onClick = onOpenSettings,
                                contentDescription = "设置",
                                modifier = Modifier.testTag("home_settings_button")
                            ) {
                                Icon(
                                    imageVector = Icons.Rounded.Settings,
                                    contentDescription = null
                                )
                            }
                        }
                        HorizontalDivider(color = colors.border, thickness = 1.dp)
                    }
                }

                BoxWithConstraints(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth()
                ) {
                    val isWide = maxWidth >= 600.dp
                    if (isWide) {
                        val leftPaneWidth = ((maxWidth - BiliScriptSpacing.xl * 3) * 0.44f)
                            .coerceIn(260.dp, 380.dp)
                        Row(
                            modifier = Modifier
                                .fillMaxSize()
                                .navigationBarsPadding()
                                .padding(horizontal = BiliScriptSpacing.xl, vertical = BiliScriptSpacing.lg)
                                .testTag("home_wide_layout"),
                            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.xl)
                        ) {
                            Column(
                                modifier = Modifier
                                    .width(leftPaneWidth)
                                    .fillMaxHeight()
                                    .verticalScroll(rememberScrollState()),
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
                                    .fillMaxHeight()
                                    .verticalScroll(rememberScrollState()),
                                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.lg)
                            ) {
                                personalLibrarySlot()
                            }
                        }
                    } else {
                        LazyColumn(
                            modifier = Modifier
                                .fillMaxSize()
                                .navigationBarsPadding()
                                .testTag("home_compact_layout"),
                            contentPadding = PaddingValues(BiliScriptSpacing.lg),
                            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.lg)
                        ) {
                            item(key = "video_input") {
                                VideoInputCard(
                                    videoInput = videoInput,
                                    onVideoInputChange = onVideoInputChange,
                                    openingSource = openingSource,
                                    errorMessage = errorMessage,
                                    onSubmitInput = onSubmitInput,
                                    onPasteClipboard = onPasteClipboard
                                )
                            }

                            item(key = "personal_library") {
                                personalLibrarySlot()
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

    BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
        OutlinedTextField(
            value = videoInput,
            onValueChange = onVideoInputChange,
            modifier = Modifier
                .fillMaxWidth()
                .testTag("home_video_input"),
            singleLine = true,
            enabled = !busy,
            textStyle = MaterialTheme.typography.bodyLarge.copy(color = colors.textPrimary),
            placeholder = {
                Text(
                    text = "输入 B 站链接、短链或 BV/av 号",
                    style = MaterialTheme.typography.bodyMedium,
                    color = colors.textFaint,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            },
            trailingIcon = if (videoInput.isNotEmpty() && !busy) {
                {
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
            } else {
                null
            },
            shape = RoundedCornerShape(BiliScriptRadius.md),
            colors = OutlinedTextFieldDefaults.colors(
                focusedContainerColor = colors.surface2,
                unfocusedContainerColor = colors.surface2,
                disabledContainerColor = colors.surface3,
                focusedBorderColor = colors.accent,
                unfocusedBorderColor = colors.border,
                cursorColor = colors.accent
            ),
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(
                onDone = {
                    keyboard?.hide()
                    onSubmitInput()
                }
            )
        )

        Spacer(modifier = Modifier.height(BiliScriptSpacing.md))

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)
        ) {
            BiliPrimaryButton(
                text = "打开",
                onClick = {
                    keyboard?.hide()
                    onSubmitInput()
                },
                enabled = videoInput.isNotBlank() && !busy,
                busy = openingSource == OpeningSource.INPUT,
                modifier = Modifier
                    .weight(1f)
                    .testTag("home_open_button")
            )
            BiliSecondaryButton(
                text = "剪贴板粘贴",
                onClick = {
                    keyboard?.hide()
                    onPasteClipboard()
                },
                enabled = !busy,
                busy = openingSource == OpeningSource.CLIPBOARD,
                leadingIcon = {
                    Icon(
                        imageVector = Icons.Rounded.ContentPaste,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp)
                    )
                },
                modifier = Modifier
                    .weight(1f)
                    .testTag("home_paste_button")
            )
        }

        if (errorMessage != null) {
            Spacer(modifier = Modifier.height(BiliScriptSpacing.md))
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(BiliScriptRadius.sm))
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
            title = "阅读历史",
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
        OutlinedTextField(
            value = keyword,
            onValueChange = onKeywordChange,
            modifier = Modifier
                .fillMaxWidth()
                .testTag("home_history_filter"),
            singleLine = true,
            textStyle = MaterialTheme.typography.bodyMedium.copy(color = colors.textPrimary),
            placeholder = {
                Text(
                    text = "筛选历史记录",
                    style = MaterialTheme.typography.bodyMedium,
                    color = colors.textFaint
                )
            },
            leadingIcon = {
                Icon(
                    imageVector = Icons.Rounded.Search,
                    contentDescription = null,
                    tint = colors.textFaint,
                    modifier = Modifier.size(20.dp)
                )
            },
            trailingIcon = if (keyword.isNotEmpty()) {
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
            },
            shape = RoundedCornerShape(BiliScriptRadius.md),
            colors = OutlinedTextFieldDefaults.colors(
                focusedContainerColor = colors.card,
                unfocusedContainerColor = colors.card,
                focusedBorderColor = colors.accent,
                unfocusedBorderColor = colors.border,
                cursorColor = colors.accent
            )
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
            text = if (hasKeyword) "无匹配历史记录" else "暂无阅读历史",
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
