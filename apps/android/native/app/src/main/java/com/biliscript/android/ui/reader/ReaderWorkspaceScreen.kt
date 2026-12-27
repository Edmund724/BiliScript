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
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.runtime.key
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import com.biliscript.android.R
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
import androidx.compose.material3.CircularProgressIndicator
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
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import androidx.lifecycle.withResumed
import com.biliscript.android.ui.share.SummaryDelivery
import androidx.lifecycle.viewmodel.compose.viewModel
import com.biliscript.android.ui.chat.ChatDrafts
import com.biliscript.android.ui.chat.ConversationHistoryButton
import com.biliscript.android.LiveCaptionActivity
import com.biliscript.android.VideoOpening
import com.biliscript.android.model.AuthAccountState
import com.biliscript.android.model.ProviderFamily
import com.biliscript.android.model.ReaderSnapshotModel
import com.biliscript.android.openPlayer
import com.biliscript.android.playbackUri
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.export.SubtitleExporter
import com.biliscript.android.ui.chat.rememberTextAttachmentLoader
import com.biliscript.android.ui.chat.UnifiedChatTopBar
import com.biliscript.android.ui.chat.AutoReadControl
import com.biliscript.android.ui.chat.VideoChatHistory
import com.biliscript.android.ui.chat.ChatPanel
import com.biliscript.android.ui.chat.ChatPanelInput
import com.biliscript.android.ui.chat.ChatCompactionTarget
import com.biliscript.android.ui.chat.DictationTarget
import com.biliscript.android.ui.chat.rememberChatModelPicker
import com.biliscript.android.ui.navigation.LocalBottomOverlayPadding
import com.biliscript.android.ui.navigation.LocalRequestNotificationPermission
import com.biliscript.android.ui.navigation.ReaderRoute
import com.biliscript.android.ui.navigation.findActivity
import com.biliscript.android.ui.settings.SettingsSection
import com.biliscript.android.ui.share.CompanionInlineHandleWidth
import com.biliscript.android.ui.theme.BiliPrimaryButton
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.biliCanvasMist
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.BiliSegmentOption
import com.biliscript.android.ui.theme.BiliSegmentedControl
import com.biliscript.android.ui.theme.BiliSubpageScaffold
import com.biliscript.android.ui.theme.BiliSurfaceCard
import com.biliscript.android.ui.theme.BiliTouchIconButton
import com.biliscript.android.ui.theme.LocalPageGutter
import com.biliscript.android.ui.theme.LocalBiliScriptColors
import com.biliscript.android.ui.theme.safeTopPadding
import com.biliscript.android.ui.theme.tabularNumberStyle

internal const val WIDE_SPLIT_DEFAULT = 0.5f
internal const val WIDE_SPLIT_MIN = 0.30f
internal const val WIDE_SPLIT_MAX = 0.70f

internal val LocalCompactVideoReader = staticCompositionLocalOf { false }

private val videoTabs = listOf(
    BiliSegmentOption(READER_TAB_CHAT, "对话"),
    BiliSegmentOption(READER_TAB_SUBTITLES, "字幕")
)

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
private fun rememberAsrSetup(store: ReaderStore, providerId: String): AsrSetup? {
    if (providerId.isBlank()) return AsrSetup.PLATFORM
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    var setup by remember(store, providerId) { mutableStateOf<AsrSetup?>(AsrSetup.CHECKING) }
    LaunchedEffect(store, providerId, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            val result = store.listProviders(ProviderFamily.ASR)
            val provider = result.getOrNull()?.find { it.id == providerId && it.enabled }
            setup = when {
                result.isFailure -> AsrSetup.UNAVAILABLE
                provider == null -> AsrSetup.PLATFORM
                provider.hasSavedKey -> null
                provider.type == "deepseek-asr" -> AsrSetup.DEEPSEEK
                provider.requiresKey -> AsrSetup.KEY
                else -> null
            }
        }
    }
    return setup
}

@Composable
internal fun ReaderWorkspaceScreen(
    route: ReaderRoute,
    store: ReaderStore,
    onExitVideo: () -> Unit,
    onOpenSettings: (initialGroup: String) -> Unit,
    onOpenAuthLogin: () -> Unit,
    modifier: Modifier = Modifier,
    applySystemInsets: Boolean = true,
    onTransferToMain: (() -> Unit)? = null,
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

    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { activeController.resumeVideo() }
    val uiState by activeController.state.collectAsState()
    var showHistory by rememberSaveable(uiState.session.clipKey) { mutableStateOf(false) }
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

    if (showHistory) {
        BackHandler { showHistory = false }
        val historyListState = rememberLazyListState()
        val isInlineScrolled by remember(historyListState) {
            derivedStateOf {
                historyListState.firstVisibleItemIndex > 0 || historyListState.firstVisibleItemScrollOffset > 0
            }
        }
        BiliSubpageScaffold(
            title = "对话历史",
            isScrolled = isInlineScrolled,
            modifier = modifier.testTag("reader_inline_history_page"),
            onBack = { showHistory = false },
            backContentDescription = "返回阅读",
            applyStatusBarPadding = applySystemInsets
        ) { topOverlayPadding ->
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .let { if (applySystemInsets) it.imePadding() else it }
            ) {
                VideoChatHistory(
                    store = store,
                    state = uiState,
                    controller = activeController,
                    onClose = { showHistory = false },
                    topOverlayPadding = topOverlayPadding,
                    listState = historyListState
                )
            }
        }
        return
    }

    val settings = uiState.settings
    val asrEligible = matchedSnapshot?.asrEligible == true
    val loaded by store.settingsLoaded.collectAsState()
    val asrSetup = when {
        !asrEligible -> null
        !loaded -> AsrSetup.CHECKING
        else -> rememberAsrSetup(store, settings.activeAsrProviderId)
    }
    val pending = uiState.pendingTranscription
    val delivery = pending?.action as? AfterTranscription.Delivery
    if (pending != null && delivery != null && matchedSnapshot != null) {
        val lifecycle = LocalLifecycleOwner.current.lifecycle
        val preference by store.videoOpening.collectAsState()
        val dismiss = { activeController.dismissDelivery(pending) }
        val subtitles = uiState.effectiveSubtitles
        if (preference != delivery.opening) {
            LaunchedEffect(pending) { dismiss() }
        } else if (subtitles.isNotEmpty()) {
            key(pending) {
                SummaryDelivery(
                    clip = matchedSnapshot.clip.copy(subtitleBody = subtitles),
                    opening = delivery.opening,
                    isCurrent = {
                        activeController.state.value.pendingTranscription === pending &&
                            store.videoOpening.value == delivery.opening
                    },
                    onCancel = dismiss,
                    onDelivered = {
                        dismiss()
                        if (shareFocusChatMode) onExitVideo()
                    }
                )
            }
        } else {
            LaunchedEffect(pending, asrSetup, lifecycle) {
                lifecycle.withResumed { activeController.prepareDelivery(pending, asrSetup) }
            }
        }
    }
    val openAsrSettings = { section: SettingsSection -> onOpenSettings(section.wireKey) }
    val openConversationHistory: () -> Unit = {
        activeController.refreshConversations()
        if (onOpenConversationHistoryExternal != null) {
            onOpenConversationHistoryExternal()
        } else {
            showHistory = true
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
        onExitVideo = onExitVideo,
        onOpenMultiPagePicker = { showMultiPagePicker = true },
        onJumpToBilibili = jumpToBilibili,
        onTransferToMain = onTransferToMain,
        applySystemInsets = applySystemInsets,
        subtitlesContent = {
            val currentSnapshot = matchedSnapshot ?: return@ReaderWorkspaceContent
            val clip = currentSnapshot.clip
            SubtitlePanel(
                speechHost = store.host,
                exporter = remember(store, settings.includeDateInFilename, settings.includeTimestampInBody) {
                    SubtitleExporter(store.host, settings.includeDateInFilename, settings.includeTimestampInBody)
                },
                clip = clip,
                videoOpening = store.videoOpening.collectAsState().value ?: VideoOpening(),
                cues = uiState.effectiveSubtitles,
                secondaryCues = uiState.effectiveSecondary,
                subtitleLoading = uiState.subtitleLoading || uiState.loadingVideo,
                activeSubtitleTask = uiState.activeSubtitleTask,
                subtitleProgress = uiState.subtitleProgress,
                searchQuery = uiState.subtitleSearchQuery,
                onSearchQueryChange = activeController::updateSubtitleSearchQuery,
                onSelectTrack = activeController::selectSubtitleTrack,
                onCancelTask = activeController::cancelTask,
                onJumpToBilibili = jumpToBilibili,
                onOpenAuthLogin = onOpenAuthLogin,
                onRequestFullSheet = onRequestFullSheet,
                secondaryLang = uiState.secondaryLang,
                showTranslatedSubtitles = uiState.showTranslatedSubtitles,
                languageView = uiState.languageView,
                defaultExportFormat = settings.defaultSubtitleExportFormat,
                exportFormats = settings.options.subtitleExportFormats,
                asrEligible = asrEligible,
                asrSetup = asrSetup,
                onOpenAsrSettings = openAsrSettings,
                onRetrySubtitles = activeController::retryLoad,
                loggedIn = store.accountState.collectAsState().value is AuthAccountState.Authenticated,
                subtitleFraction = uiState.subtitleFraction,
                asrPreview = uiState.asrPreview,
                subtitleError = uiState.subtitleError,
                activeTranslationTask = uiState.activeTranslationTask,
                translationError = uiState.translationError,
                highlights = uiState.highlights,
                onToggleTranslation = activeController::toggleSubtitleTranslation,
                onSelectTargetLanguage = activeController::selectTargetLanguage,
                onStartSubtitleTask = activeController::startSubtitleTask,
                onSaveHighlights = activeController::saveHighlights,
                onQuoteToChat = activeController::quoteSubtitleToChat
            )
        },
        chatContent = {
            val conversationId = uiState.session.conversationId
            val clipKey = uiState.session.clipKey
            ChatPanel(
                compactionTarget = ChatCompactionTarget(store.host, clipKey, conversationId),
                dictationTarget = DictationTarget(store.host, conversationId) {
                    activeController.state.value.takeIf {
                        it.session.clipKey == clipKey && it.session.conversationId == conversationId
                    }?.currentChatDraft
                },
                modifier = Modifier.padding(bottom = LocalBottomOverlayPadding.current),
                input = ChatPanelInput(
                    attachmentLoader = rememberTextAttachmentLoader(store, settings.options.textAttachments),
                    sendOnEnter = settings.chatSendOnEnter,
                    followUps = activeController.followUpActions(),
                    overview = { emptyModifier ->
                        OverviewPanel(
                            emptyModifier = if (uiState.danmakuDigest == null) emptyModifier else Modifier,
                            speechHost = store.host,
                            overview = uiState.effectiveOverview,
                            sourceChapters = matchedSnapshot?.clip?.chapters.orEmpty(),
                            waitingForChat = uiState.waitingForChat,
                            activeOverviewTask = uiState.activeOverviewTask,
                            overviewStream = activeController.overviewStream,
                            errorMessage = uiState.overviewError,
                            onGenerateOverview = {
                                activeController.requestOverviewGeneration(forceRefresh = false, costConfirmed = false)
                            },
                            onCancelTask = activeController::cancelTask,
                            onJumpToBilibili = jumpToBilibili,
                            videoDurationSec = matchedSnapshot?.clip?.durationSec ?: 0.0,
                            activeSubtitleTask = uiState.activeSubtitleTask,
                            chainingAsrForOverview = uiState.chainingAsrForOverview,
                            subtitleProgress = uiState.subtitleProgress,
                            subtitleFraction = uiState.subtitleFraction,
                            costGuardMessage = uiState.overviewCostGuardMessage,
                            aiProviderConfigured = uiState.aiProviderConfigured,
                            hasSubtitles = uiState.effectiveSubtitles.isNotEmpty(),
                            asrEligible = asrEligible,
                            asrSetup = asrSetup,
                            onOpenAsrSettings = openAsrSettings,
                            summaryIncludeComments = settings.summaryIncludeComments,
                            summaryIncludeDanmaku = settings.summaryIncludeDanmaku,
                            onForceRefresh = activeController::retryOverviewGeneration,
                            onDeepGenerate = activeController::requestDeepOverviewOnce,
                            onConfirmCostGuard = activeController::confirmOverviewCostGuard,
                            onDismissCostGuard = activeController::dismissOverviewCostGuard,
                            onCancelAsrChain = activeController::cancelAsrChainForOverview,
                            onOpenAiSettings = { onOpenSettings("ai") }
                        )
                        uiState.danmakuDigest?.let { digest ->
                            DanmakuOriginals(digest, onJumpToBilibili = jumpToBilibili)
                        }
                    },
                    autoGenerateQuestions = settings.autoGenerateQuestions,
                    initialQuickPrompts = if (uiState.aiProviderConfigured) settings.options.initialQuickPrompts else emptyList(),
                    overviewQuestions = if (uiState.activeOverviewTask == null) uiState.effectiveOverview?.questions.orEmpty() else emptyList(),
                    openAtOverview = uiState.openAtOverview || uiState.overviewCostGuardMessage != null,
                    conversationReady = uiState.conversationReady,
                    messages = uiState.chatMessages,
                    videoTitle = matchedSnapshot?.clip?.title.orEmpty(),
                    diagramSeekLimit = matchedSnapshot?.clip
                        ?.takeIf { it.rawClipJson.optBoolean("timestampsReliable", false) }
                        ?.durationSec?.takeIf { it > 0 },
                    activeChatTask = uiState.activeChatTask,
                    transcription = uiState.activeSubtitleTask?.takeIf { uiState.waitingForChat }?.copy(progress = uiState.subtitleProgress),
                    transcriptionFraction = uiState.subtitleFraction,
                    chatStream = activeController.chatStream,
                    completedReplies = activeController.completedReplies,
                    draft = uiState.currentChatDraft,
                    onDraftChange = activeController::updateChatDraft,
                    modelPicker = rememberChatModelPicker(store, uiState.aiModelChoices, settings),
                    onModelSelect = activeController::selectChatModel,
                    onThinkingLevelChange = activeController::selectThinkingLevel,
                    errorMessage = uiState.chatError,
                    costGuardMessage = uiState.chatCostGuardMessage,
                    onSendMessage = { activeController.sendChatMessage() },
                    onSendQuickPrompt = { prompt -> activeController.sendChatMessage(quickPromptOverride = prompt) },
                    onEditAndResend = activeController::editAndResendChatMessage,
                    onRegenerate = activeController::regenerateAssistantMessage,
                    onConfirmCostGuard = activeController::confirmChatCostGuard,
                    onDismissCostGuard = activeController::dismissChatCostGuard,
                    onCancelTask = activeController::cancelTask,
                    onNewConversation = if (shareFocusChatMode) {
                        { activeController.startNewConversation(switchToChatTab = false) }
                    } else onExitVideo,
                    onJumpToTime = jumpToBilibili,
                    onRequestFullSheet = onRequestFullSheet,
                    isVideoContext = true,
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
    onExitVideo: () -> Unit,
    onOpenMultiPagePicker: () -> Unit,
    onJumpToBilibili: (Double?) -> Unit,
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
    onOpenConversationHistory: () -> Unit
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
    val autoRead = remember { AutoReadControl() }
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
            val compactReader = !isWide && !shareFocusChatMode
            val whiteCanvas = compactReader && !colors.isDark && !colors.isEditorial
            val readerColors = remember(colors, whiteCanvas) {
                if (whiteCanvas) colors.copy(canvas = colors.card, surface2 = colors.canvas) else colors
            }
            val isUltraShort = !isWide && availableHeight < ULTRA_SHORT_MAX_HEIGHT_DP.dp
            val compactHeader = shareFocusChatMode && !isWide && run {
                val side = (availableWidth - CompanionInlineHandleWidth) / 2 - BiliScriptSpacing.related
                val pageWidth = if (hasMultiPages) {
                    val size = rememberTextMeasurer().measure(multiPageLabel, tabularNumberStyle(MaterialTheme.typography.labelMedium)).size
                    with(density) { size.width.toDp() } + BiliScriptSpacing.related * 2 + BiliScriptSpacing.detail + 16.dp
                } else 0.dp
                side < BiliScriptTouchMin * 2 + pageWidth || (sheetIsFullscreen && side < BiliScriptTouchMin * 3)
            }
            BackHandler(enabled = !isWide && stackedSelectedTab == READER_TAB_SUBTITLES) {
                onSelectTab(READER_TAB_CHAT)
            }

            Column(
                modifier = Modifier.fillMaxSize()
                    .then(if (whiteCanvas) Modifier.background(readerColors.canvas) else Modifier.biliCanvasMist())
                    .absolutePadding(left = leftInset, right = rightInset)
            ) {
                if (shareFocusChatMode) {
                    ShareFocusChatHeaderBar(
                        onClose = onExitVideo,
                        autoRead = autoRead,
                        hasMultiPages = hasMultiPages && !compactHeader,
                        multiPageLabel = multiPageLabel,
                        canOpenDetails = activeClip != null,
                        sheetIsFullscreen = sheetIsFullscreen,
                        showHistory = sheetIsFullscreen && !compactHeader,
                        onOpenMultiPagePicker = onOpenMultiPagePicker,
                        onOpenConversationHistory = onOpenConversationHistory,
                        onToggleSheetFullscreen = onToggleSheetFullscreen,
                        onTransferToMain = onTransferToMain,
                        applyStatusBarPadding = applySystemInsets
                    )
                } else if (compactReader) {
                    VideoReaderTopBar(
                        selected = stackedSelectedTab,
                        enabled = activeClip != null,
                        onOpenHistory = onOpenConversationHistory,
                        onSelectTab = onSelectTab,
                        onOpenVideo = { onJumpToBilibili(null) },
                        modifier = if (applySystemInsets) Modifier.safeTopPadding() else Modifier
                    )
                } else {
                    UnifiedChatTopBar(
                        onOpenHistory = onOpenConversationHistory,
                        onNewConversation = onExitVideo,
                        autoRead = autoRead,
                        modifier = Modifier
                            .then(if (applySystemInsets) Modifier.safeTopPadding() else Modifier)
                            .testTag("reader_top_bar")
                    ) {
                        OpenVideoLink(enabled = activeClip != null) { onJumpToBilibili(null) }
                    }
                }
                if (!isWide && shareFocusChatMode) {
                    Row(
                        modifier = Modifier.fillMaxWidth()
                            .padding(horizontal = BiliScriptTheme.pageGutter, vertical = BiliScriptSpacing.related)
                            .testTag("reader_stacked_tab_bar"),
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        if (compactHeader && sheetIsFullscreen) {
                            ShareHistoryButton(activeClip != null, onOpenConversationHistory)
                        }
                        BiliSegmentedControl(
                            role = Role.Tab,
                            options = videoTabs,
                            selected = stackedSelectedTab,
                            onSelect = onSelectTab,
                            modifier = Modifier.weight(1f),
                            backdropColor = colors.canvas
                        )
                        if (compactHeader && hasMultiPages) {
                            MultiPageChip(label = multiPageLabel, onClick = onOpenMultiPagePicker)
                        }
                    }
                }

                if (!playerError.isNullOrBlank()) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(colors.warnSoft)
                            .padding(horizontal = BiliScriptTheme.pageGutter, vertical = BiliScriptSpacing.detail)
                            .testTag("reader_player_error")
                    ) {
                        Text(
                            text = playerError,
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.warn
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
                                        color = colors.warn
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
                            CompositionLocalProvider(
                                LocalBiliScriptColors provides readerColors,
                                LocalCompactVideoReader provides compactReader
                            ) {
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
            autoRead.Feedback()
        }
    }
}

@Composable
private fun ShareHistoryButton(enabled: Boolean, onClick: () -> Unit) {
    BiliTouchIconButton(
        onClick = onClick,
        contentDescription = "历史对话",
        enabled = enabled,
        modifier = Modifier.testTag("reader_chat_history_button")
    ) {
        Icon(painterResource(R.drawable.ms_history), contentDescription = null, modifier = Modifier.size(20.dp))
    }
}

@Composable
private fun ShareFocusChatHeaderBar(
    onClose: () -> Unit,
    autoRead: AutoReadControl,
    hasMultiPages: Boolean,
    multiPageLabel: String,
    canOpenDetails: Boolean,
    sheetIsFullscreen: Boolean,
    showHistory: Boolean,
    onOpenMultiPagePicker: () -> Unit,
    onOpenConversationHistory: () -> Unit,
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
                Icon(painterResource(R.drawable.ms_close), contentDescription = null)
            }
            val context = LocalContext.current
            BiliTouchIconButton(
                onClick = { context.startActivity(LiveCaptionActivity.intent(context)) },
                contentDescription = "实时字幕",
                modifier = Modifier.testTag("share_live_caption_button")
            ) {
                Icon(painterResource(R.drawable.ms_closed_caption), contentDescription = null)
            }
            if (showHistory) ShareHistoryButton(canOpenDetails, onOpenConversationHistory)
        }
        Spacer(Modifier.width(CompanionInlineHandleWidth))
        Row(
            modifier = Modifier.weight(1f),
            horizontalArrangement = Arrangement.End,
            verticalAlignment = Alignment.CenterVertically
        ) {
            if (hasMultiPages) {
                MultiPageChip(label = multiPageLabel, onClick = onOpenMultiPagePicker)
            }
            autoRead.Button()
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
        val haptic = LocalHapticFeedback.current
        BiliTouchIconButton(
            onClick = {
                haptic.performHapticFeedback(HapticFeedbackType.SegmentTick)
                onToggleSheetFullscreen()
            },
            contentDescription = if (sheetIsFullscreen) "恢复半屏" else "展开全屏",
            modifier = Modifier.testTag("reader_toggle_fullscreen_button")
        ) {
            Icon(
                painter = painterResource(if (sheetIsFullscreen) R.drawable.ms_close_fullscreen else R.drawable.ms_open_in_full),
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
                painter = painterResource(R.drawable.ms_open_in_full),
                contentDescription = null,
                modifier = Modifier.size(iconSize)
            )
        }
    }
}

@Composable
private fun VideoReaderTopBar(
    selected: String,
    enabled: Boolean,
    onOpenHistory: () -> Unit,
    onSelectTab: (String) -> Unit,
    onOpenVideo: () -> Unit,
    modifier: Modifier
) {
    BoxWithConstraints(
        modifier.fillMaxWidth()
            .padding(horizontal = BiliScriptSpacing.related)
            .testTag("reader_top_bar")
    ) {
        val textWidth = rememberTextMeasurer().measure("去 B 站", MaterialTheme.typography.labelLarge).size.width
        val linkWidth = with(LocalDensity.current) { textWidth.toDp() } + 18.dp + BiliScriptSpacing.related
        val minTabsWidth = BiliScriptTouchMin * 2 + BiliScriptSpacing.item
        val showLabel = maxWidth >= linkWidth * 2 + minTabsWidth
        val side = if (showLabel) linkWidth else BiliScriptTouchMin
        val tabsWidth = (maxWidth - side * 2).coerceIn(0.dp, 168.dp)
        Row(
            Modifier.fillMaxWidth().padding(vertical = BiliScriptSpacing.detail),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Box(Modifier.weight(1f)) { ConversationHistoryButton(onOpenHistory) }
            ReaderSegments(
                options = videoTabs,
                selected = selected,
                onSelect = onSelectTab,
                enabled = enabled,
                role = Role.Tab,
                modifier = Modifier.width(tabsWidth).testTag("reader_video_tabs")
            )
            Box(Modifier.weight(1f), contentAlignment = Alignment.CenterEnd) {
                OpenVideoLink(enabled, showLabel, onOpenVideo)
            }
        }
    }
}

@Composable
internal fun <T> ReaderSegments(
    options: List<BiliSegmentOption<T>>,
    selected: T,
    onSelect: (T) -> Unit,
    enabled: Boolean,
    role: Role,
    modifier: Modifier
) {
    val colors = BiliScriptTheme.colors
    val light = !colors.isEditorial && !colors.isDark
    val track = colors.surface2
    BiliSegmentedControl(
        options = options,
        selected = selected,
        onSelect = onSelect,
        enabled = enabled,
        role = role,
        modifier = modifier.background(track, CircleShape),
        backdropColor = track,
        indicatorColor = if (light) colors.card else colors.accentSoft
    )
}

@Composable
private fun OpenVideoLink(enabled: Boolean, showLabel: Boolean = true, onClick: () -> Unit) {
    val colors = BiliScriptTheme.colors
    val tint = if (enabled) colors.textSecondary else colors.textFaint
    Row(
        modifier = Modifier
            .clip(CircleShape)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .semantics { contentDescription = "去 B 站看原视频" }
            .testTag("reader_open_bilibili_button")
            .heightIn(min = BiliScriptTouchMin)
            .then(if (showLabel) Modifier else Modifier.width(BiliScriptTouchMin)),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.Center
    ) {
        if (showLabel) Text("去 B 站", style = MaterialTheme.typography.labelLarge, color = tint, maxLines = 1)
        Icon(painterResource(R.drawable.ms_north_east), null, Modifier.size(if (showLabel) 18.dp else 24.dp), tint)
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
                painter = painterResource(R.drawable.ms_keyboard_arrow_down),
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
    val haptic = LocalHapticFeedback.current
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
                        val next = (live + direction * amount / widthPx).coerceIn(limits)
                        if (next == live) return@detectHorizontalDragGestures
                        if (next == limits.start || next == limits.endInclusive) {
                            haptic.performHapticFeedback(HapticFeedbackType.SegmentTick)
                        }
                        live = next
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
