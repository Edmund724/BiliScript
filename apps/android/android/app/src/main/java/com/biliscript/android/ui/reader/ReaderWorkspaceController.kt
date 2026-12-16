package com.biliscript.android.ui.reader

import androidx.compose.runtime.Immutable
import com.biliscript.android.export.NoteTemplateRenderer
import com.biliscript.android.model.ActiveTaskItem
import com.biliscript.android.model.AsrPreviewSnapshot
import com.biliscript.android.model.ChatConversationRecord
import com.biliscript.android.model.ChatMessageRecord
import com.biliscript.android.model.ChatQuoteAttachment
import com.biliscript.android.model.ConversationSummaryModel
import com.biliscript.android.model.HighlightItem
import com.biliscript.android.model.MobileSettings
import com.biliscript.android.model.OverviewAnalysisModel
import com.biliscript.android.model.OverviewQuote
import com.biliscript.android.model.ProviderFamily
import com.biliscript.android.model.ReaderSnapshotModel
import com.biliscript.android.model.ReaderUiEvent
import com.biliscript.android.model.SubtitleCue
import com.biliscript.android.model.VideoPageItem
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.chat.ChatComposerDraft
import com.biliscript.android.ui.chat.ChatModelChoice
import com.biliscript.android.ui.chat.GenerationStream
import com.biliscript.android.ui.chat.ChatSessionEngine
import com.biliscript.android.ui.chat.ChatTarget
import com.biliscript.android.ui.chat.resolveModelChoices
import com.biliscript.android.ui.navigation.ReaderRoute
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONObject
import java.util.UUID

private const val NOTE_AUTO_SAVE_DEBOUNCE_MS = 700L

private data class PendingOverviewRequest(
    val clipKey: String,
    val forceRefresh: Boolean,
    val costConfirmed: Boolean
)

@Immutable
internal data class ReaderWorkspaceUiState(
    val session: ReaderSessionState = ReaderSessionState(),
    val matchedSnapshot: ReaderSnapshotModel? = null,
    val settings: MobileSettings = MobileSettings(),
    val loadingVideo: Boolean = false,
    val loadError: String? = null,
    val playerError: String? = null,
    val subtitleLoading: Boolean = false,
    val subtitleSearchQuery: String = "",
    val effectiveSubtitles: List<SubtitleCue> = emptyList(),
    val effectiveSecondary: List<SubtitleCue> = emptyList(),
    val secondaryLang: String? = null,
    val effectiveBilingualEnabled: Boolean = false,
    val effectiveOverview: OverviewAnalysisModel? = null,
    val activeTasks: List<ActiveTaskItem> = emptyList(),
    val asrProgress: String = "",
    val asrFraction: Double? = null,
    val asrPreview: AsrPreviewSnapshot? = null,
    val asrError: String? = null,
    val translationError: String? = null,
    val overviewError: String? = null,
    val overviewCostGuardMessage: String? = null,
    val chainingAsrForOverview: Boolean = false,
    val aiProviderConfigured: Boolean = true,
    val aiModelChoices: List<ChatModelChoice> = emptyList(),
    val chatMessages: List<ChatMessageRecord> = emptyList(),
    val conversations: List<ConversationSummaryModel> = emptyList(),
    val conversationsLoading: Boolean = false,
    val activeConversationTitle: String = "",
    val currentChatDraft: ChatComposerDraft = ChatComposerDraft(),
    val chatFocusNonce: Int = 0,
    val chatError: String? = null,
    val chatCostGuardMessage: String? = null,
    val noteDraft: String = "",
    val noteSaving: Boolean = false,
    val noteSavedNotice: String? = null,
    val highlights: List<HighlightItem> = emptyList(),
    val activeConversationJson: String = "",
    val autoOverviewAttemptedKeys: Set<String> = emptySet()
) {
    val activeAsrTask: ActiveTaskItem?
        get() = activeTasks.firstOrNull { it.kind == "asr" }

    val activeTranslationTask: ActiveTaskItem?
        get() = activeTasks.firstOrNull { it.kind == "translation" }

    val activeOverviewTask: ActiveTaskItem?
        get() = activeTasks.firstOrNull { it.kind == "overview" }

    val activeChatTask: ActiveTaskItem?
        get() = activeTasks.firstOrNull { it.kind == "chat" }
}

/**
 * Headless state machine owning reader workspace orchestration across MainActivity and ShareActivity.
 * Keeps clip subscription, stale requestId filtering, bilingual/segmentation sync, ASR->Overview
 * chaining, chat drafts/streaming, and debounced note persistence out of Compose lifecycles.
 */
internal class ReaderWorkspaceController(
    private val store: ReaderStore,
    parentScope: CoroutineScope,
    initialRoute: ReaderRoute? = null,
    initialSession: ReaderSessionState = initialRoute?.let(ReaderSessionState::fromRoute) ?: ReaderSessionState(),
    private val navigationMutex: Mutex? = null,
    private val onRequestNotificationPermission: () -> Unit = {},
    initialSavedChatDraftText: String = "",
    initialSubtitleSearchQuery: String = "",
    initialAutoOverviewAttemptedKeys: Set<String> = emptySet()
) {
    private val scope = CoroutineScope(
        parentScope.coroutineContext + SupervisorJob(parentScope.coroutineContext[Job])
    )

    private var lastBoundRoute: ReaderRoute? = initialRoute
    private var session: ReaderSessionState = initialSession
    private var latestSnapshot: ReaderSnapshotModel? = store.snapshot.value
    private var lastSyncedSnapshot: ReaderSnapshotModel? = null
    private var settings: MobileSettings = store.settings.value
    private var settingsLoaded: Boolean = store.settingsLoaded.value

    private var loadingVideo: Boolean = false
    private var loadError: String? = null
    private var playerError: String? = null
    private var subtitleLoading: Boolean = false
    private var subtitlesSettledClipKey: String? = null
    private var subtitleSearchQuery: String = initialSubtitleSearchQuery

    private var loadedSubtitles: List<SubtitleCue> = emptyList()
    private var secondarySubtitles: List<SubtitleCue> = emptyList()
    private var secondaryLang: String? = null
    private var bilingualVisibleOverride: Boolean? = null
    private var lastSyncedBilingualSetting: Boolean? = null
    private var appliedSegmentationStrategy: String? = null

    private var liveOverview: OverviewAnalysisModel? = null
    private var activeTasks: List<ActiveTaskItem> = emptyList()
    private var asrProgress: String = ""
    private var asrFraction: Double? = null
    private var asrPreview: AsrPreviewSnapshot? = null
    private var asrError: String? = null
    private var latestAsrRequestId: String? = null
    private var autoAsrAttemptedClipKey: String? = null

    private var translationError: String? = null
    private var latestTranslationRequestId: String? = null

    private val overviewPreview = GenerationStream(scope)
    val overviewStream = overviewPreview.state
    private var overviewError: String? = null
    private var overviewCostGuardMessage: String? = null
    private var latestOverviewRequestId: String? = null
    private var latestOverviewForceRefresh: Boolean = false
    private var pendingOverviewAfterAsr: PendingOverviewRequest? = null

    private var aiProviderConfigured: Boolean? = null
    private var aiModelChoices: List<ChatModelChoice> = emptyList()
    private var autoOverviewAttemptedKeys: MutableSet<String> = initialAutoOverviewAttemptedKeys.toMutableSet()

    private var conversations: List<ConversationSummaryModel> = emptyList()
    private var conversationsLoading: Boolean = false
    private val chatDraftsByClip = mutableMapOf<String, ChatComposerDraft>()
    private var savedChatDraftText: String = initialSavedChatDraftText
    private var chatFocusNonce: Int = 0
    private val chat = ChatSessionEngine(
        store, scope,
        isCurrent = { key, id ->
            currentMatchedSnapshot()?.clipKey == key && session.conversationId == id && !session.isNewConversation
        },
        onStarted = { key, task ->
            onRequestNotificationPermission()
            val id = task.conversationId.orEmpty()
            session = session.copy(conversationId = id, isNewConversation = false)
            lastConversationLoadKey = Triple(key, id, false)
            activeTasks = activeTasks.filterNot { it.kind == "chat" } + task
        },
        onStartFailed = { id -> activeTasks = activeTasks.filterNot { it.requestId == id } },
        publish = ::publishState
    )
    val chatStream = chat.preview.state
    private var activeConversationJson: String = ""

    private var noteDraft: String = ""
    private var noteDraftClipKey: String? = null
    private var noteDraftDirty: Boolean = false
    private var noteSaving: Boolean = false
    private var noteSavedNotice: String? = null
    private var highlights: List<HighlightItem> = emptyList()

    private var openVideoJob: Job? = null
    private var clipEventsJob: Job? = null
    private var subtitleLoadJob: Job? = null
    private var conversationLoadJob: Job? = null
    private var noteSaveDebounceJob: Job? = null
    private var aiProviderLoadJob: Job? = null

    private var subscribedClipKey: String? = null
    private var lastOpenTargetKey: Pair<String, String>? = null
    private var lastSubtitleLoadKey: Pair<String, String?>? = null
    private var lastConversationLoadKey: Triple<String, String, Boolean>? = null
    private var lastAiProviderQueryKey: Pair<String, String>? = null

    private val _state = MutableStateFlow(buildUiState())
    val state: StateFlow<ReaderWorkspaceUiState> = _state.asStateFlow()

    init {
        if (!settingsLoaded) {
            scope.launch {
                store.refreshSettings()
            }
        }
        scope.launch {
            combine(store.snapshot, store.settingsLoaded, store.settings) { snap, loaded, currentSettings ->
                Triple(snap, loaded, currentSettings)
            }.collect { (snap, loaded, currentSettings) ->
                val prevSnap = latestSnapshot
                latestSnapshot = snap
                settingsLoaded = loaded
                settings = currentSettings

                handleMatchedSnapshotChanged(previousMatched = prevSnap?.takeIf {
                    snapshotMatchesTarget(it, session.input, session.clipKey)
                })
                handleSettingsUpdate(loaded, currentSettings)
                evaluateAutoPolicies()
                publishState()
            }
        }
        currentMatchedSnapshot()?.let { initialMatched ->
            syncFromMatchedSnapshot(initialMatched, switchedClip = false)
            if (settingsLoaded) {
                lastSyncedBilingualSetting = settings.bilingualSubtitles
                appliedSegmentationStrategy = settings.subtitleSegmentationStrategy
            }
        }
        onSessionTargetUpdated(forceOpenCheck = true)
        publishState()
    }

    fun close() {
        flushNoteDraft()
        scope.cancel()
    }

    fun bindRoute(route: ReaderRoute) {
        if (lastBoundRoute == route) return
        lastBoundRoute = route
        val incoming = ReaderSessionState.fromRoute(route)
        val sameVideo = (incoming.clipKey.isNotBlank() && incoming.clipKey == session.clipKey) ||
            (incoming.clipKey.isBlank() && incoming.input.isNotBlank() && incoming.input == session.input)
        val nextSession = if (!sameVideo && incoming.hasTarget()) {
            incoming
        } else {
            val nextConvId = when {
                route.isNewConversation -> ""
                route.conversationId.isNotBlank() -> route.conversationId
                else -> session.conversationId
            }
            val nextIsNew = when {
                route.isNewConversation -> true
                route.conversationId.isNotBlank() -> false
                else -> session.isNewConversation
            }
            session.copy(
                activeTab = if (route.initialTab.isNotBlank()) normalizeReaderTab(route.initialTab) else session.activeTab,
                conversationId = nextConvId,
                isNewConversation = nextIsNew
            )
        }
        if (nextSession == session) return
        val previousSession = session
        val switchingClip = !sameVideo && incoming.hasTarget()
        if (switchingClip) {
            flushNoteDraft()
            resetClipScopedState()
        } else if (nextSession.conversationId != previousSession.conversationId ||
            nextSession.isNewConversation && !previousSession.isNewConversation
        ) {
            resetConversation()
        }
        session = nextSession
        onSessionTargetUpdated(forceOpenCheck = switchingClip)
        if (switchingClip) {
            handleMatchedSnapshotChanged(previousMatched = null)
        }
        ensureConversationLoaded()
        evaluateAutoPolicies()
        publishState()
    }

    fun selectTab(tab: String) {
        val normalized = normalizeReaderTab(tab)
        if (session.activeTab == normalized) return
        session = session.copy(activeTab = normalized)
        publishState()
    }

    fun setPlayerError(message: String?) {
        if (playerError == message) return
        playerError = message
        publishState()
    }

    fun retryLoad() {
        val targetInput = session.input
        if (targetInput.isBlank()) return
        openVideoJob?.cancel()
        openVideoJob = scope.launch {
            loadingVideo = true
            loadError = null
            publishState()
            store.openVideo(targetInput)
                .onSuccess { opened ->
                    applyOpenedSnapshot(opened, fallbackInput = targetInput)
                }
                .onFailure { error ->
                    if (error is CancellationException) throw error
                    loadError = error.message ?: "视频加载失败，请重试。"
                }
            loadingVideo = false
            publishState()
        }
    }

    fun selectVideoPage(page: VideoPageItem) {
        if (page.input.isBlank()) return
        flushNoteDraft()
        openVideoJob?.cancel()
        openVideoJob = scope.launch {
            loadingVideo = true
            loadError = null
            playerError = null
            publishState()
            store.openVideo(page.input)
                .onSuccess { opened ->
                    flushNoteDraft()
                    resetClipScopedState()
                    latestSnapshot = opened
                    loadedSubtitles = opened.clip.subtitleBody
                    secondarySubtitles = opened.secondaryBody
                    secondaryLang = opened.secondaryLang
                    liveOverview = opened.overview
                    noteDraft = opened.noteDraft
                    noteDraftClipKey = opened.clipKey
                    noteDraftDirty = false
                    highlights = opened.highlights
                    activeTasks = opened.activeTasks
                    session = session.copy(
                        input = page.input,
                        clipKey = opened.clipKey,
                        conversationId = opened.conversationId.orEmpty(),
                        isNewConversation = false
                    ).resolveWithActiveTask(store.host.activeTask(opened.clipKey))
                    lastOpenTargetKey = session.input to session.clipKey
                    syncFromMatchedSnapshot(opened, switchedClip = true)
                    ensureClipEventSubscription(opened.clipKey)
                    ensureSubtitlesLoaded(opened)
                    ensureConversationLoaded()
                    evaluateAutoPolicies()
                }
                .onFailure { error ->
                    if (error is CancellationException) throw error
                    loadError = error.message?.takeIf { it.isNotBlank() }
                        ?: "切换分 P 失败，请检查网络连接后重试。"
                }
            loadingVideo = false
            publishState()
        }
    }

    fun updateSubtitleSearchQuery(query: String) {
        if (subtitleSearchQuery == query) return
        subtitleSearchQuery = query
        publishState()
    }

    fun selectSubtitleTrack(trackId: String) {
        val clipKey = currentMatchedSnapshot()?.clipKey ?: return
        reloadSubtitlesTrack(clipKey, trackId)
    }

    fun toggleBilingual() {
        val current = currentMatchedSnapshot() ?: return
        val clip = current.clip
        val activeTrans = activeTasks.firstOrNull { it.kind == "translation" }
        if (activeTrans != null) {
            cancelTask(activeTrans.requestId)
            return
        }
        val currentSecondary = effectiveSecondary(current)
        val currentSubtitles = effectiveSubtitles(current)
        if (currentSecondary.isNotEmpty()) {
            val nextEnabled = !effectiveBilingualEnabled(current)
            bilingualVisibleOverride = nextEnabled
            publishState()
            scope.launch {
                store.updateSettings(JSONObject().put("bilingualSubtitles", nextEnabled))
            }
        } else if (currentSubtitles.isNotEmpty()) {
            val target = resolveEffectiveTargetLanguage(
                clip.selectedSubtitleLang,
                settings.readerBilingualTargetLang
            )
            bilingualVisibleOverride = true
            publishState()
            scope.launch {
                if (!settings.bilingualSubtitles) {
                    store.updateSettings(JSONObject().put("bilingualSubtitles", true))
                }
                startTranslation(target)
            }
        }
    }

    fun selectTargetLanguage(lang: String) {
        val current = currentMatchedSnapshot() ?: return
        val clip = current.clip
        val target = resolveEffectiveTargetLanguage(clip.selectedSubtitleLang, lang)
        val shouldTranslate = effectiveBilingualEnabled(current)
        val langChanged = subtitleLangFamily(secondaryLang ?: current.secondaryLang) !=
            subtitleLangFamily(target)
        val hasSubtitles = effectiveSubtitles(current).isNotEmpty()
        scope.launch {
            store.updateSettings(JSONObject().put("readerBilingualTargetLang", lang))
            if (shouldTranslate && langChanged && hasSubtitles) {
                startTranslation(target)
            }
        }
    }

    fun selectSegmentationStrategy(strategy: String) {
        if (currentMatchedSnapshot() == null || strategy == settings.subtitleSegmentationStrategy) return
        scope.launch {
            store.updateSettings(JSONObject().put("subtitleSegmentationStrategy", strategy))
        }
    }

    fun startAsr() {
        val current = currentMatchedSnapshot() ?: return
        if (!current.asrEligible) return
        if (activeTasks.any { it.kind == "asr" }) return
        onRequestNotificationPermission()
        // Retrying or starting ASR clears only the previous ASR error without disturbing other panels.
        asrError = null
        asrPreview = null
        asrFraction = null
        asrProgress = "正在启动语音转写..."
        val requestId = "asr-${UUID.randomUUID()}"
        latestAsrRequestId = requestId
        val task = ActiveTaskItem(requestId = requestId, kind = "asr", progress = asrProgress)
        activeTasks = activeTasks.filterNot { it.kind == "asr" } + task
        publishState()
        scope.launch {
            store.startAsrTask(
                clipKey = current.clipKey,
                requestId = requestId,
                providerId = settings.activeAsrProviderId.takeIf { it.isNotBlank() },
                language = settings.asrLanguage.takeIf { it.isNotBlank() }
            ).onFailure { error ->
                if (error is CancellationException) throw error
                if (currentMatchedSnapshot()?.clipKey == current.clipKey && latestAsrRequestId == requestId) {
                    activeTasks = activeTasks.filterNot { it.requestId == requestId }
                    asrProgress = ""
                    asrFraction = null
                    asrPreview = null
                    asrError = error.message?.takeIf { it.isNotBlank() }
                        ?: "无法启动语音转写，请在设置中检查语音识别平台配置。"
                    publishState()
                }
            }
        }
    }

    fun cancelTask(requestId: String) {
        val clipKey = currentMatchedSnapshot()?.clipKey ?: return
        scope.launch {
            store.cancelTask(clipKey, requestId)
        }
    }

    fun quoteSubtitleToChat(draft: SubtitleQuoteDraft) {
        updateChatDraft(
            currentChatDraft().copy(quote = ChatQuoteAttachment.fromSubtitleQuote(draft))
        )
        chatFocusNonce += 1
        session = session.copy(activeTab = READER_TAB_CHAT)
        publishState()
    }

    fun requestOverviewGeneration(forceRefresh: Boolean = false, costConfirmed: Boolean = false) {
        val current = currentMatchedSnapshot() ?: return
        if (aiProviderConfigured == false) {
            overviewError = "请在设置中添加并启用 AI 平台。"
            publishState()
            return
        }
        if (effectiveSubtitles(current).isEmpty() && current.asrEligible) {
            overviewError = null
            overviewCostGuardMessage = null
            pendingOverviewAfterAsr = PendingOverviewRequest(
                clipKey = current.clipKey,
                forceRefresh = forceRefresh,
                costConfirmed = costConfirmed
            )
            publishState()
            if (activeTasks.none { it.kind == "asr" }) {
                startAsr()
            }
            return
        }
        startOverviewTask(forceRefresh = forceRefresh, costConfirmed = costConfirmed)
    }

    fun confirmOverviewCostGuard() {
        overviewCostGuardMessage = null
        publishState()
        requestOverviewGeneration(forceRefresh = latestOverviewForceRefresh, costConfirmed = true)
    }

    fun dismissOverviewCostGuard() {
        if (overviewCostGuardMessage == null) return
        overviewCostGuardMessage = null
        publishState()
    }

    fun cancelAsrChainForOverview() {
        pendingOverviewAfterAsr = null
        publishState()
        activeTasks.firstOrNull { it.kind == "asr" }?.let { cancelTask(it.requestId) }
    }

    fun saveOverviewQuoteToNotes(quote: OverviewQuote): Boolean {
        val (updated, added) = NoteTemplateRenderer.appendOverviewQuoteToHighlights(highlights, quote)
        if (added) {
            saveHighlights(updated)
        }
        return added
    }

    fun selectThinkingLevel(level: String) = chat.selectThinkingLevel(level)

    fun updateChatDraft(next: ChatComposerDraft) {
        chatDraftsByClip[activeDraftClipKey()] = next
        savedChatDraftText = next.text
        publishState()
    }

    private fun chatTarget(): ChatTarget? {
        val snapshot = currentMatchedSnapshot() ?: return null
        return ChatTarget(snapshot.clipKey, session.conversationId, snapshot.clip)
    }

    fun sendChatMessage(quickPromptOverride: String? = null) {
        chat.send(chatTarget() ?: return, currentChatDraft(), quickPromptOverride) {
            chatDraftsByClip[activeDraftClipKey()] = it
            savedChatDraftText = ""
        }
    }

    fun editAndResendChatMessage(target: ChatMessageRecord, newUserText: String) {
        chat.edit(chatTarget() ?: return, currentChatDraft(), target, newUserText, settings.slashSkills)
    }

    fun regenerateAssistantMessage(target: ChatMessageRecord) {
        chat.regenerate(chatTarget() ?: return, currentChatDraft(), target)
    }

    fun confirmChatCostGuard() = chat.confirmCostGuard()

    fun dismissChatCostGuard() {
        chat.dismissCostGuard()
        publishState()
    }

    fun refreshConversations() {
        val clipKey = currentMatchedSnapshot()?.clipKey
        scope.launch {
            conversationsLoading = true
            publishState()
            store.listConversations().onSuccess { list ->
                if (currentMatchedSnapshot()?.clipKey == clipKey) {
                    conversations = list
                }
            }
            if (currentMatchedSnapshot()?.clipKey == clipKey) {
                conversationsLoading = false
                publishState()
            }
        }
    }

    fun selectConversation(conversationId: String) {
        if (conversationId != session.conversationId) resetConversation()
        session = session.copy(
            activeTab = READER_TAB_CHAT,
            conversationId = conversationId,
            isNewConversation = false
        )
        ensureConversationLoaded()
        publishState()
    }

    private fun resetConversation() {
        conversationLoadJob?.cancel()
        chat.reset()
        activeConversationJson = ""
        activeTasks = activeTasks.filterNot { it.kind == "chat" }
    }

    fun startNewConversation(switchToChatTab: Boolean = false) {
        session = session.copy(
            activeTab = if (switchToChatTab) READER_TAB_CHAT else session.activeTab,
            conversationId = "",
            isNewConversation = true
        )
        resetConversation()
        currentMatchedSnapshot()?.clipKey?.let { key ->
            lastConversationLoadKey = Triple(key, "", true)
        }
        publishState()
    }

    fun deleteConversation(conversationId: String) {
        val clipKey = currentMatchedSnapshot()?.clipKey
        scope.launch {
            store.deleteConversation(conversationId)
            if (currentMatchedSnapshot()?.clipKey != clipKey) return@launch
            conversations = conversations.filterNot { it.id == conversationId }
            if (session.conversationId == conversationId) {
                session = session.copy(conversationId = "", isNewConversation = true)
                resetConversation()
                currentMatchedSnapshot()?.clipKey?.let { key ->
                    lastConversationLoadKey = Triple(key, "", true)
                }
            }
            publishState()
        }
    }

    fun updateNoteDraft(draft: String) {
        val clipKey = currentMatchedSnapshot()?.clipKey ?: noteDraftClipKey
        noteDraft = draft
        if (clipKey != null) {
            noteDraftClipKey = clipKey
        }
        noteDraftDirty = true
        noteSavedNotice = null
        publishState()
        if (clipKey == null) return
        noteSaveDebounceJob?.cancel()
        noteSaveDebounceJob = scope.launch {
            delay(NOTE_AUTO_SAVE_DEBOUNCE_MS)
            if (!noteDraftDirty || noteDraftClipKey != clipKey || currentMatchedSnapshot()?.clipKey != clipKey) {
                return@launch
            }
            val draftToPersist = noteDraft
            noteSaving = true
            publishState()
            store.saveNoteDraft(clipKey, draftToPersist)
                .onSuccess {
                    if (currentMatchedSnapshot()?.clipKey == clipKey &&
                        noteDraftClipKey == clipKey &&
                        noteDraft == draftToPersist
                    ) {
                        noteDraftDirty = false
                        noteSavedNotice = "已保存"
                    }
                }
            if (currentMatchedSnapshot()?.clipKey == clipKey) {
                noteSaving = false
                publishState()
            }
        }
    }

    fun saveNoteNow() {
        val clipKey = currentMatchedSnapshot()?.clipKey ?: return
        noteSaveDebounceJob?.cancel()
        noteDraftClipKey = clipKey
        val draftToPersist = noteDraft
        scope.launch {
            noteSaving = true
            publishState()
            store.saveNoteDraft(clipKey, draftToPersist)
                .onSuccess {
                    if (currentMatchedSnapshot()?.clipKey == clipKey &&
                        noteDraftClipKey == clipKey &&
                        noteDraft == draftToPersist
                    ) {
                        noteDraftDirty = false
                        noteSavedNotice = "已保存"
                    }
                }
            if (currentMatchedSnapshot()?.clipKey == clipKey) {
                noteSaving = false
                publishState()
            }
        }
    }

    fun flushNoteDraft() {
        noteSaveDebounceJob?.cancel()
        val clipKey = noteDraftClipKey?.takeIf { it.isNotBlank() } ?: return
        if (!noteDraftDirty) return
        val draftToPersist = noteDraft
        noteDraftDirty = false
        store.saveNoteDraftInBackground(clipKey, draftToPersist)
    }

    fun appendToNoteDraft(markdown: String, heading: String? = null) {
        val clipKey = currentMatchedSnapshot()?.clipKey ?: return
        val updated = NoteTemplateRenderer.appendMarkdownToNoteDraft(noteDraft, markdown, heading)
        if (updated == noteDraft) return
        noteSaveDebounceJob?.cancel()
        noteDraft = updated
        noteDraftClipKey = clipKey
        noteDraftDirty = false
        publishState()
        scope.launch {
            noteSaving = true
            publishState()
            store.saveNoteDraft(clipKey, updated)
                .onSuccess {
                    if (currentMatchedSnapshot()?.clipKey == clipKey) {
                        noteSavedNotice = "已存入笔记"
                    }
                }
            if (currentMatchedSnapshot()?.clipKey == clipKey) {
                noteSaving = false
                publishState()
            }
        }
    }

    fun saveHighlights(updated: List<HighlightItem>) {
        val clipKey = currentMatchedSnapshot()?.clipKey ?: return
        highlights = updated
        publishState()
        store.saveHighlightsInBackground(clipKey, updated)
    }

    fun deleteHighlight(id: String) {
        saveHighlights(highlights.filterNot { it.id == id })
    }

    private fun onSessionTargetUpdated(forceOpenCheck: Boolean) {
        val key = session.clipKey
        if (key.isNotBlank()) {
            val activeTask = store.host.activeTask(key)
            if (activeTask != null) {
                session = session.resolveWithActiveTask(activeTask)
            }
        }
        val targetKey = session.input to session.clipKey
        if (!forceOpenCheck && lastOpenTargetKey == targetKey) return
        lastOpenTargetKey = targetKey
        val targetInput = session.input
        val targetClipKey = session.clipKey
        openVideoJob?.cancel()
        openVideoJob = scope.launch {
            suspend fun openIfNeeded() {
                if (snapshotMatchesTarget(store.snapshot.value, targetInput, targetClipKey)) {
                    val existing = store.snapshot.value
                    if (existing != null) {
                        applyOpenedSnapshot(existing, fallbackInput = targetInput)
                    }
                    return
                }
                if (targetInput.isBlank()) return
                loadingVideo = true
                loadError = null
                publishState()
                store.openVideo(targetInput)
                    .onSuccess { opened ->
                        applyOpenedSnapshot(opened, fallbackInput = targetInput)
                    }
                    .onFailure { error ->
                        if (error is CancellationException) throw error
                        loadError = error.message?.takeIf { it.isNotBlank() }
                            ?: "视频信息加载失败，请检查网络或链接后重试。"
                    }
                loadingVideo = false
                publishState()
            }
            if (navigationMutex != null) {
                navigationMutex.withLock { openIfNeeded() }
            } else {
                openIfNeeded()
            }
        }
    }

    private fun applyOpenedSnapshot(opened: ReaderSnapshotModel, fallbackInput: String) {
        val switchedClip = session.clipKey.isNotBlank() && session.clipKey != opened.clipKey
        if (switchedClip) {
            flushNoteDraft()
            resetClipScopedState()
        }
        latestSnapshot = opened
        val keepNew = session.isNewConversation && !switchedClip
        val resolved = session.copy(
            input = opened.clip.url.ifBlank { session.input.ifBlank { fallbackInput.ifBlank { opened.clip.bvid } } },
            clipKey = opened.clipKey,
            conversationId = if (keepNew) "" else session.conversationId.ifBlank { opened.conversationId.orEmpty() },
            isNewConversation = keepNew
        ).resolveWithActiveTask(store.host.activeTask(opened.clipKey))
        session = resolved
        lastOpenTargetKey = session.input to session.clipKey
        syncFromMatchedSnapshot(opened, switchedClip = switchedClip)
        ensureClipEventSubscription(opened.clipKey)
        ensureSubtitlesLoaded(opened)
        ensureConversationLoaded()
        evaluateAutoPolicies()
        publishState()
    }

    private fun handleMatchedSnapshotChanged(previousMatched: ReaderSnapshotModel?) {
        val current = currentMatchedSnapshot() ?: return
        if (current === lastSyncedSnapshot) return
        val switchedClip = (session.clipKey.isNotBlank() && session.clipKey != current.clipKey) ||
            (previousMatched != null && previousMatched.clipKey != current.clipKey)
        if (switchedClip) {
            flushNoteDraft()
            resetClipScopedState()
        }
        syncFromMatchedSnapshot(current, switchedClip = switchedClip)
        ensureClipEventSubscription(current.clipKey)
        ensureSubtitlesLoaded(current)
        ensureConversationLoaded()
    }

    private fun syncFromMatchedSnapshot(current: ReaderSnapshotModel, switchedClip: Boolean) {
        lastSyncedSnapshot = current
        if (session.clipKey != current.clipKey || session.input.isBlank()) {
            val keepNew = session.isNewConversation && !switchedClip
            session = session.copy(
                input = current.clip.url.ifBlank { session.input.ifBlank { current.clip.bvid } },
                clipKey = current.clipKey,
                conversationId = if (keepNew) "" else session.conversationId.ifBlank { current.conversationId.orEmpty() },
                isNewConversation = keepNew
            )
            lastOpenTargetKey = session.input to session.clipKey
        }
        if (current.clip.subtitleBody.isNotEmpty()) {
            loadedSubtitles = current.clip.subtitleBody
        }
        val preservedNonAsrTasks = if (switchedClip) {
            emptyList()
        } else {
            activeTasks.filter { existing ->
                existing.kind != "asr" && current.activeTasks.none { incoming -> incoming.requestId == existing.requestId }
            }
        }
        activeTasks = current.activeTasks + preservedNonAsrTasks
        if (chatStream.value == null) {
            current.activeTasks.firstOrNull { it.kind == "chat" }?.let(chat.preview::replace)
        }
        if (overviewStream.value == null) {
            current.activeTasks.firstOrNull { it.kind == "overview" }?.let(overviewPreview::replace)
        }
        current.activeTasks.firstOrNull { it.kind == "asr" }?.let { asrTask ->
            if (latestAsrRequestId == null) latestAsrRequestId = asrTask.requestId
        }
        current.activeTasks.firstOrNull { it.kind == "translation" }?.let { transTask ->
            if (latestTranslationRequestId == null) latestTranslationRequestId = transTask.requestId
        }
        if (switchedClip || current.secondaryBody.isNotEmpty() || activeTasks.none { it.kind == "translation" }) {
            secondarySubtitles = current.secondaryBody
            if (current.secondaryLang != null || switchedClip) {
                secondaryLang = current.secondaryLang
            }
        }
        if (current.overview != null) {
            liveOverview = current.overview
        }
        if (!noteDraftDirty) {
            noteDraft = current.noteDraft
            noteDraftClipKey = current.clipKey
        }
        highlights = current.highlights
    }

    private fun handleSettingsUpdate(loaded: Boolean, currentSettings: MobileSettings) {
        if (!loaded) return
        val previousBilingual = lastSyncedBilingualSetting
        lastSyncedBilingualSetting = currentSettings.bilingualSubtitles
        if (previousBilingual != null && previousBilingual != currentSettings.bilingualSubtitles) {
            bilingualVisibleOverride = currentSettings.bilingualSubtitles
        }

        val providerQueryKey = currentSettings.defaultModel to currentSettings.defaultAiModel
        if (lastAiProviderQueryKey != providerQueryKey) {
            lastAiProviderQueryKey = providerQueryKey
            aiProviderLoadJob?.cancel()
            aiProviderLoadJob = scope.launch {
                store.listProviders(ProviderFamily.AI)
                    .onSuccess { providers ->
                        aiProviderConfigured = isAiProviderConfigured(providers, settings)
                        aiModelChoices = resolveModelChoices(providers)
                    }
                    .onFailure { error ->
                        if (error is CancellationException) throw error
                        aiProviderConfigured = false
                        aiModelChoices = emptyList()
                    }
                evaluateAutoPolicies()
                publishState()
            }
        }

        val clipKey = currentMatchedSnapshot()?.clipKey ?: return
        val strategy = currentSettings.subtitleSegmentationStrategy
        if (appliedSegmentationStrategy == null) appliedSegmentationStrategy = strategy
        if (appliedSegmentationStrategy == strategy) return

        // 设置会先乐观显示。等宿主保存并使旧译文失效，避免快照和设置分别触发重载。
        scope.launch {
            val saved = store.committedSettings()
            val current = currentMatchedSnapshot()?.takeIf { it.clipKey == clipKey } ?: return@launch
            if (saved.subtitleSegmentationStrategy != strategy || appliedSegmentationStrategy == strategy) return@launch
            appliedSegmentationStrategy = strategy
            if (activeTasks.any { it.kind == "asr" || it.kind == "translation" }) return@launch
            if (effectiveSubtitles(current).isEmpty() && current.clip.selectedSubtitleId == null) return@launch
            val target = if (bilingualVisibleOverride ?: saved.bilingualSubtitles) {
                resolveEffectiveTargetLanguage(current.clip.selectedSubtitleLang, saved.readerBilingualTargetLang)
            } else null
            reloadSubtitlesTrack(clipKey, current.clip.selectedSubtitleId, target)
        }
    }

    private fun ensureSubtitlesLoaded(current: ReaderSnapshotModel) {
        val key = current.clipKey to current.clip.selectedSubtitleId
        if (lastSubtitleLoadKey == key) return
        lastSubtitleLoadKey = key
        if (current.clip.subtitleBody.isNotEmpty()) {
            loadedSubtitles = current.clip.subtitleBody
            subtitlesSettledClipKey = current.clipKey
            return
        }
        if (current.clip.subtitleTracks.isEmpty()) {
            subtitlesSettledClipKey = current.clipKey
            return
        }
        subtitleLoadJob?.cancel()
        subtitleLoadJob = scope.launch {
            subtitleLoading = true
            publishState()
            val result = store.loadSubtitles(current.clipKey, current.clip.selectedSubtitleId)
            if (currentMatchedSnapshot()?.clipKey != current.clipKey) return@launch
            result.onSuccess { raw ->
                val track = runCatching { JSONObject(raw) }.getOrNull()
                loadedSubtitles = SubtitleCue.listFromJsonArray(track?.optJSONArray("body"))
                val secondary = track?.optJSONObject("secondary")
                secondarySubtitles = SubtitleCue.listFromJsonArray(secondary?.optJSONArray("body"))
                secondaryLang = secondary?.optString("language")?.takeIf { it.isNotBlank() }
            }
            subtitlesSettledClipKey = current.clipKey
            subtitleLoading = false
            evaluateAutoPolicies()
            publishState()
        }
    }

    private fun ensureConversationLoaded() {
        val current = currentMatchedSnapshot() ?: return
        val targetConvId = if (session.isNewConversation) {
            ""
        } else {
            session.conversationId.ifBlank { current.conversationId.orEmpty() }
        }
        if (!session.isNewConversation && targetConvId.isNotBlank() && session.conversationId != targetConvId) {
            session = session.copy(conversationId = targetConvId)
        }
        val key = Triple(current.clipKey, session.conversationId, session.isNewConversation)
        if (lastConversationLoadKey == key) return
        lastConversationLoadKey = key
        conversationLoadJob?.cancel()
        conversationLoadJob = scope.launch {
            if (targetConvId.isBlank()) {
                chat.conversation = null
                activeConversationJson = ""
                publishState()
            } else {
                reloadConversation(current.clipKey, targetConvId)
                publishState()
            }
            val listResult = store.listConversations()
            if (currentMatchedSnapshot()?.clipKey != current.clipKey) return@launch
            listResult.onSuccess { list ->
                conversations = list
                publishState()
            }
        }
    }

    private suspend fun reloadConversation(clipKey: String, id: String) {
        store.loadConversation(id, clipKey).onSuccess { json ->
            if (session.conversationId != id || currentMatchedSnapshot()?.clipKey != clipKey) return@onSuccess
            chat.conversation = json?.let(ChatConversationRecord::fromJson)
            activeConversationJson = json?.toString().orEmpty()
        }
    }

    private fun ensureClipEventSubscription(clipKey: String) {
        if (clipKey.isBlank() || subscribedClipKey == clipKey) return
        subscribedClipKey = clipKey
        clipEventsJob?.cancel()
        clipEventsJob = scope.launch {
            store.subscribeClip(clipKey).collect { event ->
                handleClipEvent(clipKey, event)
            }
        }
    }

    private suspend fun handleClipEvent(clipKey: String, event: ReaderUiEvent) {
        when (event) {
            is ReaderUiEvent.Snapshot -> {
                activeTasks = event.snapshot.activeTasks
                event.snapshot.activeTasks.firstOrNull { it.kind == "asr" }?.let { asrTask ->
                    if (latestAsrRequestId == null) latestAsrRequestId = asrTask.requestId
                }
                event.snapshot.activeTasks.firstOrNull { it.kind == "translation" }?.let { transTask ->
                    if (latestTranslationRequestId == null) latestTranslationRequestId = transTask.requestId
                }
                event.snapshot.overview?.let { liveOverview = it }
                if (event.snapshot.clip.subtitleBody.isNotEmpty()) {
                    loadedSubtitles = event.snapshot.clip.subtitleBody
                }
                secondarySubtitles = event.snapshot.secondaryBody
                if (event.snapshot.secondaryLang != null || event.snapshot.secondaryBody.isEmpty()) {
                    secondaryLang = event.snapshot.secondaryLang
                }
                val chatTask = event.snapshot.activeTasks.firstOrNull { it.kind == "chat" }
                if (chatTask != null) {
                    chat.preview.replace(chatTask)
                }
                event.snapshot.activeTasks.firstOrNull { it.kind == "overview" }?.let { ovTask ->
                    latestOverviewRequestId = ovTask.requestId
                    overviewPreview.replace(ovTask)
                }
            }
            is ReaderUiEvent.Progress -> {
                val task = activeTasks.firstOrNull { it.requestId == event.requestId }
                when {
                    task?.kind == "overview" -> return overviewPreview.progress(event.message)
                    task?.kind == "chat" -> return chat.preview.progress(event.message)
                    else -> {
                        val currentAsrId = latestAsrRequestId
                        if (currentAsrId == null || event.requestId == currentAsrId) {
                            asrProgress = event.message
                            event.fraction?.let { asrFraction = it }
                            event.asrPreview?.let { asrPreview = it }
                        }
                    }
                }
            }
            is ReaderUiEvent.AsrReady -> {
                val currentAsrId = latestAsrRequestId
                if (currentAsrId != null && event.requestId != currentAsrId) {
                    return
                }
                loadedSubtitles = event.body
                asrProgress = ""
                asrFraction = null
                asrPreview = null
                asrError = null
                activeTasks = activeTasks.filterNot { it.requestId == event.requestId || it.kind == "asr" }
                val pendingOverview = pendingOverviewAfterAsr?.takeIf { it.clipKey == clipKey }
                pendingOverviewAfterAsr = null
                publishState()
                subtitleLoadJob?.cancel()
                subtitleLoadJob = scope.launch {
                    val result = store.loadSubtitles(clipKey, event.trackId ?: "asr")
                    if (currentMatchedSnapshot()?.clipKey != clipKey) return@launch
                    result.onSuccess { raw ->
                        val track = runCatching { JSONObject(raw) }.getOrNull()
                        val body = SubtitleCue.listFromJsonArray(track?.optJSONArray("body"))
                        if (body.isNotEmpty()) loadedSubtitles = body
                        val secondary = track?.optJSONObject("secondary")
                        secondarySubtitles = SubtitleCue.listFromJsonArray(secondary?.optJSONArray("body"))
                        secondaryLang = secondary?.optString("language")?.takeIf { it.isNotBlank() }
                        publishState()
                    }
                    if (pendingOverview != null && store.snapshot.value?.clipKey == clipKey) {
                        startOverviewTask(
                            forceRefresh = pendingOverview.forceRefresh,
                            costConfirmed = pendingOverview.costConfirmed,
                            requestPermission = false
                        )
                    } else {
                        evaluateAutoPolicies()
                        publishState()
                    }
                }
                return
            }
            is ReaderUiEvent.TranslationDelta -> {
                val currentTransId = latestTranslationRequestId
                if (currentTransId != null && event.requestId != currentTransId) {
                    return
                }
                val updated = secondarySubtitles.toMutableList()
                event.items.forEachIndexed { offset, cue ->
                    val targetIndex = event.startIndex + offset
                    while (updated.size <= targetIndex) {
                        updated.add(SubtitleCue(0.0, 0.0, ""))
                    }
                    updated[targetIndex] = cue
                }
                secondarySubtitles = updated
            }
            is ReaderUiEvent.TranslationReady -> {
                val currentTransId = latestTranslationRequestId
                if (currentTransId != null && event.requestId != currentTransId) {
                    return
                }
                secondarySubtitles = event.body
                secondaryLang = event.language ?: secondaryLang
                bilingualVisibleOverride = true
                translationError = null
                activeTasks = activeTasks.filterNot { it.requestId == event.requestId || it.kind == "translation" }
            }
            is ReaderUiEvent.OverviewDelta -> return overviewPreview.appendOverview(event)
            is ReaderUiEvent.OverviewReady -> {
                if (overviewStream.value?.let { it.requestId != event.requestId } == true) return
                overviewPreview.flush()
                liveOverview = event.analysis
                overviewPreview.replace(null)
                overviewError = null
                overviewCostGuardMessage = null
                activeTasks = activeTasks.filterNot { it.requestId == event.requestId || it.kind == "overview" }
            }
            is ReaderUiEvent.ChatStream -> {
                if (session.isNewConversation || (event.conversationId.isNotBlank() &&
                        session.conversationId.isNotBlank() && event.conversationId != session.conversationId)) return
                if (event.eventType != "done") {
                    chat.preview.acceptChat(event) { _, query ->
                        query?.let { "正在检索：$it" } ?: "正在查询资料"
                    }
                    return
                }
                if (chatStream.value?.let { it.requestId != event.requestId } == true) return
                chat.complete()
                activeTasks = activeTasks.filterNot { it.requestId == event.requestId || it.kind == "chat" }
                val convId = event.conversationId.ifBlank { session.conversationId }
                if (convId.isNotBlank()) {
                    session = session.copy(conversationId = convId, isNewConversation = false)
                    lastConversationLoadKey = Triple(clipKey, convId, false)
                    publishState()
                    reloadConversation(clipKey, convId)
                    store.listConversations().onSuccess { list ->
                        conversations = list
                    }
                }
                if (chat.requestId == event.requestId) chat.preview.replace(null)
            }
            is ReaderUiEvent.Cancelled -> {
                val cancelledTask = activeTasks.firstOrNull { it.requestId == event.requestId }
                activeTasks = activeTasks.filterNot { it.requestId == event.requestId }
                val isOverviewCancelled = cancelledTask?.kind == "overview" ||
                    event.requestId == latestOverviewRequestId ||
                    event.requestId.startsWith("overview-")
                when {
                    isOverviewCancelled -> {
                        overviewPreview.replace(null)
                    }
                    cancelledTask?.kind == "chat" || event.requestId == chat.requestId || event.requestId.startsWith("chat-") -> {
                        if (!chat.matchesTerminal(event.requestId)) return
                        chat.complete()
                        val convId = cancelledTask?.conversationId ?: session.conversationId
                        if (convId.isNotBlank()) {
                            publishState()
                            reloadConversation(clipKey, convId)
                        }
                        if (chat.requestId == event.requestId) chat.preview.replace(null)
                    }
                    cancelledTask?.kind == "translation" || event.requestId == latestTranslationRequestId || event.requestId.startsWith("translation-") -> {
                        if (latestTranslationRequestId == null || event.requestId == latestTranslationRequestId) {
                            secondarySubtitles = currentMatchedSnapshot()?.secondaryBody.orEmpty()
                        }
                    }
                    else -> {
                        if (latestAsrRequestId == null || event.requestId == latestAsrRequestId) {
                            asrProgress = ""
                            asrFraction = null
                            asrPreview = null
                            if (pendingOverviewAfterAsr?.clipKey == clipKey) {
                                pendingOverviewAfterAsr = null
                            }
                        }
                    }
                }
            }
            is ReaderUiEvent.Failed -> {
                val failedTask = activeTasks.firstOrNull { it.requestId == event.requestId }
                activeTasks = activeTasks.filterNot { it.requestId == event.requestId }
                val isOverviewFailure = failedTask?.kind == "overview" ||
                    event.requestId == latestOverviewRequestId ||
                    event.requestId.startsWith("overview-")
                val isAsrFailure = failedTask?.kind == "asr" ||
                    event.requestId == latestAsrRequestId ||
                    event.requestId.startsWith("asr-")
                val isTranslationFailure = failedTask?.kind == "translation" ||
                    event.requestId == latestTranslationRequestId ||
                    event.requestId.startsWith("translation-")
                when {
                    isOverviewFailure -> {
                        overviewPreview.replace(null)
                        if (event.isCostGuardError) {
                            overviewCostGuardMessage = event.error
                            overviewError = null
                        } else {
                            overviewError = event.error
                        }
                    }
                    failedTask?.kind == "chat" || event.requestId == chat.requestId || event.requestId.startsWith("chat-") -> {
                        if (chat.matchesTerminal(event.requestId)) chat.fail(event.error, event.isCostGuardError)
                    }
                    isAsrFailure -> {
                        // Ignore stale ASR failures whose requestId does not match the latest ASR run.
                        if (latestAsrRequestId == null || event.requestId == latestAsrRequestId) {
                            asrProgress = ""
                            asrFraction = null
                            asrPreview = null
                            asrError = event.error
                            if (pendingOverviewAfterAsr?.clipKey == clipKey) {
                                pendingOverviewAfterAsr = null
                                overviewError = "语音转写失败，无法生成章节概览：${event.error}"
                            }
                        }
                    }
                    isTranslationFailure -> {
                        if (latestTranslationRequestId == null || event.requestId == latestTranslationRequestId) {
                            translationError = event.error
                            secondarySubtitles = currentMatchedSnapshot()?.secondaryBody.orEmpty()
                        }
                    }
                    else -> {
                        playerError = event.error
                    }
                }
            }
        }
        publishState()
    }

    private fun startOverviewTask(
        forceRefresh: Boolean,
        costConfirmed: Boolean,
        requestPermission: Boolean = true
    ) {
        val clipKey = currentMatchedSnapshot()?.clipKey ?: return
        if (requestPermission) {
            onRequestNotificationPermission()
        }
        overviewError = null
        overviewCostGuardMessage = null
        latestOverviewForceRefresh = forceRefresh
        val requestId = "overview-${UUID.randomUUID()}"
        latestOverviewRequestId = requestId
        val task = ActiveTaskItem(requestId = requestId, kind = "overview", progress = "正在启动概览生成...")
        overviewPreview.replace(task)
        activeTasks = activeTasks.filterNot { it.kind == "overview" } + task
        publishState()
        val currentSettings = settings
        scope.launch {
            store.startTask(
                JSONObject()
                    .put("clipKey", clipKey)
                    .put("kind", "overview")
                    .put("requestId", requestId)
                    .put("forceRefresh", forceRefresh)
                    .put("costConfirmed", costConfirmed)
                    .put(
                        "sections",
                        JSONObject()
                            .put("summary", currentSettings.overviewAiSummary)
                            .put("chapters", currentSettings.overviewAiChapters)
                            .put("quotes", currentSettings.overviewAiQuotes)
                    )
            ).onFailure { error ->
                if (error is CancellationException) throw error
                if (currentMatchedSnapshot()?.clipKey == clipKey && latestOverviewRequestId == requestId) {
                    activeTasks = activeTasks.filterNot { it.requestId == requestId }
                    overviewPreview.replace(null)
                    val msg = error.message?.takeIf { it.isNotBlank() }
                        ?: "无法启动章节概览生成，请在设置中检查 AI 平台配置。"
                    if (msg.startsWith("费用确认：")) {
                        overviewCostGuardMessage = msg
                    } else {
                        overviewError = msg
                    }
                    publishState()
                }
            }
        }
    }

    private fun startTranslation(targetLanguage: String) {
        val current = currentMatchedSnapshot() ?: return
        val clip = current.clip
        if (activeTasks.any { it.kind == "translation" }) return
        translationError = null
        val requestId = "translation-${UUID.randomUUID()}"
        latestTranslationRequestId = requestId
        secondarySubtitles = emptyList()
        secondaryLang = targetLanguage
        val task = ActiveTaskItem(requestId = requestId, kind = "translation", progress = "正在翻译...")
        activeTasks = activeTasks.filterNot { it.kind == "translation" } + task
        publishState()
        scope.launch {
            store.startTranslationTask(
                clipKey = current.clipKey,
                requestId = requestId,
                targetLanguage = targetLanguage,
                trackId = clip.selectedSubtitleId
            ).onFailure { error ->
                if (error is CancellationException) throw error
                if (currentMatchedSnapshot()?.clipKey == current.clipKey && latestTranslationRequestId == requestId) {
                    activeTasks = activeTasks.filterNot { it.requestId == requestId }
                    secondarySubtitles = currentMatchedSnapshot()?.secondaryBody.orEmpty()
                    translationError = error.message?.takeIf { it.isNotBlank() }
                        ?: "无法启动双语字幕翻译，请在设置中检查翻译平台配置。"
                    publishState()
                }
            }
        }
    }

    private fun reloadSubtitlesTrack(
        clipKey: String,
        trackId: String?,
        retranslateTargetLang: String? = null
    ) {
        subtitleLoadJob?.cancel()
        subtitleLoadJob = scope.launch {
            subtitleLoading = true
            translationError = null
            publishState()
            val result = store.loadSubtitles(clipKey, trackId)
            if (currentMatchedSnapshot()?.clipKey != clipKey) return@launch
            result.onSuccess { raw ->
                val track = runCatching { JSONObject(raw) }.getOrNull()
                loadedSubtitles = SubtitleCue.listFromJsonArray(track?.optJSONArray("body"))
                val secondary = track?.optJSONObject("secondary")
                secondarySubtitles = SubtitleCue.listFromJsonArray(secondary?.optJSONArray("body"))
                secondaryLang = secondary?.optString("language")?.takeIf { it.isNotBlank() }
            }
            subtitleLoading = false
            subtitlesSettledClipKey = clipKey
            publishState()
            if (result.isSuccess && !retranslateTargetLang.isNullOrBlank() && loadedSubtitles.isNotEmpty()) {
                startTranslation(retranslateTargetLang)
            } else {
                evaluateAutoPolicies()
                publishState()
            }
        }
    }

    private fun evaluateAutoPolicies() {
        val current = currentMatchedSnapshot() ?: return
        if (!settingsLoaded) return

        val subtitles = effectiveSubtitles(current)
        val overview = effectiveOverview(current)

        // Auto-generate structured chapter overview once per clipKey when enabled & AI provider is ready.
        if (settings.autoGenerateOverview &&
            aiProviderConfigured == true &&
            overview == null &&
            activeTasks.none { it.kind == "overview" || it.kind == "asr" } &&
            pendingOverviewAfterAsr == null &&
            overviewError.isNullOrBlank() &&
            overviewCostGuardMessage.isNullOrBlank() &&
            (settings.overviewAiSummary || settings.overviewAiChapters || settings.overviewAiQuotes) &&
            current.clipKey !in autoOverviewAttemptedKeys
        ) {
            val awaitingInitialSubtitles = subtitleLoading ||
                (current.clip.subtitleTracks.isNotEmpty() && subtitles.isEmpty() && subtitlesSettledClipKey != current.clipKey)
            if (!awaitingInitialSubtitles) {
                val canRunDirectly = subtitles.isNotEmpty()
                val canChainAsr = subtitles.isEmpty() && current.asrEligible && settings.asrAutoFallback != "manual"
                if (canRunDirectly || canChainAsr) {
                    autoOverviewAttemptedKeys.add(current.clipKey)
                    requestOverviewGeneration(forceRefresh = false, costConfirmed = false)
                }
            }
        }

        // 3-tier ASR auto-fallback policy: only auto-starts on video open when set to "always".
        if (current.asrEligible &&
            subtitles.isEmpty() &&
            settings.asrAutoFallback == "always" &&
            activeTasks.none { it.kind == "asr" } &&
            autoAsrAttemptedClipKey != current.clipKey
        ) {
            autoAsrAttemptedClipKey = current.clipKey
            startAsr()
        }
    }

    private fun resetClipScopedState() {
        clipEventsJob?.cancel()
        subtitleLoadJob?.cancel()
        conversationLoadJob?.cancel()
        noteSaveDebounceJob?.cancel()
        subscribedClipKey = null
        lastSyncedSnapshot = null
        lastSubtitleLoadKey = null
        lastConversationLoadKey = null

        subtitlesSettledClipKey = null
        loadedSubtitles = emptyList()
        secondarySubtitles = emptyList()
        secondaryLang = null
        bilingualVisibleOverride = null
        lastSyncedBilingualSetting = if (settingsLoaded) settings.bilingualSubtitles else null
        appliedSegmentationStrategy = null

        liveOverview = null
        activeTasks = emptyList()
        asrProgress = ""
        asrFraction = null
        asrPreview = null
        asrError = null
        latestAsrRequestId = null
        autoAsrAttemptedClipKey = null

        translationError = null
        latestTranslationRequestId = null

        overviewPreview.replace(null)
        overviewError = null
        overviewCostGuardMessage = null
        latestOverviewRequestId = null
        latestOverviewForceRefresh = false
        pendingOverviewAfterAsr = null

        chat.reset()
        conversations = emptyList()
        conversationsLoading = false
        savedChatDraftText = ""
        activeConversationJson = ""

        noteDraft = ""
        noteDraftClipKey = null
        noteDraftDirty = false
        noteSaving = false
        noteSavedNotice = null
        highlights = emptyList()
    }

    private fun currentMatchedSnapshot(): ReaderSnapshotModel? =
        latestSnapshot?.takeIf { snapshotMatchesTarget(it, session.input, session.clipKey) }

    private fun effectiveSubtitles(matched: ReaderSnapshotModel?): List<SubtitleCue> =
        matched?.clip?.subtitleBody?.takeIf { it.isNotEmpty() } ?: loadedSubtitles

    private fun effectiveSecondary(matched: ReaderSnapshotModel?): List<SubtitleCue> =
        if (activeTasks.any { it.kind == "translation" }) {
            secondarySubtitles
        } else {
            secondarySubtitles.takeIf { it.isNotEmpty() } ?: matched?.secondaryBody.orEmpty()
        }

    private fun effectiveBilingualEnabled(matched: ReaderSnapshotModel?): Boolean =
        bilingualVisibleOverride ?: (settings.bilingualSubtitles || effectiveSecondary(matched).isNotEmpty())

    private fun effectiveOverview(matched: ReaderSnapshotModel?): OverviewAnalysisModel? =
        liveOverview ?: matched?.overview

    private fun activeDraftClipKey(): String =
        currentMatchedSnapshot()?.clipKey?.takeIf { it.isNotBlank() } ?: session.clipKey.ifBlank { "__default__" }

    private fun currentChatDraft(): ChatComposerDraft {
        val key = activeDraftClipKey()
        val draft = chatDraftsByClip[key] ?: ChatComposerDraft(text = savedChatDraftText)
        return if (draft.text.isEmpty() && savedChatDraftText.isNotEmpty() && !chatDraftsByClip.containsKey(key)) {
            draft.copy(text = savedChatDraftText)
        } else {
            draft
        }
    }

    private fun publishState() {
        _state.value = buildUiState()
    }

    private fun buildUiState(): ReaderWorkspaceUiState {
        val matched = currentMatchedSnapshot()
        val subtitles = effectiveSubtitles(matched)
        val secondary = effectiveSecondary(matched)
        return ReaderWorkspaceUiState(
            session = session,
            matchedSnapshot = matched,
            settings = settings,
            loadingVideo = loadingVideo,
            loadError = loadError,
            playerError = playerError,
            subtitleLoading = subtitleLoading,
            subtitleSearchQuery = subtitleSearchQuery,
            effectiveSubtitles = subtitles,
            effectiveSecondary = secondary,
            secondaryLang = secondaryLang ?: matched?.secondaryLang,
            effectiveBilingualEnabled = effectiveBilingualEnabled(matched),
            effectiveOverview = effectiveOverview(matched),
            activeTasks = activeTasks,
            asrProgress = asrProgress,
            asrFraction = asrFraction,
            asrPreview = asrPreview,
            asrError = asrError,
            translationError = translationError,
            overviewError = overviewError,
            overviewCostGuardMessage = overviewCostGuardMessage,
            chainingAsrForOverview = pendingOverviewAfterAsr?.clipKey == matched?.clipKey && matched != null,
            aiProviderConfigured = aiProviderConfigured ?: true,
            aiModelChoices = aiModelChoices,
            chatMessages = chat.messages,
            conversations = conversations,
            conversationsLoading = conversationsLoading,
            activeConversationTitle = conversations.firstOrNull { it.id == session.conversationId }?.title.orEmpty(),
            currentChatDraft = currentChatDraft(),
            chatFocusNonce = chatFocusNonce,
            chatError = chat.error,
            chatCostGuardMessage = chat.costGuard,
            noteDraft = noteDraft,
            noteSaving = noteSaving,
            noteSavedNotice = noteSavedNotice,
            highlights = highlights,
            activeConversationJson = activeConversationJson,
            autoOverviewAttemptedKeys = autoOverviewAttemptedKeys.toSet()
        )
    }
}
