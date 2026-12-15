package com.biliscript.android.ui.reader

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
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
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.Article
import androidx.compose.material.icons.outlined.CloseFullscreen
import androidx.compose.material.icons.outlined.EditNote
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.OpenInFull
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.outlined.SmartDisplay
import androidx.compose.material.icons.rounded.CloseFullscreen
import androidx.compose.material.icons.rounded.EditNote
import androidx.compose.material.icons.rounded.History
import androidx.compose.material.icons.rounded.KeyboardArrowDown
import androidx.compose.material.icons.rounded.OpenInFull
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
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
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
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
import com.biliscript.android.model.ReaderSnapshotModel
import com.biliscript.android.openPlayer
import com.biliscript.android.playbackUri
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.chat.ChatFloatingMenu
import com.biliscript.android.ui.chat.ChatHistorySubpage
import com.biliscript.android.ui.chat.ChatPanel
import com.biliscript.android.ui.chat.ChatPanelInput
import com.biliscript.android.ui.navigation.LocalRequestNotificationPermission
import com.biliscript.android.ui.navigation.ReaderRoute
import com.biliscript.android.ui.navigation.findActivity
import com.biliscript.android.ui.richmedia.RichMediaSandboxEngine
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
import com.biliscript.android.ui.theme.tabularNumberStyle

internal const val WIDE_SPLIT_DEFAULT = 0.5f
internal const val WIDE_SPLIT_MIN = 0.30f
internal const val WIDE_SPLIT_MAX = 0.70f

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
    if (snapshot.clip.url == normalized || snapshot.clip.bvid.equals(normalized, ignoreCase = true)) {
        return true
    }
    if (snapshot.clip.aid > 0L && normalized.equals("av${snapshot.clip.aid}", ignoreCase = true)) {
        return true
    }
    if (snapshot.clip.bvid.isNotBlank() && normalized.contains(snapshot.clip.bvid, ignoreCase = true)) {
        val pageMatch = Regex("""[?&]p=(\d+)""").find(normalized)?.groupValues?.get(1)?.toIntOrNull()
        if (pageMatch == null || pageMatch == snapshot.clip.pageIndex) return true
    }
    return false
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
    includeChatTab: Boolean = true,
    onQuoteToExternalChat: ((clipKey: String, draft: SubtitleQuoteDraft) -> Unit)? = null,
    shareFocusChatMode: Boolean = false,
    sheetIsFullscreen: Boolean = false,
    onToggleSheetFullscreen: (() -> Unit)? = null,
    imeVisibleOverride: Boolean? = null,
    shareDetailsOpen: Boolean? = null,
    onShareDetailsOpenChange: ((Boolean) -> Unit)? = null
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
    var savedSubtitleSearchQuery by rememberSaveable { mutableStateOf("") }
    var savedAutoOverviewAttemptedKeys by rememberSaveable { mutableStateOf("") }
    var savedChatDraftText by rememberSaveable(savedSession.clipKey) { mutableStateOf("") }

    val activeController = controller ?: remember(store) {
        ReaderWorkspaceController(
            store = store,
            parentScope = scope,
            initialRoute = route,
            initialSession = savedSession,
            navigationMutex = navigationMutex,
            onRequestNotificationPermission = { requestNotificationPermission() },
            initialSavedChatDraftText = savedChatDraftText,
            initialSubtitleSearchQuery = savedSubtitleSearchQuery,
            initialAutoOverviewAttemptedKeys = savedAutoOverviewAttemptedKeys
                .split('\n')
                .filter { it.isNotBlank() }
                .toSet()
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

    val uiState by activeController.state.collectAsState()
    var inlineSubpage by remember { mutableStateOf(InlineSubpage.NONE) }
    var showMultiPagePicker by remember { mutableStateOf(false) }
    var localShareDetailsOpen by rememberSaveable { mutableStateOf(false) }
    val isShareDetailsOpen = shareFocusChatMode && (shareDetailsOpen ?: localShareDetailsOpen)
    fun setShareDetailsOpen(open: Boolean) {
        if (onShareDetailsOpenChange != null) {
            onShareDetailsOpenChange(open)
        } else {
            localShareDetailsOpen = open
        }
    }

    if (ownsController) {
        LaunchedEffect(uiState.session) {
            savedSession = uiState.session
        }
        LaunchedEffect(uiState.subtitleSearchQuery) {
            savedSubtitleSearchQuery = uiState.subtitleSearchQuery
        }
        LaunchedEffect(uiState.currentChatDraft.text) {
            savedChatDraftText = uiState.currentChatDraft.text
        }
        LaunchedEffect(uiState.autoOverviewAttemptedKeys) {
            savedAutoOverviewAttemptedKeys = uiState.autoOverviewAttemptedKeys.joinToString("\n")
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

    fun jumpToBilibili(seconds: Double?) {
        activeController.setPlayerError(null)
        val clip = uiState.matchedSnapshot?.clip ?: return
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
                    .let { if (applySystemInsets) it.navigationBarsPadding().imePadding() else it }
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
                            onJumpToBilibili = { sec -> jumpToBilibili(sec) },
                            onRequestFullSheet = onRequestFullSheet,
                            clip = matchedSnapshot?.clip,
                            overview = uiState.effectiveOverview,
                            cues = uiState.effectiveSubtitles,
                            secondaryCues = uiState.effectiveSecondary,
                            settings = uiState.settings,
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
        onJumpToBilibili = ::jumpToBilibili,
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
        chatFocusNonce = uiState.chatFocusNonce,
        subtitlesContent = {
            val currentSnapshot = matchedSnapshot ?: return@ReaderWorkspaceContent
            val clip = currentSnapshot.clip
            SubtitlePanel(
                clip = clip,
                cues = uiState.effectiveSubtitles,
                secondaryCues = uiState.effectiveSecondary,
                subtitleLoading = uiState.subtitleLoading,
                activeAsrTask = uiState.activeAsrTask,
                asrProgress = uiState.asrProgress,
                searchQuery = uiState.subtitleSearchQuery,
                onSearchQueryChange = activeController::updateSubtitleSearchQuery,
                onSelectTrack = activeController::selectSubtitleTrack,
                onCancelTask = activeController::cancelTask,
                onJumpToBilibili = { sec -> jumpToBilibili(sec) },
                onOpenAuthLogin = onOpenAuthLogin,
                onRequestFullSheet = onRequestFullSheet,
                secondaryLang = uiState.secondaryLang,
                bilingualEnabled = uiState.effectiveBilingualEnabled,
                bilingualDisplayOrder = settings.bilingualDisplayOrder,
                targetLanguage = settings.readerBilingualTargetLang,
                segmentationStrategy = settings.subtitleSegmentationStrategy,
                fontSizeScale = settings.readerFontSizeScale,
                defaultExportFormat = settings.defaultSubtitleExportFormat,
                includeDateInFilename = settings.noteIncludeDateInFilename,
                asrEligible = currentSnapshot.asrEligible,
                asrAutoFallback = settings.asrAutoFallback,
                asrFraction = uiState.asrFraction,
                asrPreview = uiState.asrPreview,
                asrError = uiState.asrError,
                activeTranslationTask = uiState.activeTranslationTask,
                translationError = uiState.translationError,
                highlights = uiState.highlights,
                onToggleBilingual = activeController::toggleBilingual,
                onSelectTargetLanguage = activeController::selectTargetLanguage,
                onSelectSegmentationStrategy = activeController::selectSegmentationStrategy,
                onStartAsr = activeController::startAsr,
                onRetryAsr = activeController::startAsr,
                onSaveHighlights = activeController::saveHighlights,
                onQuoteToChat = { quoteDraft ->
                    if (onQuoteToExternalChat != null) {
                        onQuoteToExternalChat(currentSnapshot.clipKey, quoteDraft)
                    } else {
                        activeController.quoteSubtitleToChat(quoteDraft)
                        if (shareFocusChatMode) {
                            setShareDetailsOpen(false)
                        }
                    }
                }
            )
        },
        overviewContent = {
            OverviewPanel(
                overview = uiState.effectiveOverview,
                activeOverviewTask = uiState.activeOverviewTask,
                streamingOverviewText = uiState.overviewStreamingText,
                streamingProgress = uiState.overviewStreamingProgress,
                errorMessage = uiState.overviewError,
                onGenerateOverview = {
                    activeController.requestOverviewGeneration(forceRefresh = false, costConfirmed = false)
                },
                onCancelTask = activeController::cancelTask,
                onJumpToBilibili = { sec -> jumpToBilibili(sec) },
                activeAsrTask = uiState.activeAsrTask,
                chainingAsrForOverview = uiState.chainingAsrForOverview,
                asrProgress = uiState.asrProgress,
                costGuardMessage = uiState.overviewCostGuardMessage,
                aiProviderConfigured = uiState.aiProviderConfigured,
                hasSubtitles = uiState.effectiveSubtitles.isNotEmpty(),
                asrEligible = matchedSnapshot?.asrEligible == true,
                overviewAiSummary = settings.overviewAiSummary,
                overviewAiChapters = settings.overviewAiChapters,
                overviewAiQuotes = settings.overviewAiQuotes,
                summaryIncludeComments = settings.summaryIncludeComments,
                summaryIncludeDanmaku = settings.summaryIncludeDanmaku,
                highlights = uiState.highlights,
                onForceRefresh = {
                    activeController.requestOverviewGeneration(forceRefresh = true, costConfirmed = false)
                },
                onConfirmCostGuard = activeController::confirmOverviewCostGuard,
                onDismissCostGuard = activeController::dismissOverviewCostGuard,
                onCancelAsrChain = activeController::cancelAsrChainForOverview,
                onSaveQuoteToNotes = activeController::saveOverviewQuoteToNotes,
                onOpenAiSettings = { onOpenSettings("ai") }
            )
        },
        chatContent = {
            ChatPanel(
                input = ChatPanelInput(
                    messages = uiState.chatMessages,
                    activeConversationTitle = uiState.activeConversationTitle,
                    videoTitle = matchedSnapshot?.clip?.title.orEmpty(),
                    activeChatTask = uiState.activeChatTask,
                    streamingText = uiState.chatStreamingText,
                    streamingThinking = uiState.chatStreamingThinking,
                    streamingProgress = uiState.chatStreamingProgress,
                    streamingToolSteps = uiState.chatStreamingToolSteps,
                    draft = uiState.currentChatDraft,
                    onDraftChange = activeController::updateChatDraft,
                    slashSkills = settings.slashSkills,
                    modelChoices = uiState.aiModelChoices,
                    defaultProviderId = settings.defaultModel,
                    defaultModel = settings.defaultAiModel,
                    defaultThinkingLevel = settings.aiThinkingLevel,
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
                    onJumpToTime = { sec -> jumpToBilibili(sec) },
                    onRequestFullSheet = {
                        if (!shareFocusChatMode) {
                            onRequestFullSheet()
                        }
                    },
                    isVideoContext = true,
                    showHeader = !shareFocusChatMode,
                    autoFocusInput = shareFocusChatMode,
                    imeVisibleOverride = imeVisibleOverride
                )
            )
        },
        notesContent = {
            NotesPanel(
                noteDraft = uiState.noteDraft,
                onNoteDraftChange = activeController::updateNoteDraft,
                saving = uiState.noteSaving,
                savedNotice = uiState.noteSavedNotice,
                highlights = uiState.highlights,
                onSaveNow = activeController::saveNoteNow,
                onDeleteHighlight = activeController::deleteHighlight,
                onJumpToBilibili = { sec -> jumpToBilibili(sec) },
                onRequestFullSheet = onRequestFullSheet,
                clip = matchedSnapshot?.clip,
                overview = uiState.effectiveOverview,
                cues = uiState.effectiveSubtitles,
                secondaryCues = uiState.effectiveSecondary,
                settings = settings,
                onFlushDraft = activeController::flushNoteDraft
            )
        },
        modifier = modifier,
        includeChatTab = includeChatTab,
        shareFocusChatMode = shareFocusChatMode,
        sheetIsFullscreen = sheetIsFullscreen,
        onToggleSheetFullscreen = onToggleSheetFullscreen,
        onOpenConversationHistory = openConversationHistory,
        onRequestFullSheet = onRequestFullSheet,
        shareDetailsOpen = if (shareFocusChatMode) isShareDetailsOpen else null,
        onShareDetailsOpenChange = if (shareFocusChatMode) ::setShareDetailsOpen else null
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
    chatFocusNonce: Int = 0,
    subtitlesContent: @Composable () -> Unit,
    overviewContent: @Composable () -> Unit,
    chatContent: @Composable () -> Unit,
    notesContent: @Composable () -> Unit,
    modifier: Modifier = Modifier,
    includeChatTab: Boolean = true,
    shareFocusChatMode: Boolean = false,
    sheetIsFullscreen: Boolean = false,
    onToggleSheetFullscreen: (() -> Unit)? = null,
    onOpenConversationHistory: (() -> Unit)? = null,
    onRequestFullSheet: () -> Unit = {},
    shareDetailsOpen: Boolean? = null,
    onShareDetailsOpenChange: ((Boolean) -> Unit)? = null
) {
    val colors = BiliScriptTheme.colors
    val activeClip = snapshot?.clip
    val hasMultiPages = (snapshot?.pages?.size ?: 0) > 1
    val multiPageLabel = if (hasMultiPages) {
        "P${activeClip?.pageIndex ?: 1}/${snapshot?.pages?.size ?: 1}"
    } else {
        ""
    }

    var localShareDetailsOpen by rememberSaveable { mutableStateOf(false) }
    val isShareDetailsOpen = shareFocusChatMode && (shareDetailsOpen ?: localShareDetailsOpen)
    val isShareChatFocused = shareFocusChatMode && !isShareDetailsOpen
    val effectiveIncludeChatTab = if (shareFocusChatMode) false else includeChatTab

    fun updateShareDetailsOpen(open: Boolean) {
        if (onShareDetailsOpenChange != null) {
            onShareDetailsOpenChange(open)
        } else {
            localShareDetailsOpen = open
        }
    }

    if (isShareDetailsOpen) {
        BackHandler {
            updateShareDetailsOpen(false)
            onSelectTab(READER_TAB_CHAT)
        }
    }

    val effectiveActiveTab = if (!effectiveIncludeChatTab && activeTab == READER_TAB_CHAT) {
        READER_TAB_SUBTITLES
    } else {
        activeTab
    }
    val stackedSelectedTab = when (effectiveActiveTab) {
        READER_TAB_OVERVIEW -> READER_TAB_OVERVIEW
        READER_TAB_CHAT -> if (effectiveIncludeChatTab) READER_TAB_CHAT else READER_TAB_SUBTITLES
        else -> READER_TAB_SUBTITLES
    }

    var wideLeftTab by rememberSaveable {
        mutableStateOf(
            if (effectiveIncludeChatTab && effectiveActiveTab == READER_TAB_OVERVIEW) {
                READER_TAB_OVERVIEW
            } else {
                READER_TAB_SUBTITLES
            }
        )
    }
    var wideRightTab by rememberSaveable {
        mutableStateOf(
            when {
                effectiveActiveTab == READER_TAB_NOTES -> READER_TAB_NOTES
                !effectiveIncludeChatTab -> READER_TAB_OVERVIEW
                else -> READER_TAB_CHAT
            }
        )
    }
    var splitFraction by rememberSaveable {
        mutableFloatStateOf(initialSplitFraction.coerceIn(WIDE_SPLIT_MIN, WIDE_SPLIT_MAX))
    }

    LaunchedEffect(effectiveActiveTab, effectiveIncludeChatTab) {
        if (effectiveIncludeChatTab) {
            when (effectiveActiveTab) {
                READER_TAB_SUBTITLES, READER_TAB_OVERVIEW -> wideLeftTab = effectiveActiveTab
                READER_TAB_CHAT, READER_TAB_NOTES -> wideRightTab = effectiveActiveTab
            }
        } else {
            wideLeftTab = READER_TAB_SUBTITLES
            when (effectiveActiveTab) {
                READER_TAB_OVERVIEW, READER_TAB_NOTES -> wideRightTab = effectiveActiveTab
                else -> if (wideRightTab == READER_TAB_CHAT) {
                    wideRightTab = READER_TAB_OVERVIEW
                }
            }
        }
    }

    LaunchedEffect(chatFocusNonce, effectiveIncludeChatTab) {
        if (chatFocusNonce > 0 && effectiveIncludeChatTab) {
            wideRightTab = READER_TAB_CHAT
        }
    }

    val headerBackAction: () -> Unit = if (isShareDetailsOpen) {
        {
            updateShareDetailsOpen(false)
            onSelectTab(READER_TAB_CHAT)
        }
    } else {
        onBack
    }
    val headerBackDescription = if (isShareDetailsOpen) "返回对话" else "返回"

    Surface(
        modifier = modifier
            .fillMaxSize()
            .testTag("reader_screen"),
        color = colors.canvas
    ) {
        BoxWithConstraints(modifier = Modifier.fillMaxSize()) {
            val availableWidth = maxWidth
            val availableHeight = maxHeight
            val isWide = availableWidth >= WIDE_SCREEN_MIN_WIDTH_DP.dp
            val isUltraShort = !isWide && availableHeight < ULTRA_SHORT_MAX_HEIGHT_DP.dp

            Column(modifier = Modifier.fillMaxSize()) {
                when {
                    isShareChatFocused -> {
                        ShareFocusChatHeaderBar(
                            title = activeClip?.title?.ifBlank { "加载中..." }
                                ?: if (loadingVideo) {
                                    "加载中..."
                                } else if (!loadError.isNullOrBlank()) {
                                    "加载失败"
                                } else {
                                    "AI 伴读"
                                },
                            loading = loadingVideo,
                            hasMultiPages = hasMultiPages,
                            multiPageLabel = multiPageLabel,
                            canOpenDetails = activeClip != null,
                            sheetIsFullscreen = sheetIsFullscreen,
                            onOpenMultiPagePicker = onOpenMultiPagePicker,
                            onOpenConversationHistory = onOpenConversationHistory,
                            onOpenDetails = {
                                if (activeTab == READER_TAB_CHAT) {
                                    onSelectTab(READER_TAB_SUBTITLES)
                                }
                                updateShareDetailsOpen(true)
                                onRequestFullSheet()
                            },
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
                            includeChatTab = effectiveIncludeChatTab,
                            onSelectTab = onSelectTab,
                            hasMultiPages = hasMultiPages,
                            multiPageLabel = multiPageLabel,
                            canOpenBilibili = activeClip != null,
                            backContentDescription = headerBackDescription,
                            onBack = headerBackAction,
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
                            showNotesAction = !isWide,
                            backContentDescription = headerBackDescription,
                            onBack = headerBackAction,
                            onOpenMultiPagePicker = onOpenMultiPagePicker,
                            onOpenBilibili = { onJumpToBilibili(null) },
                            onOpenNotes = onOpenNotes,
                            onOpenSettings = onOpenSettings,
                            sheetIsFullscreen = sheetIsFullscreen,
                            onToggleSheetFullscreen = onToggleSheetFullscreen,
                            onTransferToMain = onTransferToMain,
                            applyStatusBarPadding = applySystemInsets
                        )
                        if (!isWide) {
                            val stackedTabOptions = if (effectiveIncludeChatTab) {
                                listOf(
                                    BiliSegmentOption(READER_TAB_SUBTITLES, "字幕"),
                                    BiliSegmentOption(READER_TAB_OVERVIEW, "概览"),
                                    BiliSegmentOption(READER_TAB_CHAT, "对话")
                                )
                            } else {
                                listOf(
                                    BiliSegmentOption(READER_TAB_SUBTITLES, "字幕"),
                                    BiliSegmentOption(READER_TAB_OVERVIEW, "概览")
                                )
                            }
                            Box(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(
                                        horizontal = BiliScriptSpacing.lg,
                                        vertical = BiliScriptSpacing.sm
                                    )
                                    .testTag("reader_stacked_tab_bar")
                            ) {
                                BiliSegmentedControl(
                                    options = stackedTabOptions,
                                    selected = stackedSelectedTab,
                                    onSelect = onSelectTab,
                                    backdropColor = colors.canvas
                                )
                            }
                        }
                    }
                }

                if (!playerError.isNullOrBlank()) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(colors.dangerSoft)
                            .padding(horizontal = BiliScriptSpacing.lg, vertical = BiliScriptSpacing.xs)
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
                        .let { if (applySystemInsets) it.navigationBarsPadding().imePadding() else it }
                ) {
                    when {
                        loadingVideo && activeClip == null -> {
                            Box(
                                modifier = Modifier.fillMaxSize(),
                                contentAlignment = Alignment.Center
                            ) {
                                Column(
                                    horizontalAlignment = Alignment.CenterHorizontally,
                                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.md)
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
                                    .padding(BiliScriptSpacing.lg),
                                contentAlignment = Alignment.Center
                            ) {
                                BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                                    Text(
                                        text = loadError,
                                        style = MaterialTheme.typography.bodyMedium,
                                        color = colors.danger
                                    )
                                    Spacer(modifier = Modifier.height(BiliScriptSpacing.md))
                                    BiliPrimaryButton(
                                        text = "重新加载",
                                        onClick = onRetryLoad
                                    )
                                }
                            }
                        }
                        activeClip != null && isShareChatFocused -> {
                            Box(
                                modifier = Modifier
                                    .fillMaxSize()
                                    .testTag("share_focus_chat_content")
                            ) {
                                chatContent()
                            }
                        }
                        activeClip != null && isWide -> {
                            WideDualPaneBody(
                                leftTab = wideLeftTab,
                                rightTab = wideRightTab,
                                includeChatTab = effectiveIncludeChatTab,
                                splitFraction = splitFraction,
                                onSelectLeftTab = { tab ->
                                    wideLeftTab = tab
                                    onSelectTab(tab)
                                },
                                onSelectRightTab = { tab ->
                                    wideRightTab = tab
                                    onSelectTab(tab)
                                },
                                onSplitFractionChange = { next ->
                                    val clamped = next.coerceIn(WIDE_SPLIT_MIN, WIDE_SPLIT_MAX)
                                    splitFraction = clamped
                                    onSplitFractionChange(clamped)
                                },
                                subtitlesContent = subtitlesContent,
                                overviewContent = overviewContent,
                                chatContent = chatContent,
                                notesContent = notesContent
                            )
                        }
                        activeClip != null -> {
                            Box(
                                modifier = Modifier
                                    .fillMaxSize()
                                    .testTag(
                                        if (isUltraShort) "reader_compact_content" else "reader_standard_layout"
                                    )
                            ) {
                                when (effectiveActiveTab) {
                                    READER_TAB_OVERVIEW -> overviewContent()
                                    READER_TAB_CHAT -> if (effectiveIncludeChatTab) chatContent() else subtitlesContent()
                                    READER_TAB_NOTES -> notesContent()
                                    else -> subtitlesContent()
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
private fun ShareFocusChatHeaderBar(
    title: String,
    loading: Boolean,
    hasMultiPages: Boolean,
    multiPageLabel: String,
    canOpenDetails: Boolean,
    sheetIsFullscreen: Boolean,
    onOpenMultiPagePicker: () -> Unit,
    onOpenConversationHistory: (() -> Unit)?,
    onOpenDetails: () -> Unit,
    onToggleSheetFullscreen: (() -> Unit)?,
    onTransferToMain: (() -> Unit)?,
    applyStatusBarPadding: Boolean
) {
    val colors = BiliScriptTheme.colors
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .then(if (applyStatusBarPadding) Modifier.statusBarsPadding() else Modifier)
            .testTag("reader_top_bar")
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = BiliScriptSpacing.sm, vertical = BiliScriptSpacing.xs),
            verticalAlignment = Alignment.CenterVertically
        ) {
            if (loading) {
                CircularProgressIndicator(
                    modifier = Modifier
                        .padding(start = BiliScriptSpacing.xs)
                        .size(14.dp),
                    strokeWidth = 1.8.dp,
                    color = colors.accent
                )
                Spacer(modifier = Modifier.width(BiliScriptSpacing.xs))
            }
            Text(
                text = title,
                style = MaterialTheme.typography.titleMedium,
                color = colors.textPrimary,
                textAlign = TextAlign.Center,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier
                    .weight(1f)
                    .padding(horizontal = BiliScriptSpacing.xs)
                    .testTag("reader_title")
            )
            if (hasMultiPages) {
                MultiPageChip(
                    label = multiPageLabel,
                    onClick = onOpenMultiPagePicker
                )
            }
            if (onOpenConversationHistory != null) {
                BiliTouchIconButton(
                    onClick = onOpenConversationHistory,
                    contentDescription = "历史对话",
                    enabled = canOpenDetails,
                    modifier = Modifier.testTag("reader_chat_history_button")
                ) {
                    Icon(
                        imageVector = Icons.Rounded.History,
                        contentDescription = null,
                        modifier = Modifier.size(20.dp)
                    )
                }
            }
            BiliTouchIconButton(
                onClick = onOpenDetails,
                contentDescription = "字幕、概览与笔记",
                enabled = canOpenDetails,
                modifier = Modifier.testTag("share_open_details_button")
            ) {
                Icon(
                    imageVector = Icons.AutoMirrored.Rounded.Article,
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
                    Icons.Rounded.CloseFullscreen
                } else {
                    Icons.Rounded.OpenInFull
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
                imageVector = Icons.Rounded.OpenInFull,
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
    showNotesAction: Boolean,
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
    val hasOverflowItems = showNotesAction || onToggleSheetFullscreen != null || onTransferToMain != null || true

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .then(if (applyStatusBarPadding) Modifier.statusBarsPadding() else Modifier)
            .testTag("reader_top_bar")
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = BiliScriptSpacing.xs, vertical = BiliScriptSpacing.xs),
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
                    .padding(horizontal = BiliScriptSpacing.xs)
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
            if (hasOverflowItems) {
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
                        if (showNotesAction) {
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
                        }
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
}

@Composable
private fun UltraShortMergedHeaderBar(
    title: String,
    showTitle: Boolean,
    activeTab: String,
    includeChatTab: Boolean,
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
    val tabs = if (includeChatTab) {
        listOf(
            READER_TAB_SUBTITLES to "字幕",
            READER_TAB_OVERVIEW to "概览",
            READER_TAB_CHAT to "对话"
        )
    } else {
        listOf(
            READER_TAB_SUBTITLES to "字幕",
            READER_TAB_OVERVIEW to "概览"
        )
    }
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .then(if (applyStatusBarPadding) Modifier.statusBarsPadding() else Modifier)
            .testTag("reader_compact_merged_bar")
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .height(48.dp)
                .padding(horizontal = BiliScriptSpacing.xs),
            verticalAlignment = Alignment.CenterVertically
        ) {
            BiliTouchIconButton(
                onClick = onBack,
                contentDescription = backContentDescription,
                modifier = Modifier.testTag("reader_back_button")
            ) {
                Icon(
                    imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
                    contentDescription = null,
                    modifier = Modifier.size(20.dp)
                )
            }
            Row(
                modifier = Modifier
                    .weight(1f)
                    .horizontalScroll(rememberScrollState()),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.xs)
            ) {
                BiliSegmentedControl(
                    options = tabs.map { (value, label) -> BiliSegmentOption(value, label) },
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
                            .padding(horizontal = BiliScriptSpacing.xs)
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
                    imageVector = Icons.Rounded.PlayArrow,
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
                    imageVector = Icons.Rounded.EditNote,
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
                    imageVector = Icons.Rounded.Settings,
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
            modifier = Modifier.padding(horizontal = BiliScriptSpacing.sm),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(2.dp)
        ) {
            Text(
                text = label,
                style = tabularNumberStyle(MaterialTheme.typography.labelMedium),
                color = colors.accent,
                maxLines = 1
            )
            Icon(
                imageVector = Icons.Rounded.KeyboardArrowDown,
                contentDescription = null,
                tint = colors.accent,
                modifier = Modifier.size(16.dp)
            )
        }
    }
}

@Composable
private fun WideDualPaneBody(
    leftTab: String,
    rightTab: String,
    includeChatTab: Boolean,
    splitFraction: Float,
    onSelectLeftTab: (String) -> Unit,
    onSelectRightTab: (String) -> Unit,
    onSplitFractionChange: (Float) -> Unit,
    subtitlesContent: @Composable () -> Unit,
    overviewContent: @Composable () -> Unit,
    chatContent: @Composable () -> Unit,
    notesContent: @Composable () -> Unit
) {
    val colors = BiliScriptTheme.colors
    val density = LocalDensity.current
    val effectiveRightTab = if (includeChatTab) {
        if (rightTab == READER_TAB_NOTES) READER_TAB_NOTES else READER_TAB_CHAT
    } else {
        if (rightTab == READER_TAB_NOTES) READER_TAB_NOTES else READER_TAB_OVERVIEW
    }

    BoxWithConstraints(
        modifier = Modifier
            .fillMaxSize()
            .testTag("reader_wide_layout")
    ) {
        val containerWidth = maxWidth
        val totalWidthPx = with(density) { containerWidth.toPx() }.coerceAtLeast(1f)
        val clampedFraction = splitFraction.coerceIn(WIDE_SPLIT_MIN, WIDE_SPLIT_MAX)
        val currentFraction by rememberUpdatedState(clampedFraction)
        val currentOnSplitChange by rememberUpdatedState(onSplitFractionChange)

        Row(modifier = Modifier.fillMaxSize()) {
            Column(
                modifier = Modifier
                    .weight(clampedFraction)
                    .fillMaxHeight()
                    .testTag("reader_wide_left_pane")
            ) {
                if (includeChatTab) {
                    val paneHeaderBg = if (!colors.isEditorial && !colors.isDark) colors.canvas else colors.card
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(paneHeaderBg)
                            .padding(horizontal = BiliScriptSpacing.md, vertical = BiliScriptSpacing.sm)
                    ) {
                        BiliSegmentedControl(
                            options = listOf(
                                BiliSegmentOption(READER_TAB_SUBTITLES, "字幕"),
                                BiliSegmentOption(READER_TAB_OVERVIEW, "概览")
                            ),
                            selected = leftTab,
                            onSelect = onSelectLeftTab,
                            backdropColor = paneHeaderBg
                        )
                    }
                    HorizontalDivider(color = colors.border, thickness = 1.dp)
                    Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
                        if (leftTab == READER_TAB_OVERVIEW) overviewContent() else subtitlesContent()
                    }
                } else {
                    Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
                        subtitlesContent()
                    }
                }
            }

            Box(
                modifier = Modifier
                    .width(BiliScriptTouchMin)
                    .fillMaxHeight()
                    .background(colors.canvas)
                    .pointerInput(totalWidthPx) {
                        var liveFraction = currentFraction
                        detectHorizontalDragGestures(
                            onDragStart = {
                                liveFraction = currentFraction
                            },
                            onHorizontalDrag = { change, dragAmount ->
                                change.consume()
                                liveFraction = (liveFraction + dragAmount / totalWidthPx)
                                    .coerceIn(WIDE_SPLIT_MIN, WIDE_SPLIT_MAX)
                                currentOnSplitChange(liveFraction)
                            }
                        )
                    }
                    .semantics {
                        contentDescription = "调整左右分栏比例"
                        stateDescription = "${(clampedFraction * 100).toInt()}%"
                    }
                    .testTag("reader_pane_divider"),
                contentAlignment = Alignment.Center
            ) {
                Box(
                    modifier = Modifier
                        .width(1.dp)
                        .fillMaxHeight()
                        .background(colors.border)
                )
                Box(
                    modifier = Modifier
                        .width(4.dp)
                        .height(32.dp)
                        .clip(CircleShape)
                        .background(colors.textFaint.copy(alpha = 0.45f))
                )
            }

            Column(
                modifier = Modifier
                    .weight(1f - clampedFraction)
                    .fillMaxHeight()
                    .testTag("reader_wide_right_pane")
            ) {
                val rightHeaderBg = if (!colors.isEditorial && !colors.isDark) colors.canvas else colors.card
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(rightHeaderBg)
                        .padding(horizontal = BiliScriptSpacing.md, vertical = BiliScriptSpacing.sm)
                ) {
                    BiliSegmentedControl(
                        options = if (includeChatTab) {
                            listOf(
                                BiliSegmentOption(READER_TAB_CHAT, "AI 对话"),
                                BiliSegmentOption(READER_TAB_NOTES, "笔记")
                            )
                        } else {
                            listOf(
                                BiliSegmentOption(READER_TAB_OVERVIEW, "概览"),
                                BiliSegmentOption(READER_TAB_NOTES, "笔记")
                            )
                        },
                        selected = effectiveRightTab,
                        onSelect = onSelectRightTab,
                        backdropColor = rightHeaderBg
                    )
                }
                HorizontalDivider(color = colors.border, thickness = 1.dp)
                Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
                    if (effectiveRightTab == READER_TAB_NOTES) {
                        notesContent()
                    } else if (includeChatTab) {
                        chatContent()
                    } else {
                        overviewContent()
                    }
                }
            }
        }
    }
}
