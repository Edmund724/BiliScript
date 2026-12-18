package com.biliscript.android.ui.reader

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.absolutePadding
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.PointerIcon
import androidx.compose.ui.input.pointer.pointerHoverIcon
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.runtime.key
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import com.biliscript.android.ui.theme.LocalWindowFold
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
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
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.CloseFullscreen
import androidx.compose.material.icons.outlined.EditNote
import androidx.compose.material.icons.outlined.History
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.OpenInFull
import androidx.compose.material.icons.outlined.PlayArrow
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.outlined.SmartDisplay
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.viewmodel.compose.viewModel
import com.biliscript.android.ui.chat.ChatDrafts
import com.biliscript.android.VideoOpening
import com.biliscript.android.model.ReaderSnapshotModel
import com.biliscript.android.openPlayer
import com.biliscript.android.playbackUri
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.chat.ChatFloatingMenu
import com.biliscript.android.ui.chat.ChatHistorySubpage
import com.biliscript.android.ui.chat.ChatPanel
import com.biliscript.android.ui.chat.ChatPanelInput
import com.biliscript.android.ui.navigation.LocalBottomOverlayPadding
import com.biliscript.android.ui.navigation.LocalRequestNotificationPermission
import com.biliscript.android.ui.navigation.ReaderRoute
import com.biliscript.android.ui.navigation.findActivity
import com.biliscript.android.ui.richmedia.RichMediaSandboxEngine
import com.biliscript.android.ui.share.CompanionInlineHandleWidth
import com.biliscript.android.ui.theme.biliHorizontalScroll
import com.biliscript.android.ui.theme.BiliPrimaryButton
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.BiliSegmentOption
import com.biliscript.android.ui.theme.BiliSegmentedControl
import com.biliscript.android.ui.theme.BiliSubpageScaffold
import com.biliscript.android.ui.theme.BiliSurfaceCard
import com.biliscript.android.ui.theme.BiliTouchIconButton
import com.biliscript.android.ui.theme.LocalPageGutter
import com.biliscript.android.ui.theme.safeTopPadding
import com.biliscript.android.ui.theme.tabularNumberStyle

internal const val WIDE_SPLIT_DEFAULT = 0.5f
internal const val WIDE_SPLIT_MIN = 0.30f
internal const val WIDE_SPLIT_MAX = 0.70f

private val videoTabs = listOf(
    BiliSegmentOption(READER_TAB_CHAT, "对话"),
    BiliSegmentOption(READER_TAB_SUBTITLES, "字幕")
)

private enum class InlineSubpage {
    NONE,
    NOTES,
    CONVERSATION_HISTORY
}

internal fun snapshotMatchesTarget(
    snapshot: ReaderSnapshotModel?,
    targetInput: String,
    targetClipKey: String
): Boolean {
    if (snapshot == null) return false
    if (targetClipKey.isNotBlank()) return snapshot.clipKey == targetClipKey
    if (targetInput.isBlank()) return true
    val normalized = targetInput.trim()
    if (snapshot.clip.url == normalized) return true
    val page = Regex("""[?&]p=(\d+)""").find(normalized)?.groupValues?.get(1)?.toIntOrNull() ?: 1
    if (page != snapshot.clip.pageIndex) return false
    return (snapshot.clip.aid > 0L && normalized.equals("av${snapshot.clip.aid}", ignoreCase = true)) ||
        (snapshot.clip.bvid.isNotBlank() && normalized.contains(snapshot.clip.bvid, ignoreCase = true))
}

@Composable
internal fun ReaderWorkspaceScreen(
    route: ReaderRoute,
    store: ReaderStore,
    onBack: () -> Unit,
    onOpenSettings: (initialGroup: String) -> Unit,
    onOpenAuthLogin: () -> Unit,
    modifier: Modifier = Modifier,
    applySystemInsets: Boolean = true,
    onTransferToMain: (() -> Unit)? = null,
    onOpenNotesExternal: (() -> Unit)? = null,
    onOpenConversationHistoryExternal: (() -> Unit)? = null,
    onRequestFullSheet: () -> Unit = {},
    controller: ReaderWorkspaceController? = null,
    shareFocusChatMode: Boolean = false,
    sheetIsFullscreen: Boolean = false,
    onToggleSheetFullscreen: (() -> Unit)? = null,
    imeVisibleOverride: Boolean? = null,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val requestNotificationPermission by rememberUpdatedState(LocalRequestNotificationPermission.current)
    val sessionObserver by rememberUpdatedState(LocalReaderSessionObserver.current)
    val conversationTextObserver by rememberUpdatedState(LocalReaderConversationTextObserver.current)
    val navigationMutex = LocalReaderNavigationMutex.current

    LaunchedEffect(Unit) {
        RichMediaSandboxEngine.prewarm(context)
    }

    val ownsController = controller == null
    var savedSession by rememberSaveable(stateSaver = ReaderSessionState.Saver) {
        mutableStateOf(ReaderSessionState.fromRoute(route))
    }
    val readerDrafts = if (ownsController) viewModel<ChatDrafts>().reader else null

    val activeController = controller ?: remember(store) {
        ReaderWorkspaceController(
            store = store,
            parentScope = scope,
            initialRoute = route,
            initialSession = savedSession,
            navigationMutex = navigationMutex,
            onRequestNotificationPermission = { requestNotificationPermission() },
            drafts = checkNotNull(readerDrafts)
        )
    }

    if (ownsController) {
        DisposableEffect(activeController) {
            onDispose { activeController.close() }
        }
        LaunchedEffect(
            activeController,
            route.input,
            route.clipKey,
            route.initialTab,
            route.conversationId,
            route.isNewConversation
        ) {
            activeController.bindRoute(route)
        }
    }

    LifecycleResumeEffect(activeController) {
        activeController.resumeVideo()
        onPauseOrDispose { activeController.flushNoteDraft() }
    }
    val uiState by activeController.state.collectAsState()
    var inlineSubpage by rememberSaveable(uiState.session.clipKey) { mutableStateOf(InlineSubpage.NONE) }
    LaunchedEffect(uiState.session.activeTab) {
        if (uiState.session.activeTab == READER_TAB_NOTES) {
            inlineSubpage = InlineSubpage.NOTES
            activeController.selectTab(READER_TAB_CHAT)
        }
    }
    var showMultiPagePicker by rememberSaveable(uiState.session.clipKey) { mutableStateOf(false) }
    if (ownsController) {
        LaunchedEffect(uiState.session) {
            savedSession = uiState.session
        }
    }

    // Report session and active conversation JSON upstream for Activity state restoration & handoff.
    LaunchedEffect(uiState.session) {
        if (uiState.session.hasTarget()) {
            sessionObserver(uiState.session)
        }
    }
    LaunchedEffect(uiState.activeConversationJson) {
        conversationTextObserver(uiState.activeConversationJson)
    }

    val jumpToBilibili = remember(activeController, context) {
        fun(seconds: Double?) {
            activeController.setPlayerError(null)
            val clip = activeController.state.value.matchedSnapshot?.clip ?: return
            val uri = playbackUri(clip.rawClipJson, seconds)
            if (uri == null) {
                activeController.setPlayerError("当前视频缺少有效播放定位信息，无法跳转 B 站客户端。")
                return
            }
            val activity = context.findActivity()
            if (activity == null || !activity.openPlayer(uri)) {
                activeController.setPlayerError("未检测到可用的 B 站客户端，请安装或更新后重试。")
            }
        }
    }

    if (inlineSubpage != InlineSubpage.NONE) {
        BackHandler {
            inlineSubpage = InlineSubpage.NONE
        }
    }

    val matchedSnapshot = uiState.matchedSnapshot
    if (showMultiPagePicker && matchedSnapshot != null && matchedSnapshot.pages.size > 1) {
        MultiPagePickerDialog(
            pages = matchedSnapshot.pages,
            currentPageIndex = matchedSnapshot.clip.pageIndex,
            currentCid = matchedSnapshot.clip.cid,
            onSelectPage = { page ->
                showMultiPagePicker = false
                activeController.selectVideoPage(page)
            },
            onDismiss = { showMultiPagePicker = false }
        )
    }

    if (inlineSubpage != InlineSubpage.NONE) {
        val notesListState = rememberLazyListState()
        val historyListState = rememberLazyListState()
        val activeListState = when (inlineSubpage) {
            InlineSubpage.NOTES -> notesListState
            InlineSubpage.CONVERSATION_HISTORY -> historyListState
            InlineSubpage.NONE -> notesListState
        }
        val isInlineScrolled by remember(activeListState) {
            derivedStateOf {
                activeListState.firstVisibleItemIndex > 0 || activeListState.firstVisibleItemScrollOffset > 0
            }
        }
        BiliSubpageScaffold(
            title = if (inlineSubpage == InlineSubpage.NOTES) "笔记与摘录" else "对话历史",
            isScrolled = isInlineScrolled,
            modifier = modifier.testTag(
                if (inlineSubpage == InlineSubpage.NOTES) "reader_inline_notes_page"
                else "reader_inline_history_page"
            ),
            onBack = { inlineSubpage = InlineSubpage.NONE },
            backContentDescription = "返回阅读",
            applyStatusBarPadding = applySystemInsets
        ) { topOverlayPadding ->
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .let { if (applySystemInsets) it.imePadding() else it }
            ) {
                when (inlineSubpage) {
                    InlineSubpage.NOTES -> {
                        NotesPanel(
                            noteDraft = uiState.noteDraft,
                            onNoteDraftChange = activeController::updateNoteDraft,
                            saving = uiState.noteSaving,
                            savedNotice = uiState.noteSavedNotice,
                            highlights = uiState.highlights,
                            onSaveNow = activeController::saveNoteNow,
                            onDeleteHighlight = activeController::deleteHighlight,
                            onJumpToBilibili = jumpToBilibili,
                            onRequestFullSheet = onRequestFullSheet,
                            clip = matchedSnapshot?.clip,
                            overview = uiState.effectiveOverview,
                            cues = uiState.effectiveSubtitles,
                            onFlushDraft = activeController::flushNoteDraft,
                            topOverlayPadding = topOverlayPadding,
                            listState = notesListState
                        )
                    }
                    InlineSubpage.CONVERSATION_HISTORY -> {
                        ChatHistorySubpage(
                            conversations = uiState.conversations,
                            activeConversationId = uiState.session.conversationId,
                            loading = uiState.conversationsLoading,
                            onSelectConversation = { item ->
                                activeController.selectConversation(item.id)
                                inlineSubpage = InlineSubpage.NONE
                            },
                            onNewConversation = {
                                activeController.startNewConversation(switchToChatTab = true)
                                inlineSubpage = InlineSubpage.NONE
                            },
                            onDeleteConversation = activeController::deleteConversation,
                            topOverlayPadding = topOverlayPadding,
                            listState = historyListState
                        )
                    }
                    InlineSubpage.NONE -> Unit
                }
            }
        }
        return
    }

    val settings = uiState.settings
    val openConversationHistory: () -> Unit = {
        activeController.refreshConversations()
        if (onOpenConversationHistoryExternal != null) {
            onOpenConversationHistoryExternal()
        } else {
            inlineSubpage = InlineSubpage.CONVERSATION_HISTORY
        }
    }
    ReaderWorkspaceContent(
        snapshot = matchedSnapshot,
        loadingVideo = uiState.loadingVideo,
        loadError = uiState.loadError,
        playerError = uiState.playerError,
        activeTab = uiState.session.activeTab,
        onSelectTab = activeController::selectTab,
        onRetryLoad = activeController::retryLoad,
        onBack = onBack,
        onOpenMultiPagePicker = { showMultiPagePicker = true },
        onJumpToBilibili = jumpToBilibili,
        onOpenNotes = {
            if (onOpenNotesExternal != null) {
                onOpenNotesExternal()
            } else {
                inlineSubpage = InlineSubpage.NOTES
            }
        },
        onOpenSettings = { onOpenSettings("") },
        onTransferToMain = onTransferToMain,
        applySystemInsets = applySystemInsets,
        subtitlesContent = {
            val currentSnapshot = matchedSnapshot ?: return@ReaderWorkspaceContent
            val clip = currentSnapshot.clip
            SubtitlePanel(
                clip = clip,
                videoOpening = store.videoOpening.collectAsState().value ?: VideoOpening(),
                cues = uiState.effectiveSubtitles,
                secondaryCues = uiState.effectiveSecondary,
                subtitleLoading = uiState.subtitleLoading,
                activeAsrTask = uiState.activeAsrTask,
                asrProgress = uiState.asrProgress,
                searchQuery = uiState.subtitleSearchQuery,
                onSearchQueryChange = activeController::updateSubtitleSearchQuery,
                onSelectTrack = activeController::selectSubtitleTrack,
                onCancelTask = activeController::cancelTask,
                onJumpToBilibili = jumpToBilibili,
                onOpenAuthLogin = onOpenAuthLogin,
                onRequestFullSheet = onRequestFullSheet,
                secondaryLang = uiState.secondaryLang,
                bilingualEnabled = uiState.effectiveBilingualEnabled,
                bilingualDisplayOrder = settings.bilingualDisplayOrder,
                targetLanguage = settings.readerBilingualTargetLang,
                fontSizeScale = settings.readerFontSizeScale,
                defaultExportFormat = settings.defaultSubtitleExportFormat,
                asrEligible = currentSnapshot.asrEligible,
                asrFraction = uiState.asrFraction,
                asrPreview = uiState.asrPreview,
                asrError = uiState.asrError,
                activeTranslationTask = uiState.activeTranslationTask,
                translationError = uiState.translationError,
                highlights = uiState.highlights,
                onToggleBilingual = activeController::toggleBilingual,
                onSelectTargetLanguage = activeController::selectTargetLanguage,
                onStartAsr = activeController::startAsr,
                onRetryAsr = activeController::startAsr,
                onSaveHighlights = activeController::saveHighlights,
                onQuoteToChat = activeController::quoteSubtitleToChat
            )
        },
        chatContent = {
            ChatPanel(
                modifier = Modifier.padding(bottom = LocalBottomOverlayPadding.current),
                input = ChatPanelInput(
                    overview = {
                        OverviewPanel(
                            overview = uiState.effectiveOverview,
                            activeOverviewTask = uiState.activeOverviewTask,
                            overviewStream = activeController.overviewStream,
                            errorMessage = uiState.overviewError,
                            onGenerateOverview = {
                                activeController.requestOverviewGeneration(forceRefresh = false, costConfirmed = false)
                            },
                            onCancelTask = activeController::cancelTask,
                            onJumpToBilibili = jumpToBilibili,
                            activeAsrTask = uiState.activeAsrTask,
                            chainingAsrForOverview = uiState.chainingAsrForOverview,
                            asrProgress = uiState.asrProgress,
                            costGuardMessage = uiState.overviewCostGuardMessage,
                            aiProviderConfigured = uiState.aiProviderConfigured,
                            hasSubtitles = uiState.effectiveSubtitles.isNotEmpty(),
                            asrEligible = matchedSnapshot?.asrEligible == true,
                            summaryIncludeComments = settings.summaryIncludeComments,
                            summaryIncludeDanmaku = settings.summaryIncludeDanmaku,
                            onForceRefresh = {
                                activeController.requestOverviewGeneration(forceRefresh = true, costConfirmed = false)
                            },
                            onConfirmCostGuard = activeController::confirmOverviewCostGuard,
                            onDismissCostGuard = activeController::dismissOverviewCostGuard,
                            onCancelAsrChain = activeController::cancelAsrChainForOverview,
                            onOpenAiSettings = { onOpenSettings("ai") }
                        )
                    },
                    overviewQuestions = if (uiState.activeOverviewTask == null) uiState.effectiveOverview?.questions.orEmpty() else emptyList(),
                    openAtOverview = uiState.openAtOverview || uiState.overviewCostGuardMessage != null,
                    conversationReady = uiState.conversationReady,
                    messages = uiState.chatMessages,
                    activeConversationTitle = uiState.activeConversationTitle,
                    videoTitle = matchedSnapshot?.clip?.title.orEmpty(),
                    activeChatTask = uiState.activeChatTask,
                    chatStream = activeController.chatStream,
                    draft = uiState.currentChatDraft,
                    onDraftChange = activeController::updateChatDraft,
                    modelChoices = uiState.aiModelChoices,
                    defaultProviderId = settings.defaultModel,
                    defaultModel = settings.defaultAiModel,
                    defaultThinkingLevel = settings.aiThinkingLevel,
                    chatThinkingLevel = settings.chatThinkingLevel,
                    onThinkingLevelChange = activeController::selectThinkingLevel,
                    errorMessage = uiState.chatError,
                    costGuardMessage = uiState.chatCostGuardMessage,
                    onSendMessage = { activeController.sendChatMessage() },
                    onSendQuickPrompt = { prompt -> activeController.sendChatMessage(quickPromptOverride = prompt) },
                    onEditAndResend = activeController::editAndResendChatMessage,
                    onRegenerate = activeController::regenerateAssistantMessage,
                    onSaveToNotes = { md -> activeController.appendToNoteDraft(md) },
                    onConfirmCostGuard = activeController::confirmChatCostGuard,
                    onDismissCostGuard = activeController::dismissChatCostGuard,
                    onCancelTask = activeController::cancelTask,
                    onOpenConversationHistory = openConversationHistory,
                    onNewConversation = { activeController.startNewConversation(switchToChatTab = false) },
                    onJumpToTime = jumpToBilibili,
                    onRequestFullSheet = onRequestFullSheet,
                    isVideoContext = true,
                    showHeader = !shareFocusChatMode,
                    imeVisibleOverride = imeVisibleOverride
                )
            )
        },
        modifier = modifier,
        shareFocusChatMode = shareFocusChatMode,
        sheetIsFullscreen = sheetIsFullscreen,
        onToggleSheetFullscreen = onToggleSheetFullscreen,
        onOpenConversationHistory = openConversationHistory
    )
}

@Composable
internal fun ReaderWorkspaceContent(
    snapshot: ReaderSnapshotModel?,
    loadingVideo: Boolean,
    loadError: String?,
    playerError: String?,
    activeTab: String,
    onSelectTab: (String) -> Unit,
    onRetryLoad: () -> Unit,
    onBack: () -> Unit,
    onOpenMultiPagePicker: () -> Unit,
    onJumpToBilibili: (Double?) -> Unit,
    onOpenNotes: () -> Unit,
    onOpenSettings: () -> Unit,
    onTransferToMain: (() -> Unit)? = null,
    applySystemInsets: Boolean = true,
    initialSplitFraction: Float = WIDE_SPLIT_DEFAULT,
    onSplitFractionChange: (Float) -> Unit = {},
    subtitlesContent: @Composable () -> Unit,
    chatContent: @Composable () -> Unit,
    modifier: Modifier = Modifier,
    shareFocusChatMode: Boolean = false,
    sheetIsFullscreen: Boolean = false,
    onToggleSheetFullscreen: (() -> Unit)? = null,
    onOpenConversationHistory: (() -> Unit)? = null
) {
    val colors = BiliScriptTheme.colors
    val activeClip = snapshot?.clip
    val hasMultiPages = (snapshot?.pages?.size ?: 0) > 1
    val multiPageLabel = if (hasMultiPages) {
        "P${activeClip?.pageIndex ?: 1}/${snapshot?.pages?.size ?: 1}"
    } else {
        ""
    }

    val stackedSelectedTab = if (activeTab == READER_TAB_SUBTITLES) READER_TAB_SUBTITLES else READER_TAB_CHAT
    val density = LocalDensity.current
    val fold = LocalWindowFold.current?.takeIf { it.vertical }
    var foldStart by remember(fold) { mutableStateOf(Dp.Unspecified) }
    var splitFraction by rememberSaveable {
        mutableFloatStateOf(initialSplitFraction.coerceIn(WIDE_SPLIT_MIN, WIDE_SPLIT_MAX))
    }

    Surface(
        modifier = modifier
            .fillMaxSize()
            .testTag("reader_screen"),
        color = colors.canvas
    ) {
        BoxWithConstraints(
            Modifier.fillMaxSize().then(
                if (fold == null) Modifier else Modifier.onGloballyPositioned { coordinates ->
                    val local = coordinates.windowToLocal(Offset(fold.bounds.left.toFloat(), fold.bounds.top.toFloat()))
                    foldStart = with(density) { local.x.toDp() }
                }
            )
        ) {
            val foldWidth = with(density) { (fold?.bounds?.width ?: 0).toDp() }
            val intersects = fold != null && foldStart.value.isFinite() && foldStart > 0.dp && foldStart < maxWidth
            val trailing = maxWidth - foldStart - foldWidth
            val span = intersects && foldStart >= MinReaderPane && trailing >= MinReaderPane
            val useSingleSide = intersects && !span
            val leftInset = if (useSingleSide && trailing >= foldStart) foldStart + foldWidth else 0.dp
            val rightInset = if (useSingleSide && trailing < foldStart) maxWidth - foldStart else 0.dp
            val availableWidth = maxWidth - leftInset - rightInset
            val availableHeight = maxHeight
            val isWide = span || availableWidth >= WIDE_SCREEN_MIN_WIDTH_DP.dp
            val isUltraShort = !isWide && availableHeight < ULTRA_SHORT_MAX_HEIGHT_DP.dp
            BackHandler(enabled = !isWide && stackedSelectedTab == READER_TAB_SUBTITLES) {
                onSelectTab(READER_TAB_CHAT)
            }

            Column(modifier = Modifier.fillMaxSize().absolutePadding(left = leftInset, right = rightInset)) {
                when {
                    shareFocusChatMode -> {
                        ShareFocusChatHeaderBar(
                            onClose = onBack,
                            hasMultiPages = hasMultiPages,
                            multiPageLabel = multiPageLabel,
                            canOpenDetails = activeClip != null,
                            sheetIsFullscreen = sheetIsFullscreen,
                            onOpenMultiPagePicker = onOpenMultiPagePicker,
                            onOpenConversationHistory = onOpenConversationHistory,
                            onOpenNotes = onOpenNotes,
                            onToggleSheetFullscreen = onToggleSheetFullscreen,
                            onTransferToMain = onTransferToMain,
                            applyStatusBarPadding = applySystemInsets
                        )
                    }
                    isUltraShort -> {
                        UltraShortMergedHeaderBar(
                            title = activeClip?.title?.ifBlank { "阅读器" }
                                ?: if (loadingVideo) "加载中..." else "阅读器",
                            showTitle = availableWidth >= 460.dp,
                            activeTab = stackedSelectedTab,
                            onSelectTab = onSelectTab,
                            hasMultiPages = hasMultiPages,
                            multiPageLabel = multiPageLabel,
                            canOpenBilibili = activeClip != null,
                            backContentDescription = "返回",
                            onBack = onBack,
                            onOpenMultiPagePicker = onOpenMultiPagePicker,
                            onOpenBilibili = { onJumpToBilibili(null) },
                            onOpenNotes = onOpenNotes,
                            onOpenSettings = onOpenSettings,
                            sheetIsFullscreen = sheetIsFullscreen,
                            onToggleSheetFullscreen = onToggleSheetFullscreen,
                            onTransferToMain = onTransferToMain,
                            applyStatusBarPadding = applySystemInsets
                        )
                    }
                    else -> {
                        ReaderTopHeaderBar(
                            title = activeClip?.title?.ifBlank { "加载中..." }
                                ?: if (loadingVideo) "加载中..." else "阅读器",
                            hasMultiPages = hasMultiPages,
                            multiPageLabel = multiPageLabel,
                            canOpenBilibili = activeClip != null,
                            backContentDescription = "返回",
                            onBack = onBack,
                            onOpenMultiPagePicker = onOpenMultiPagePicker,
                            onOpenBilibili = { onJumpToBilibili(null) },
                            onOpenNotes = onOpenNotes,
                            onOpenSettings = onOpenSettings,
                            sheetIsFullscreen = sheetIsFullscreen,
                            onToggleSheetFullscreen = onToggleSheetFullscreen,
                            onTransferToMain = onTransferToMain,
                            applyStatusBarPadding = applySystemInsets
                        )
                    }
                }
                if (!isWide && (!isUltraShort || shareFocusChatMode)) {
                    Box(
                        modifier = Modifier.fillMaxWidth()
                            .padding(horizontal = BiliScriptTheme.pageGutter, vertical = BiliScriptSpacing.related)
                            .testTag("reader_stacked_tab_bar")
                    ) {
                        BiliSegmentedControl(
                            options = videoTabs,
                            selected = stackedSelectedTab,
                            onSelect = onSelectTab,
                            backdropColor = colors.canvas
                        )
                    }
                }

                if (!playerError.isNullOrBlank()) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(colors.dangerSoft)
                            .padding(horizontal = BiliScriptTheme.pageGutter, vertical = BiliScriptSpacing.detail)
                            .testTag("reader_player_error")
                    ) {
                        Text(
                            text = playerError,
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.danger
                        )
                    }
                }

                Box(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth()
                        .let { if (applySystemInsets) it.imePadding() else it }
                ) {
                    when {
                        loadingVideo && activeClip == null -> {
                            Box(
                                modifier = Modifier.fillMaxSize(),
                                contentAlignment = Alignment.Center
                            ) {
                                Column(
                                    horizontalAlignment = Alignment.CenterHorizontally,
                                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
                                ) {
                                    CircularProgressIndicator(
                                        modifier = Modifier.size(24.dp),
                                        strokeWidth = 2.dp,
                                        color = colors.accent
                                    )
                                    Text(
                                        text = "正在加载视频信息...",
                                        style = MaterialTheme.typography.bodyMedium,
                                        color = colors.textSecondary
                                    )
                                }
                            }
                        }
                        loadError != null && activeClip == null -> {
                            Box(
                                modifier = Modifier
                                    .fillMaxSize()
                                    .padding(bottom = LocalBottomOverlayPadding.current)
                                    .padding(BiliScriptTheme.pageGutter),
                                contentAlignment = Alignment.Center
                            ) {
                                BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                                    Text(
                                        text = loadError,
                                        style = MaterialTheme.typography.bodyMedium,
                                        color = colors.danger
                                    )
                                    Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
                                    BiliPrimaryButton(
                                        text = "重新加载",
                                        onClick = onRetryLoad
                                    )
                                }
                            }
                        }
                        activeClip != null -> key(activeClip.clipKey) {
                            ReaderPanes(
                                wide = isWide,
                                short = isUltraShort,
                                selected = stackedSelectedTab,
                                hinge = if (span) foldStart to foldWidth else null,
                                splitFraction = splitFraction,
                                onSplitFractionChange = { next ->
                                    splitFraction = next
                                    onSplitFractionChange(next)
                                },
                                subtitlesContent = subtitlesContent,
                                chatContent = chatContent
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ShareFocusChatHeaderBar(
    onClose: () -> Unit,
    hasMultiPages: Boolean,
    multiPageLabel: String,
    canOpenDetails: Boolean,
    sheetIsFullscreen: Boolean,
    onOpenMultiPagePicker: () -> Unit,
    onOpenConversationHistory: (() -> Unit)?,
    onOpenNotes: () -> Unit,
    onToggleSheetFullscreen: (() -> Unit)?,
    onTransferToMain: (() -> Unit)?,
    applyStatusBarPadding: Boolean
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .then(if (applyStatusBarPadding) Modifier.safeTopPadding() else Modifier)
            .padding(horizontal = BiliScriptSpacing.related)
            .testTag("reader_top_bar"),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Row(
            modifier = Modifier.weight(1f),
            verticalAlignment = Alignment.CenterVertically
        ) {
            BiliTouchIconButton(
                onClick = onClose,
                contentDescription = "关闭伴读",
                modifier = Modifier.testTag("share_close_button")
            ) {
                Icon(Icons.Outlined.Close, contentDescription = null)
            }
            if (sheetIsFullscreen && onOpenConversationHistory != null) {
                BiliTouchIconButton(
                    onClick = onOpenConversationHistory,
                    contentDescription = "历史对话",
                    enabled = canOpenDetails,
                    modifier = Modifier.testTag("reader_chat_history_button")
                ) {
                    Icon(
                        imageVector = Icons.Outlined.History,
                        contentDescription = null,
                        modifier = Modifier.size(20.dp)
                    )
                }
            }
            if (sheetIsFullscreen && hasMultiPages) {
                MultiPageChip(label = multiPageLabel, onClick = onOpenMultiPagePicker)
            }
        }
        Spacer(Modifier.width(CompanionInlineHandleWidth))
        Row(
            modifier = Modifier.weight(1f),
            horizontalArrangement = Arrangement.End,
            verticalAlignment = Alignment.CenterVertically
        ) {
            BiliTouchIconButton(
                onClick = onOpenNotes,
                contentDescription = "笔记与摘录",
                enabled = canOpenDetails,
                modifier = Modifier.testTag("reader_notes_button")
            ) {
                Icon(
                    imageVector = Icons.Outlined.EditNote,
                    contentDescription = null,
                    modifier = Modifier.size(20.dp)
                )
            }
            SheetFullscreenOrTransferButton(
                sheetIsFullscreen = sheetIsFullscreen,
                onToggleSheetFullscreen = onToggleSheetFullscreen,
                onTransferToMain = onTransferToMain
            )
        }
    }
}

@Composable
private fun SheetFullscreenOrTransferButton(
    sheetIsFullscreen: Boolean,
    onToggleSheetFullscreen: (() -> Unit)?,
    onTransferToMain: (() -> Unit)?,
    iconSize: Dp = 20.dp
) {
    if (onToggleSheetFullscreen != null) {
        BiliTouchIconButton(
            onClick = onToggleSheetFullscreen,
            contentDescription = if (sheetIsFullscreen) "恢复半屏" else "展开全屏",
            modifier = Modifier.testTag("reader_toggle_fullscreen_button")
        ) {
            Icon(
                imageVector = if (sheetIsFullscreen) {
                    Icons.Outlined.CloseFullscreen
                } else {
                    Icons.Outlined.OpenInFull
                },
                contentDescription = null,
                modifier = Modifier.size(iconSize)
            )
        }
    } else if (onTransferToMain != null) {
        BiliTouchIconButton(
            onClick = onTransferToMain,
            contentDescription = "转入主应用",
            modifier = Modifier.testTag("reader_transfer_main_button")
        ) {
            Icon(
                imageVector = Icons.Outlined.OpenInFull,
                contentDescription = null,
                modifier = Modifier.size(iconSize)
            )
        }
    }
}

@Composable
private fun ReaderTopHeaderBar(
    title: String,
    hasMultiPages: Boolean,
    multiPageLabel: String,
    canOpenBilibili: Boolean,
    backContentDescription: String,
    onBack: () -> Unit,
    onOpenMultiPagePicker: () -> Unit,
    onOpenBilibili: () -> Unit,
    onOpenNotes: () -> Unit,
    onOpenSettings: () -> Unit,
    sheetIsFullscreen: Boolean,
    onToggleSheetFullscreen: (() -> Unit)?,
    onTransferToMain: (() -> Unit)?,
    applyStatusBarPadding: Boolean
) {
    val colors = BiliScriptTheme.colors
    var moreMenuOpen by remember { mutableStateOf(false) }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .then(if (applyStatusBarPadding) Modifier.safeTopPadding() else Modifier)
            .testTag("reader_top_bar")
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(BiliScriptSpacing.detail),
            verticalAlignment = Alignment.CenterVertically
        ) {
            BiliTouchIconButton(
                onClick = onBack,
                contentDescription = backContentDescription,
                modifier = Modifier.testTag("reader_back_button")
            ) {
                Icon(
                    imageVector = Icons.AutoMirrored.Outlined.ArrowBack,
                    contentDescription = null
                )
            }
            Text(
                text = title,
                style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                color = colors.textPrimary,
                textAlign = TextAlign.Start,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier
                    .weight(1f)
                    .padding(horizontal = BiliScriptSpacing.detail)
                    .testTag("reader_title")
            )
            if (hasMultiPages) {
                MultiPageChip(
                    label = multiPageLabel,
                    onClick = onOpenMultiPagePicker
                )
            }
            BiliTouchIconButton(
                onClick = onOpenBilibili,
                contentDescription = "在 B 站打开",
                enabled = canOpenBilibili,
                tint = colors.tintedAccentText,
                modifier = Modifier.testTag("reader_open_bilibili_button")
            ) {
                Icon(
                    imageVector = Icons.Outlined.SmartDisplay,
                    contentDescription = null,
                    modifier = Modifier.size(21.dp)
                )
            }
            Box {
                BiliTouchIconButton(
                    onClick = { moreMenuOpen = true },
                    contentDescription = "更多操作",
                    tint = colors.textSecondary,
                    modifier = Modifier.testTag("reader_more_button")
                ) {
                    Icon(
                        imageVector = Icons.Outlined.MoreVert,
                        contentDescription = null,
                        modifier = Modifier.size(20.dp)
                    )
                }
                ChatFloatingMenu(
                    expanded = moreMenuOpen,
                    onDismissRequest = { moreMenuOpen = false },
                    preferEndAligned = true,
                    cornerRadius = if (colors.isEditorial) 14.dp else 18.dp
                ) {
                    DropdownMenuItem(
                        text = {
                            Text(
                                text = "笔记与摘录",
                                style = MaterialTheme.typography.bodyMedium,
                                color = if (canOpenBilibili) colors.textPrimary else colors.textFaint
                            )
                        },
                        leadingIcon = {
                            Icon(
                                imageVector = Icons.Outlined.EditNote,
                                contentDescription = null,
                                tint = colors.textSecondary,
                                modifier = Modifier.size(18.dp)
                            )
                        },
                        enabled = canOpenBilibili,
                        onClick = {
                            moreMenuOpen = false
                            onOpenNotes()
                        },
                        modifier = Modifier.testTag("reader_notes_button")
                    )
                    if (onToggleSheetFullscreen != null || onTransferToMain != null) {
                        val label = when {
                            onToggleSheetFullscreen != null && sheetIsFullscreen -> "收起到 70%"
                            onToggleSheetFullscreen != null -> "展开全屏"
                            else -> "在主应用全屏打开"
                        }
                        DropdownMenuItem(
                            text = {
                                Text(
                                    text = label,
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = colors.textPrimary
                                )
                            },
                            leadingIcon = {
                                Icon(
                                    imageVector = if (sheetIsFullscreen) Icons.Outlined.CloseFullscreen else Icons.Outlined.OpenInFull,
                                    contentDescription = null,
                                    tint = colors.textSecondary,
                                    modifier = Modifier.size(18.dp)
                                )
                            },
                            onClick = {
                                moreMenuOpen = false
                                (onToggleSheetFullscreen ?: onTransferToMain)?.invoke()
                            }
                        )
                    }
                    DropdownMenuItem(
                        text = {
                            Text(
                                text = "设置",
                                style = MaterialTheme.typography.bodyMedium,
                                color = colors.textPrimary
                            )
                        },
                        leadingIcon = {
                            Icon(
                                imageVector = Icons.Outlined.Settings,
                                contentDescription = null,
                                tint = colors.textSecondary,
                                modifier = Modifier.size(18.dp)
                            )
                        },
                        onClick = {
                            moreMenuOpen = false
                            onOpenSettings()
                        },
                        modifier = Modifier.testTag("reader_settings_button")
                    )
                }
            }
        }
    }
}

@Composable
private fun UltraShortMergedHeaderBar(
    title: String,
    showTitle: Boolean,
    activeTab: String,
    onSelectTab: (String) -> Unit,
    hasMultiPages: Boolean,
    multiPageLabel: String,
    canOpenBilibili: Boolean,
    backContentDescription: String,
    onBack: () -> Unit,
    onOpenMultiPagePicker: () -> Unit,
    onOpenBilibili: () -> Unit,
    onOpenNotes: () -> Unit,
    onOpenSettings: () -> Unit,
    sheetIsFullscreen: Boolean,
    onToggleSheetFullscreen: (() -> Unit)?,
    onTransferToMain: (() -> Unit)?,
    applyStatusBarPadding: Boolean
) {
    val colors = BiliScriptTheme.colors
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .then(if (applyStatusBarPadding) Modifier.safeTopPadding() else Modifier)
            .testTag("reader_compact_merged_bar")
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .height(48.dp)
                .padding(horizontal = BiliScriptSpacing.detail),
            verticalAlignment = Alignment.CenterVertically
        ) {
            BiliTouchIconButton(
                onClick = onBack,
                contentDescription = backContentDescription,
                modifier = Modifier.testTag("reader_back_button")
            ) {
                Icon(
                    imageVector = Icons.AutoMirrored.Outlined.ArrowBack,
                    contentDescription = null,
                    modifier = Modifier.size(20.dp)
                )
            }
            Row(
                modifier = Modifier
                    .weight(1f)
                    .biliHorizontalScroll(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
            ) {
                BiliSegmentedControl(
                    options = videoTabs,
                    selected = activeTab,
                    onSelect = onSelectTab,
                    fillWidth = false,
                    compact = true,
                    backdropColor = colors.canvas
                )
                if (showTitle) {
                    Text(
                        text = title,
                        style = MaterialTheme.typography.titleSmall,
                        color = colors.textPrimary,
                        textAlign = TextAlign.Center,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier
                            .padding(horizontal = BiliScriptSpacing.detail)
                            .testTag("reader_title")
                    )
                }
                if (hasMultiPages) {
                    MultiPageChip(
                        label = multiPageLabel,
                        onClick = onOpenMultiPagePicker
                    )
                }
            }
            BiliTouchIconButton(
                onClick = onOpenBilibili,
                contentDescription = "在 B 站打开",
                enabled = canOpenBilibili,
                tint = colors.accent,
                modifier = Modifier.testTag("reader_open_bilibili_button")
            ) {
                Icon(
                    imageVector = Icons.Outlined.PlayArrow,
                    contentDescription = null,
                    modifier = Modifier.size(20.dp)
                )
            }
            BiliTouchIconButton(
                onClick = onOpenNotes,
                contentDescription = "笔记",
                enabled = canOpenBilibili,
                modifier = Modifier.testTag("reader_notes_button")
            ) {
                Icon(
                    imageVector = Icons.Outlined.EditNote,
                    contentDescription = null,
                    modifier = Modifier.size(20.dp)
                )
            }
            SheetFullscreenOrTransferButton(
                sheetIsFullscreen = sheetIsFullscreen,
                onToggleSheetFullscreen = onToggleSheetFullscreen,
                onTransferToMain = onTransferToMain,
                iconSize = 18.dp
            )
            BiliTouchIconButton(
                onClick = onOpenSettings,
                contentDescription = "设置",
                modifier = Modifier.testTag("reader_settings_button")
            ) {
                Icon(
                    imageVector = Icons.Outlined.Settings,
                    contentDescription = null,
                    modifier = Modifier.size(20.dp)
                )
            }
        }
    }
}

@Composable
private fun MultiPageChip(
    label: String,
    onClick: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    val shape = RoundedCornerShape(BiliScriptRadius.pill)
    Surface(
        modifier = Modifier
            .heightIn(min = BiliScriptTouchMin)
            .clip(shape)
            .clickable(role = Role.Button, onClick = onClick)
            .semantics { contentDescription = "选择分 P：$label" }
            .testTag("reader_multip_button"),
        shape = shape,
        color = colors.accentSoft,
        border = BorderStroke(1.dp, colors.accent.copy(alpha = 0.24f)),
        tonalElevation = 0.dp
    ) {
        Row(
            modifier = Modifier.padding(horizontal = BiliScriptSpacing.related),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
        ) {
            Text(
                text = label,
                style = tabularNumberStyle(MaterialTheme.typography.labelMedium),
                color = colors.accent,
                maxLines = 1
            )
            Icon(
                imageVector = Icons.Outlined.KeyboardArrowDown,
                contentDescription = null,
                tint = colors.accent,
                modifier = Modifier.size(16.dp)
            )
        }
    }
}

private val MinReaderPane = 272.dp

@Composable
private fun ReaderPanes(
    wide: Boolean,
    short: Boolean,
    selected: String,
    hinge: Pair<Dp, Dp>?,
    splitFraction: Float,
    onSplitFractionChange: (Float) -> Unit,
    subtitlesContent: @Composable () -> Unit,
    chatContent: @Composable () -> Unit
) {
    val panels = rememberSaveableStateHolder()
    val layoutTag = when {
        wide -> "reader_wide_layout"
        short -> "reader_compact_content"
        else -> "reader_standard_layout"
    }
    BoxWithConstraints(Modifier.fillMaxSize().testTag(layoutTag)) {
        val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
        val gap = hinge?.second ?: if (wide) BiliScriptTouchMin else 0.dp
        val panesWidth = maxWidth - gap
        val range = (MinReaderPane / panesWidth).coerceIn(WIDE_SPLIT_MIN, 0.5f)
        val limits = range..(1f - range)
        val fraction = splitFraction.coerceIn(limits)
        val subtitleWidth = when {
            !wide -> maxWidth
            hinge == null -> panesWidth * fraction
            rtl -> panesWidth - hinge.first
            else -> hinge.first
        }
        val chatWidth = if (wide) panesWidth - subtitleWidth else maxWidth
        Row(Modifier.fillMaxSize()) {
            if (wide || selected == READER_TAB_SUBTITLES) {
                Box(Modifier.width(subtitleWidth).fillMaxHeight().then(
                    if (wide) Modifier.testTag("reader_wide_left_pane") else Modifier
                )) {
                    CompositionLocalProvider(LocalPageGutter provides BiliScriptSpacing.gutterFor(subtitleWidth)) {
                        panels.SaveableStateProvider(READER_TAB_SUBTITLES, subtitlesContent)
                    }
                }
            }
            if (hinge != null) {
                Spacer(Modifier.width(gap))
            } else if (wide) {
                ReaderDivider(panesWidth, fraction, limits, rtl, onSplitFractionChange)
            }
            if (wide || selected == READER_TAB_CHAT) {
                Box(Modifier.weight(1f).fillMaxHeight().then(
                    if (wide) Modifier.testTag("reader_wide_right_pane") else Modifier
                )) {
                    CompositionLocalProvider(LocalPageGutter provides BiliScriptSpacing.gutterFor(chatWidth)) {
                        panels.SaveableStateProvider(READER_TAB_CHAT, chatContent)
                    }
                }
            }
        }
    }
}

@Composable
private fun ReaderDivider(
    panesWidth: Dp,
    fraction: Float,
    limits: ClosedFloatingPointRange<Float>,
    rtl: Boolean,
    onChange: (Float) -> Unit
) {
    val colors = BiliScriptTheme.colors
    val widthPx = with(LocalDensity.current) { panesWidth.toPx() }
    val direction = if (rtl) -1f else 1f
    val currentFraction by rememberUpdatedState(fraction)
    val currentChange by rememberUpdatedState(onChange)
    var focused by remember { mutableStateOf(false) }

    Box(
        Modifier.width(BiliScriptTouchMin).fillMaxHeight()
            .pointerHoverIcon(PointerIcon(android.view.PointerIcon.TYPE_HORIZONTAL_DOUBLE_ARROW))
            .pointerInput(widthPx, direction) {
                var live = currentFraction
                detectHorizontalDragGestures(
                    onDragStart = { live = currentFraction },
                    onHorizontalDrag = { change, amount ->
                        change.consume()
                        live = (live + direction * amount / widthPx).coerceIn(limits)
                        currentChange(live)
                    }
                )
            }
            .onKeyEvent { event ->
                if (event.type != KeyEventType.KeyDown) return@onKeyEvent false
                val next = when (event.key) {
                    Key.DirectionLeft -> fraction - direction * 0.05f
                    Key.DirectionRight -> fraction + direction * 0.05f
                    else -> return@onKeyEvent false
                }
                onChange(next.coerceIn(limits))
                true
            }
            .onFocusChanged { focused = it.isFocused }
            .focusable()
            .semantics {
                contentDescription = "调整左右分栏比例"
                stateDescription = "${(fraction * 100).toInt()}%"
                progressBarRangeInfo = ProgressBarRangeInfo(fraction, limits)
                setProgress { next ->
                    val value = next.coerceIn(limits)
                    if (value != fraction) onChange(value)
                    value != fraction
                }
            }
            .testTag("reader_pane_divider"),
        contentAlignment = Alignment.Center
    ) {
        Box(Modifier.width(1.dp).fillMaxHeight().background(if (focused) colors.accent else colors.border))
        Box(Modifier.width(4.dp).height(32.dp).clip(CircleShape)
            .background(if (focused) colors.accent else colors.textFaint.copy(alpha = 0.45f)))
    }
}
