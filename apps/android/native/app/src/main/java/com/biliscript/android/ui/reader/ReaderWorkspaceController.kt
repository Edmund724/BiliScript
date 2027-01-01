package com.biliscript.android.ui.reader

import com.biliscript.mobile.reader.SubtitleQuoteDraft
import androidx.compose.runtime.Immutable
import com.biliscript.android.VideoOpening
import com.biliscript.android.sharedReadingTarget
import com.biliscript.android.model.ActiveTaskItem
import com.biliscript.android.model.SubtitleTaskKind
import com.biliscript.android.model.AsrPreviewSnapshot
import com.biliscript.android.model.AsrRecovery
import com.biliscript.android.model.ChatMessageRecord
import com.biliscript.mobile.chat.ChatQuoteAttachment
import com.biliscript.android.model.ConversationSummaryModel
import com.biliscript.mobile.reader.HighlightItem
import com.biliscript.android.model.MobileSettings
import com.biliscript.android.model.OverviewAnalysisModel
import com.biliscript.android.model.ReaderSnapshotModel
import com.biliscript.android.model.ReaderUiEvent
import com.biliscript.android.model.TranslationLanguageView
import com.biliscript.android.model.SubtitleCue
import com.biliscript.android.model.VideoClip
import com.biliscript.mobile.core.findCueIndexAt
import com.biliscript.mobile.me.AuthAccountState
import com.biliscript.mobile.reader.PartSearchActions
import com.biliscript.mobile.reader.PartSearchTarget
import com.biliscript.mobile.reader.ReaderJump
import com.biliscript.mobile.reader.SubtitleAvailability
import com.biliscript.mobile.reader.VideoPageItem
import com.biliscript.mobile.reader.shouldAutoTranscribe
import com.biliscript.android.model.isAiProviderConfigured
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.chat.ChatComposerDraft
import com.biliscript.android.ui.chat.ReaderDrafts
import com.biliscript.android.ui.chat.ChatModelChoice
import com.biliscript.mobile.chat.GenerationStream
import com.biliscript.android.ui.chat.ChatSessionEngine
import com.biliscript.android.ui.chat.ChatTarget
import com.biliscript.android.ui.chat.ChatTurn
import com.biliscript.android.ui.chat.ImageWebpCompressor
import com.biliscript.android.ui.chat.RenderedContactSheet
import com.biliscript.android.ui.chat.VideoFrameExtractor
import com.biliscript.mobile.chat.CHAT_IMAGE_MAX_COUNT
import com.biliscript.mobile.chat.CHAT_IMAGE_MAX_TOTAL_BYTES
import com.biliscript.mobile.chat.formatAttachmentByteSize
import com.biliscript.mobile.chat.resolveModelChoices
import com.biliscript.mobile.reader.ContactSheetMode
import com.biliscript.android.ui.navigation.ReaderRoute
import com.biliscript.mobile.reader.READER_TAB_CHAT
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONObject


private fun ReaderSessionState.chatFilter(): ChatTaskFilter = ChatTaskFilter(isNewConversation, conversationId)

internal sealed interface AfterTranscription {
    data class Overview(val forceRefresh: Boolean, val costConfirmed: Boolean, val deep: Boolean = false) : AfterTranscription
    data class Question(val turn: ChatTurn) : AfterTranscription
    data class Delivery(val opening: VideoOpening) : AfterTranscription
}

internal data class PendingTranscription(
    val clipKey: String,
    val action: AfterTranscription,
    val requestId: String? = null
)

internal data class ResumeTranscription(val clipKey: String, val progress: AsrRecovery, val action: AfterTranscription?)

private data class PendingRetranslation(
    val clipKey: String,
    val trackId: String?,
    val targetLanguage: String,
    val waitForSnapshotInvalidation: Boolean,
    val fromProviderConfig: Pair<String, String>? = null,
    val toProviderConfig: Pair<String, String>? = null
)

@Immutable
internal data class SubtitleTaskError(val kind: SubtitleTaskKind, val message: String)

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
    val partJump: ReaderJump? = null,
    val effectiveSubtitles: List<SubtitleCue> = emptyList(),
    val effectiveSecondary: List<SubtitleCue> = emptyList(),
    val secondaryLang: String? = null,
    val languageView: TranslationLanguageView? = null,
    val showTranslatedSubtitles: Boolean = false,
    val effectiveOverview: OverviewAnalysisModel? = null,
    val activeTasks: List<ActiveTaskItem> = emptyList(),
    val activeChatTask: ActiveTaskItem? = null,
    val subtitleProgress: String = "",
    val subtitleFraction: Double? = null,
    val asrPreview: AsrPreviewSnapshot? = null,
    val subtitleError: SubtitleTaskError? = null,
    val translationError: String? = null,
    val overviewError: String? = null,
    val overviewCostGuardMessage: String? = null,
    val pendingTranscription: PendingTranscription? = null,
    val resumeTranscription: ResumeTranscription? = null,
    val aiProviderConfigured: Boolean = true,
    val aiModelChoices: List<ChatModelChoice> = emptyList(),
    val openAtOverview: Boolean = false,
    val conversationReady: Boolean = true,
    val chatMessages: List<ChatMessageRecord> = emptyList(),
    val danmakuDigest: JSONObject? = null,
    val conversations: List<ConversationSummaryModel> = emptyList(),
    val conversationsLoading: Boolean = false,
    val currentChatDraft: ChatComposerDraft = ChatComposerDraft(),
    val chatError: String? = null,
    val chatCostGuardMessage: String? = null,
    val generatingContactSheetMode: ContactSheetMode? = null,
    val highlights: List<HighlightItem> = emptyList(),
    val activeConversationJson: String = ""
) {
    val chainingAsrForOverview get() = pendingTranscription?.action is AfterTranscription.Overview
    val waitingForChat get() = pendingTranscription?.action is AfterTranscription.Question

    val activeSubtitleTask: ActiveTaskItem?
        get() = activeTasks.firstOrNull { it.subtitleKind != null }

    val activeTranslationTask: ActiveTaskItem?
        get() = activeTasks.firstOrNull { it.taskKind == TaskKind.Translation }

    val activeOverviewTask: ActiveTaskItem?
        get() = activeTasks.firstOrNull { it.taskKind == TaskKind.Overview }
}

/**
 * Headless state machine owning reader workspace orchestration across MainActivity and ShareActivity.
 * Keeps pending transcription actions and chat drafts independent of the visible reader tab.
 */
internal class ReaderWorkspaceController(
    private val store: ReaderStore,
    parentScope: CoroutineScope,
    initialRoute: ReaderRoute? = null,
    initialSession: ReaderSessionState = initialRoute?.let(ReaderSessionState::fromRoute) ?: ReaderSessionState(),
    private val navigationMutex: Mutex? = null,
    private val onRequestNotificationPermission: () -> Unit = {},
    drafts: ReaderDrafts = ReaderDrafts()
) {
    private val drafts = drafts.apply { attach(store.chatDrafts) }
    private val scope = CoroutineScope(
        parentScope.coroutineContext + SupervisorJob(parentScope.coroutineContext[Job])
    )

    private var session: ReaderSessionState = initialSession
    private var openAtOverview = initialRoute?.initialTab == READER_TAB_OVERVIEW
    private var latestSnapshot: ReaderSnapshotModel? = store.snapshot.value
    private var lastSyncedSnapshot: ReaderSnapshotModel? = null
    private var settings: MobileSettings = store.settings.value
    private var settingsLoaded: Boolean = store.settingsLoaded.value

    private var loadingVideo: Boolean = false
    private var loadError: String? = null
    private var playerError: String? = null
    private var subtitleLoading: Boolean = false
    private var partJump: ReaderJump? = null
    private val subtitleSearchQuery: String
        get() = drafts.subtitleQueries[activeDraftClipKey()].orEmpty()

    private var loadedSubtitles: List<SubtitleCue> = emptyList()
    private var secondarySubtitles: List<SubtitleCue> = emptyList()
    private var secondaryLang: String? = null
    private var translationStreamSubtitles: List<SubtitleCue> = emptyList()
    private var pendingRetranslation: PendingRetranslation? = null
    private var languageView: TranslationLanguageView? = null
    private var languageInput: Pair<String?, String>? = null
    private var showTranslatedSubtitles = false

    private var liveOverview: OverviewAnalysisModel? = null
    private val taskLedger = ReaderTaskLedger()
    private var subtitleProgress: String = ""
    private var subtitleFraction: Double? = null
    private var asrPreview: AsrPreviewSnapshot? = null
    private var subtitleError: SubtitleTaskError? = null

    private var translationError: String? = null

    private val overviewPreview = GenerationStream(scope)
    val overviewStream = overviewPreview.state
    private var overviewError: String? = null
    private var overviewCostGuardMessage: String? = null
    private var latestOverviewForceRefresh: Boolean = false
    private var latestOverviewDeep: Boolean = false
    private var pendingTranscription by drafts::pendingTranscription
    private var resumeTranscription: ResumeTranscription? = null

    private var aiProviderConfigured: Boolean? = null
    private var aiModelChoices: List<ChatModelChoice> = emptyList()

    private var conversations: List<ConversationSummaryModel> = emptyList()
    private var conversationsLoading: Boolean = false
    private val chat = ChatSessionEngine(
        store, scope, drafts::queue,
        isCurrent = { key, id ->
            currentMatchedSnapshot()?.clipKey == key && session.conversationId == id && !session.isNewConversation
        },
        onStarted = { key, task ->
            onRequestNotificationPermission()
            val id = task.conversationId.orEmpty()
            if (session.conversationId.isBlank() && id.isNotBlank()) drafts.bindConversation(key, id)
            session = session.copy(conversationId = id, isNewConversation = false)
            lastConversationLoadKey = Triple(key, id, false)
            taskLedger.adoptChat(task)
        },
        deferTurn = ::deferVideoQuestion,
        onStartFailed = { id -> taskLedger.remove(id) },
        publish = ::publishState,
        prepareContext = { key ->
            if (store.snapshot.value?.clipKey != key) {
                val input = session.input
                check(session.clipKey == key && input.isNotBlank()) { "视频已切换，请重新打开后再提问。" }
                val opened = if (navigationMutex != null) {
                    navigationMutex.withLock { store.openVideo(input) }
                } else {
                    store.openVideo(input)
                }
                val _ = opened.getOrThrow()
            }
        }
    )
    val chatStream = chat.preview.state
    val completedReplies = chat.completedReplies
    private var activeConversationJson: String = ""

    private var highlights: List<HighlightItem> = emptyList()

    private var openVideoJob: Job? = null
    private var clipEventsJob: Job? = null
    private var subtitleLoadJob: Job? = null
    private var conversationLoadJob: Job? = null
    private var contactSheetJob: Job? = null
    private var generatingContactSheetMode: ContactSheetMode? = null

    private var subscribedClipKey: String? = null
    private var lastOpenTargetKey: Pair<String, String>? = null
    private var lastSubtitleLoadKey: Pair<String, String?>? = null
    private var lastConversationLoadKey: Triple<String, String, Boolean>? = null

    private val _state = MutableStateFlow(buildUiState())
    val state: StateFlow<ReaderWorkspaceUiState> = _state.asStateFlow()

    init {
        scope.launch {
            state.map { it.session.clipKey to it.session.conversationId }.distinctUntilChanged().collectLatest { key ->
                if (key.second.isBlank()) return@collectLatest
                drafts.input(key).collect { input ->
                    if (activeDraftKey() == key && state.value.currentChatDraft != input) publishState()
                }
            }
        }
        val restored = pendingTranscription
        if (restored != null && restored.clipKey != session.clipKey) pendingTranscription = null
        if (!settingsLoaded) {
            scope.launch {
                store.refreshSettings()
            }
        }
        scope.launch {
            state.map { ui ->
                ui.matchedSnapshot?.clip?.let { it.selectedSubtitleLang to ui.settings.readerBilingualTargetLang }
            }.distinctUntilChanged().collectLatest { input ->
                if (input == null) return@collectLatest
                languageView = store.getTranslationLanguageView(input.first, input.second).getOrElse {
                    translationError = "无法读取翻译语言，请重新打开视频。"
                    null
                }
                languageInput = input
                publishState()
            }
        }
        scope.launch {
            combine(store.snapshot, store.settingsLoaded, store.settings, store.aiProviders) { snap, loaded, currentSettings, _ ->
                Triple(snap, loaded, currentSettings)
            }.collect { (snap, loaded, currentSettings) ->
                val prevSnap = latestSnapshot
                if (snapshotMatchesTarget(snap, session.input, session.clipKey)) latestSnapshot = snap
                val wasLoaded = settingsLoaded
                val previousSettings = settings
                settingsLoaded = loaded
                settings = currentSettings
                if (wasLoaded && loaded) {
                    handleTranslationSettingsUpdate(previousSettings, currentSettings)
                }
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
        }
        onSessionTargetUpdated(forceOpenCheck = true)
        publishState()
    }

    fun close() {
        contactSheetJob?.cancel()
        chat.detach()
        scope.cancel()
    }

    fun resumeVideo() {
        if (!session.hasTarget() || openVideoJob?.isActive == true) return
        if (!snapshotMatchesTarget(store.snapshot.value, session.input, session.clipKey)) {
            onSessionTargetUpdated(forceOpenCheck = true)
        }
    }

    fun bindRoute(route: ReaderRoute) {
        openAtOverview = route.initialTab == READER_TAB_OVERVIEW
        val incoming = ReaderSessionState.fromRoute(route)
        val sameVideo = (incoming.clipKey.isNotBlank() && incoming.clipKey == session.clipKey) ||
            (incoming.clipKey.isBlank() && incoming.input.isNotBlank() && incoming.input == session.input)
        val nextSession = if (!sameVideo && incoming.hasTarget()) {
            incoming
        } else {
            val nextConvId = when {
                route.isNewConversation -> ""
                route.conversationId.isNotBlank() -> route.conversationId
                else -> runningConversationId(session.clipKey) ?: session.conversationId
            }
            val nextIsNew = when {
                route.isNewConversation -> true
                nextConvId.isNotBlank() -> false
                else -> session.isNewConversation
            }
            session.copy(
                activeTab = if (route.initialTab.isNotBlank()) normalizeReaderTab(route.initialTab) else session.activeTab,
                skipAutoOverview = route.skipAutoOverview,
                conversationId = nextConvId,
                isNewConversation = nextIsNew
            )
        }
        if (nextSession == session) {
            resumeVideo()
            ensureConversationLoaded()
            return publishState()
        }
        val previousSession = session
        val switchingClip = !sameVideo && incoming.hasTarget()
        if (switchingClip) {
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

    fun partSearch(clip: VideoClip): PartSearchActions? {
        if (clip.site != "bilibili" || !clip.bvid.startsWith("BV")) return null
        val multi = clip.totalPages > 1
        val season = clip.rawClipJson.optString("seasonId").isNotBlank()
        if (!multi && !season) return null
        return PartSearchActions(
            multi = multi,
            season = season,
            search = { request -> store.host.searchParts(clip.clipKey, request) },
            onJump = jump@ { target ->
                val current = currentMatchedSnapshot() ?: return@jump
                if (loadingVideo || current.clipKey != clip.clipKey) return@jump
                if (target.clipKey == current.clipKey && effectiveSubtitles(current).isNotEmpty()) {
                    locateHit(current, target)
                    publishState()
                } else {
                    openPage(target.url, target)
                }
            }
        )
    }

    private fun locateHit(snapshot: ReaderSnapshotModel, target: PartSearchTarget) {
        drafts.subtitleQueries.remove(snapshot.clipKey)
        showTranslatedSubtitles = false
        partJump = ReaderJump(findCueIndexAt(effectiveSubtitles(snapshot), target.seconds))
    }

    fun consumePartJump(jump: ReaderJump) {
        if (partJump !== jump) return
        partJump = null
        publishState()
    }

    fun selectVideoPage(page: VideoPageItem) = openPage(page.input, null)

    private fun openPage(input: String, target: PartSearchTarget?) {
        if (input.isBlank()) return
        pendingTranscription = null
        openVideoJob?.cancel()
        openVideoJob = scope.launch {
            loadingVideo = true
            loadError = null
            playerError = null
            publishState()
            store.openVideo(input, target?.clipKey)
                .onSuccess { opened ->
                    resetClipScopedState()
                    latestSnapshot = opened
                    loadedSubtitles = opened.clip.subtitleBody
                    secondarySubtitles = opened.secondaryBody
                    secondaryLang = opened.secondaryLang
                    liveOverview = opened.overview
                    highlights = opened.highlights
                    session = session.copy(
                        input = input,
                        clipKey = opened.clipKey,
                        conversationId = "",
                        isNewConversation = false
                    ).resolveWithActiveTask(store.host.activeTask(opened.clipKey))
                    lastOpenTargetKey = session.input to session.clipKey
                    syncFromMatchedSnapshot(opened, switchedClip = true)
                    ensureClipEventSubscription(opened.clipKey)
                    ensureSubtitlesLoaded(opened)
                    if (target != null) locateHit(opened, target)
                    ensureConversationLoaded()
                    evaluateAutoPolicies()
                }
                .onFailure { error ->
                    if (error is CancellationException) throw error
                    val message = error.message?.takeIf { it.isNotBlank() }
                        ?: "切换分 P 失败，请检查网络连接后重试。"
                    if (target == null) loadError = message else playerError = message
                }
            loadingVideo = false
            publishState()
        }
    }

    fun updateSubtitleSearchQuery(query: String) {
        if (subtitleSearchQuery == query) return
        val key = activeDraftClipKey()
        if (query.isEmpty()) drafts.subtitleQueries.remove(key) else drafts.subtitleQueries[key] = query
        publishState()
    }

    fun selectSubtitleTrack(trackId: String) {
        val clipKey = currentMatchedSnapshot()?.clipKey ?: return
        loadSubtitleTrack(clipKey, trackId, manualSelection = true)
    }

    fun toggleSubtitleTranslation() {
        val current = currentMatchedSnapshot() ?: return
        if (taskLedger.activeTasks.any { it.taskKind == TaskKind.Translation } || effectiveSubtitles(current).isEmpty()) return
        val target = state.value.languageView?.effectiveTarget ?: return
        if ((secondaryLang ?: current.secondaryLang) == target && effectiveSecondary(current).any { it.content.isNotBlank() }) {
            showTranslatedSubtitles = !showTranslatedSubtitles
            publishState()
            return
        }
        startTranslation(target)
    }

    fun selectTargetLanguage(lang: String) {
        val current = currentMatchedSnapshot() ?: return
        val view = state.value.languageView ?: return
        if (view.options.none { it.value == lang }) return
        val translate = showTranslatedSubtitles && (secondaryLang ?: current.secondaryLang) != lang &&
            effectiveSubtitles(current).isNotEmpty()
        val plan = if (translate) PendingRetranslation(
            clipKey = current.clipKey,
            trackId = current.clip.selectedSubtitleId,
            targetLanguage = lang,
            waitForSnapshotInvalidation = false
        ) else null
        if (plan != null) pendingRetranslation = plan
        scope.launch {
            store.updateSettings(JSONObject().put("readerBilingualTargetLang", lang)).onFailure {
                if (plan != null && pendingRetranslation === plan) pendingRetranslation = null
                translationError = "翻译语言保存失败，请重新选择。"
                publishState()
                return@launch
            }
            val active = currentMatchedSnapshot()
            val latestPlan = plan == null || pendingRetranslation === plan
            if (translate && latestPlan && active != null &&
                active.clipKey == current.clipKey &&
                active.clip.selectedSubtitleId == current.clip.selectedSubtitleId
            ) {
                startTranslation(lang)
            } else if (plan != null && latestPlan) {
                pendingRetranslation = null
                publishState()
            }
        }
    }

    private fun deferVideoQuestion(turn: ChatTurn): Boolean {
        val current = currentMatchedSnapshot() ?: return true
        val availability = subtitleAvailability(current)
        if (availability.hasCues || sharedReadingTarget(turn.messages.last().userInput.orEmpty()) != null) return false
        val provider = turn.draft.overrideProviderId ?: settings.defaultModel
        chat.error = when {
            !availability.asrEligible -> "未获取到视频字幕，暂时无法提问。请在「字幕」页检查原因并重试。"
            store.aiProviders.value.none { it.id == provider && it.chatAvailable } ->
                "请先设置可用的 AI 模型，再发送问题。"
            settings.activeAsrProviderId.isBlank() -> "视频没有可用字幕，请先设置语音转写。"
            else -> null
        }
        if (chat.error == null) {
            requestTranscription(AfterTranscription.Question(turn))
        } else {
            publishState()
        }
        return true
    }

    fun startSubtitleTask(kind: SubtitleTaskKind) = requestSubtitleTask(kind, null)

    private fun requestTranscription(action: AfterTranscription) = requestSubtitleTask(SubtitleTaskKind.ASR, action)

    fun confirmResume(prompt: ResumeTranscription) {
        if (resumeTranscription !== prompt) return
        resumeTranscription = null
        publishState()
        val current = currentMatchedSnapshot() ?: return
        if (current.clipKey == prompt.clipKey && current.asrRecovery == prompt.progress) {
            requestSubtitleTask(SubtitleTaskKind.ASR, prompt.action, prompt.progress.updatedAt)
        }
    }

    fun dismissResume(prompt: ResumeTranscription) {
        if (resumeTranscription !== prompt) return
        resumeTranscription = null
        if (pendingTranscription?.action === prompt.action) pendingTranscription = null
        publishState()
    }

    fun discardRecovery(clipKey: String, progress: AsrRecovery) {
        scope.launch {
            val result = store.discardAsrRecovery(clipKey, progress.updatedAt)
            if (currentMatchedSnapshot()?.clipKey != clipKey) return@launch
            subtitleError = result.exceptionOrNull()?.let {
                SubtitleTaskError(SubtitleTaskKind.ASR, "未能删除转写进度，请重新打开视频后重试。")
            }
            publishState()
        }
    }

    private fun requestSubtitleTask(kind: SubtitleTaskKind, action: AfterTranscription?, resumeAt: Long? = null) {
        val current = currentMatchedSnapshot() ?: return
        val availability = subtitleAvailability(current)
        if (!availability.asrEligible || availability.hasCues) return
        val pending = pendingTranscription
        if (pending != null && (pending.requestId != null || pending.action != action)) return
        val running = taskLedger.activeTasks.firstOrNull { it.subtitleKind != null }
        if (running != null && (action == null || running.subtitleKind != kind)) return
        if (running == null && current.asrRecovery != null && resumeAt == null) {
            resumeTranscription = ResumeTranscription(current.clipKey, current.asrRecovery, action)
            publishState()
            return
        }
        val taskKind = kind.toTaskKind()
        val requestId = running?.requestId ?: taskKind.newRequestId()
        if (action != null) {
            pendingTranscription = PendingTranscription(current.clipKey, action, requestId)
            // 提问只请求一次回答，转写完成时不再附带触发自动概览。
            if (action !is AfterTranscription.Delivery) drafts.attemptedOverviews.add(current.clipKey)
        }
        if (running != null) return publishState()
        onRequestNotificationPermission()
        val progress = "正在启动语音转写…"
        val started = taskLedger.begin(taskKind, requestId, progress)
        if (started.subtitleLatestChanged) applySubtitleTaskLatest(started.task)
        publishState()
        scope.launch {
            store.startSubtitleTask(
                kind = kind,
                clipKey = current.clipKey,
                requestId = requestId,
                providerId = settings.activeAsrProviderId.takeIf { it.isNotBlank() },
                language = settings.asrLanguage.takeIf { it.isNotBlank() },
                resumeAt = resumeAt
            ).onFailure { error ->
                if (error is CancellationException) throw error
                if (currentMatchedSnapshot()?.clipKey == current.clipKey &&
                    taskLedger.latestSubtitleRequestId == requestId
                ) {
                    taskLedger.remove(requestId)
                    subtitleProgress = ""
                    subtitleFraction = null
                    asrPreview = null
                    val message = error.message?.takeIf { it.isNotBlank() }
                        ?: "无法启动语音转写，请在设置中检查语音识别平台配置。"
                    subtitleError = SubtitleTaskError(kind, message)
                    finishTranscription(requestId, message)
                    publishState()
                }
            }
        }
    }

    private fun applySubtitleTaskLatest(task: ActiveTaskItem) {
        subtitleProgress = task.progress
        subtitleError = null
        asrPreview = null
        subtitleFraction = task.fraction
    }

    private fun finishTranscription(requestId: String, error: String?) {
        val pending = pendingTranscription?.takeIf { it.requestId == requestId } ?: return
        pendingTranscription = null
        when (pending.action) {
            is AfterTranscription.Question -> chat.error = error
            is AfterTranscription.Overview -> overviewError = error
            is AfterTranscription.Delivery -> Unit
        }
    }

    fun prepareDelivery(pending: PendingTranscription, setup: AsrSetup?) {
        if (pending !== pendingTranscription || pending.requestId != null || setup == AsrSetup.CHECKING) return
        val current = currentMatchedSnapshot() ?: return
        val availability = subtitleAvailability(current)
        if (current.clipKey != pending.clipKey || availability.hasCues) return
        if (shouldAutoTranscribe(availability, hasRecognitionService = setup == null)) {
            requestTranscription(pending.action)
        } else dismissDelivery(pending)
    }

    fun dismissDelivery(pending: PendingTranscription) {
        if (pendingTranscription !== pending) return
        pendingTranscription = null
        publishState()
    }

    private fun resumeAfterTranscription(current: ReaderSnapshotModel) {
        val pending = pendingTranscription ?: return
        if (current.clipKey != pending.clipKey) {
            pendingTranscription = null
            return
        }
        if (current.clip.subtitleBody.isEmpty()) return
        when (val action = pending.action) {
            is AfterTranscription.Overview -> {
                pendingTranscription = null
                startOverviewTask(action.forceRefresh, action.costConfirmed, requestPermission = false, deep = action.deep)
            }
            is AfterTranscription.Question -> {
                val turn = action.turn
                if (session.conversationId != turn.target.conversationId) {
                    pendingTranscription = null
                    return
                }
                if (!chat.isLoaded(session.conversationId)) return
                pendingTranscription = null
                chat.submitReady(turn) {
                    if (currentChatDraft() == turn.draft) drafts.input(activeDraftKey()).value = it
                }
            }
            is AfterTranscription.Delivery -> Unit
        }
    }

    fun cancelTask(requestId: String) {
        if (chat.requestId == requestId) chat.pauseFollowUps()
        val clipKey = currentMatchedSnapshot()?.clipKey ?: return
        if (pendingTranscription?.requestId == requestId) {
            finishTranscription(requestId, null)
            publishState()
        }
        scope.launch {
            store.cancelTask(clipKey, requestId)
        }
    }

    fun quoteSubtitleToChat(draft: SubtitleQuoteDraft) {
        updateChatDraft(
            currentChatDraft().copy(quote = ChatQuoteAttachment.fromSubtitleQuote(draft))
        )
        session = session.copy(activeTab = READER_TAB_CHAT)
        publishState()
    }

    fun requestOverviewGeneration(
        forceRefresh: Boolean = false,
        costConfirmed: Boolean = false,
        deep: Boolean = false
    ) {
        val current = currentMatchedSnapshot() ?: return
        if (aiProviderConfigured == false) {
            overviewError = "请在设置中添加并启用 AI 平台。"
            publishState()
            return
        }
        if (pendingTranscription != null) return
        val availability = subtitleAvailability(current)
        if (!availability.hasCues) {
            if (!availability.asrEligible) return
            overviewError = null
            overviewCostGuardMessage = null
            requestTranscription(AfterTranscription.Overview(forceRefresh, costConfirmed, deep))
            return
        }
        startOverviewTask(forceRefresh = forceRefresh, costConfirmed = costConfirmed, deep = deep)
    }

    fun requestDeepOverviewOnce() {
        requestOverviewGeneration(forceRefresh = true, costConfirmed = false, deep = true)
    }

    fun retryOverviewGeneration() {
        requestOverviewGeneration(
            forceRefresh = true,
            costConfirmed = false,
            deep = latestOverviewDeep
        )
    }

    fun confirmOverviewCostGuard() {
        overviewCostGuardMessage = null
        publishState()
        requestOverviewGeneration(
            forceRefresh = latestOverviewForceRefresh,
            costConfirmed = true,
            deep = latestOverviewDeep
        )
    }

    fun dismissOverviewCostGuard() {
        if (overviewCostGuardMessage == null) return
        overviewCostGuardMessage = null
        publishState()
    }

    fun cancelAsrChainForOverview() {
        pendingTranscription?.requestId?.let(::cancelTask)
    }

    fun selectThinkingLevel(level: String) = chat.selectThinkingLevel(level)

    fun selectChatModel(choice: ChatModelChoice) = chat.selectModel(choice)

    fun updateChatDraft(next: ChatComposerDraft) {
        drafts.input(activeDraftKey()).value = next
        publishState()
    }

    fun generateContactSheet(mode: ContactSheetMode, onNotice: (String) -> Unit = {}) {
        if (generatingContactSheetMode != null) return
        val matched = currentMatchedSnapshot() ?: return
        val clip = matched.clip
        val draft = currentChatDraft()
        if (draft.images.size >= CHAT_IMAGE_MAX_COUNT) {
            onNotice("最多可添加 $CHAT_IMAGE_MAX_COUNT 张图片附件，请先移除部分图片。")
            return
        }
        val digest = chat.conversation
            ?.takeIf { it.contextKey == matched.clipKey && it.id == session.conversationId }
            ?.rawExtraJson?.optJSONObject("danmakuDigest")
            ?: clip.rawClipJson.optJSONObject("danmakuDigest")
        val target = activeDraftKey()
        generatingContactSheetMode = mode
        publishState()
        contactSheetJob = scope.launch {
            try {
                val result = VideoFrameExtractor.buildContactSheetFromClip(
                    host = store.host,
                    clip = clip,
                    mode = mode,
                    danmakuDigest = digest
                )
                if (activeDraftKey() != target || currentMatchedSnapshot() == null) return@launch
                result.onSuccess { sheet ->
                    appendContactSheetAttachment(sheet, onNotice)
                }.onFailure { err ->
                    onNotice(err.message?.takeIf { it.isNotBlank() } ?: "生成拼图失败，请稍后重试。")
                }
            } finally {
                if (generatingContactSheetMode == mode) {
                    generatingContactSheetMode = null
                    publishState()
                }
            }
        }
    }

    fun mergeDraftImagesToContactSheet(onNotice: (String) -> Unit = {}) {
        if (generatingContactSheetMode != null) return
        if (currentMatchedSnapshot() == null) return
        val draft = currentChatDraft()
        if (draft.images.size < 2) {
            onNotice("至少需要 2 张图片才能合成为拼图。")
            return
        }
        val target = activeDraftKey()
        val snapshotImages = draft.images.toList()
        generatingContactSheetMode = ContactSheetMode.SLIDES
        publishState()
        contactSheetJob = scope.launch {
            try {
                val result = VideoFrameExtractor.buildContactSheetFromAttachments(
                    attachments = snapshotImages,
                    mode = ContactSheetMode.SLIDES
                )
                if (activeDraftKey() != target || currentMatchedSnapshot() == null) return@launch
                result.onSuccess { sheet ->
                    val attachment = sheet.toChatImageAttachment("merged-frames-${sheet.meta.cellCount}f")
                    val latestDraft = currentChatDraft()
                    if (latestDraft.images == snapshotImages) {
                        updateChatDraft(latestDraft.copy(images = listOf(attachment)))
                        onNotice(formatContactSheetNotice(sheet, merged = true))
                    } else {
                        appendContactSheetAttachment(sheet, onNotice)
                    }
                }.onFailure { err ->
                    onNotice(err.message?.takeIf { it.isNotBlank() } ?: "合并拼图失败，请稍后重试。")
                }
            } finally {
                generatingContactSheetMode = null
                publishState()
            }
        }
    }

    private fun appendContactSheetAttachment(sheet: RenderedContactSheet, onNotice: (String) -> Unit) {
        val latest = currentChatDraft()
        if (latest.images.size >= ImageWebpCompressor.IMAGE_MAX_COUNT) {
            onNotice("最多可添加 ${ImageWebpCompressor.IMAGE_MAX_COUNT} 张图片附件，请先移除部分图片。")
            return
        }
        val attachment = sheet.toChatImageAttachment()
        val currentTotal = latest.images.sumOf { it.sizeBytes }
        if (currentTotal + attachment.sizeBytes > CHAT_IMAGE_MAX_TOTAL_BYTES) {
            onNotice("图片附件总大小不能超过 4 MB，请先移除部分图片。")
            return
        }
        updateChatDraft(latest.copy(images = latest.images + attachment))
        onNotice(formatContactSheetNotice(sheet, merged = false))
    }

    private fun formatContactSheetNotice(sheet: RenderedContactSheet, merged: Boolean): String {
        val modeLabel = when (sheet.meta.mode) {
            ContactSheetMode.STORYBOARD -> "分镜拼图"
            ContactSheetMode.SLIDES -> "板书拼图"
            ContactSheetMode.PEAKS -> "高能拼图"
        }
        val details = buildList {
            if (sheet.meta.droppedDuplicateCount > 0) add("去重 ${sheet.meta.droppedDuplicateCount} 帧")
            if (sheet.meta.droppedDarkCount > 0) add("过滤 ${sheet.meta.droppedDarkCount} 暗帧")
            if (sheet.meta.usedPeakFallback) add("弹幕稀疏已回退均分")
            add(formatAttachmentByteSize(sheet.meta.byteSize.toLong()))
        }.joinToString(" · ")
        val prefix = if (merged) "已合并为" else "已生成"
        return "$prefix ${sheet.meta.cellCount} 帧$modeLabel（$details）"
    }

    fun followUpActions() = currentMatchedSnapshot()?.takeIf { pendingTranscription == null }?.let { current ->
        chat.followUpActions(
            ChatTarget(current.clipKey, session.conversationId, current.clip, effectiveOverview(current)?.rawJson),
            ::currentChatDraft,
            ::updateChatDraft
        )
    }

    private fun chatTarget(): ChatTarget? {
        val snapshot = currentMatchedSnapshot() ?: return null
        if (!chat.isLoaded(session.conversationId) || chat.requestId != null || pendingTranscription != null) return null
        return ChatTarget(snapshot.clipKey, session.conversationId, snapshot.clip, effectiveOverview(snapshot)?.rawJson)
    }

    fun sendChatMessage(quickPromptOverride: String? = null) {
        chat.send(chatTarget() ?: return, currentChatDraft(), quickPromptOverride) {
            drafts.input(activeDraftKey()).value = it
        }
    }

    fun editAndResendChatMessage(target: ChatMessageRecord, newUserText: String) {
        chat.edit(chatTarget() ?: return, currentChatDraft(), target, newUserText)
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
        val clipKey = currentMatchedSnapshot()?.clipKey ?: return
        scope.launch {
            conversationsLoading = true
            publishState()
            store.listConversations(clipKey).onSuccess { list ->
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
        openAtOverview = false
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
        if (pendingTranscription?.action is AfterTranscription.Question) pendingTranscription = null
        conversationLoadJob?.cancel()
        lastConversationLoadKey = null
        chat.reset()
        activeConversationJson = ""
    }

    fun startNewConversation(switchToChatTab: Boolean = false) {
        resetConversation()
        openAtOverview = false
        session = session.copy(
            activeTab = if (switchToChatTab) READER_TAB_CHAT else session.activeTab,
            conversationId = "",
            isNewConversation = true
        )
        currentMatchedSnapshot()?.clipKey?.let { key ->
            lastConversationLoadKey = Triple(key, "", true)
        }
        publishState()
    }

    fun deleteConversation(conversationId: String) {
        val clipKey = currentMatchedSnapshot()?.clipKey ?: return
        if (taskLedger.activeTasks.any { it.taskKind == TaskKind.Chat && it.conversationId == conversationId } ||
            store.activeChatPreview(clipKey, conversationId) != null) return
        val selected = session.conversationId
        scope.launch {
            store.deleteConversation(conversationId, clipKey).getOrElse {
                if (it is CancellationException) throw it
                if (currentMatchedSnapshot()?.clipKey != clipKey || session.conversationId != selected) return@launch
                chat.error = "删除对话失败，请重新打开对话历史后重试。"
                publishState()
                return@launch
            }
            if (currentMatchedSnapshot()?.clipKey != clipKey) return@launch
            drafts.forgetConversation(clipKey, conversationId)
            conversations = conversations.filterNot { it.id == conversationId }
            if (session.conversationId == conversationId) startNewConversation() else publishState()
        }
    }

    fun saveHighlights(updated: List<HighlightItem>) {
        val clipKey = currentMatchedSnapshot()?.clipKey ?: return
        highlights = updated
        publishState()
        store.saveHighlightsInBackground(clipKey, updated)
    }

    private fun onSessionTargetUpdated(forceOpenCheck: Boolean) {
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
            resetClipScopedState()
        }
        latestSnapshot = opened
        val keepNew = session.isNewConversation && !switchedClip
        val resolved = session.copy(
            input = opened.clip.url.ifBlank { session.input.ifBlank { fallbackInput.ifBlank { opened.clip.bvid } } },
            clipKey = opened.clipKey,
            conversationId = if (keepNew) "" else session.conversationId,
            isNewConversation = keepNew
        )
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
                conversationId = if (keepNew) "" else session.conversationId,
                isNewConversation = keepNew
            )
            lastOpenTargetKey = session.input to session.clipKey
        }
        if (current.clip.subtitleBody.isNotEmpty()) {
            loadedSubtitles = current.clip.subtitleBody
        }
        val adoption = taskLedger.applyMatchedSnapshot(
            tasks = current.activeTasks,
            switchedClip = switchedClip,
            chat = session.chatFilter(),
            adoptChat = chatStream.value == null,
            adoptOverview = overviewStream.value == null
        )
        adoption.chat?.let(chat::restorePreview)
        adoption.overview?.let(overviewPreview::replace)
        adoption.subtitleChange?.let(::applySubtitleTaskLatest)
        applySnapshotTranslation(current, switchedClip)
        if (current.overview != null) {
            liveOverview = current.overview
        }
        highlights = current.highlights
    }

    private fun handleTranslationSettingsUpdate(previous: MobileSettings, current: MobileSettings) {
        val oldConfig = previous.subtitleTranslateProviderId to previous.subtitleTranslateModel
        val newConfig = current.subtitleTranslateProviderId to current.subtitleTranslateModel
        if (oldConfig == newConfig) return
        val pending = pendingRetranslation
        if (pending?.waitForSnapshotInvalidation == true &&
            pending.toProviderConfig == oldConfig && pending.fromProviderConfig == newConfig
        ) {
            pendingRetranslation = null
            return
        }
        if (previous.readerBilingualTargetLang != current.readerBilingualTargetLang) return
        val snapshot = currentMatchedSnapshot() ?: return
        if (!showTranslatedSubtitles || taskLedger.activeTasks.any { it.taskKind == TaskKind.Translation }) return
        if (secondarySubtitles.none { it.content.isNotBlank() } || effectiveSubtitles(snapshot).isEmpty()) return
        val target = state.value.languageView?.effectiveTarget ?: current.readerBilingualTargetLang
        pendingRetranslation = PendingRetranslation(
            clipKey = snapshot.clipKey,
            trackId = snapshot.clip.selectedSubtitleId,
            targetLanguage = target,
            waitForSnapshotInvalidation = true,
            fromProviderConfig = oldConfig,
            toProviderConfig = newConfig
        )
    }

    private fun applySnapshotTranslation(snapshot: ReaderSnapshotModel, switchedClip: Boolean) {
        val activeTranslation = taskLedger.activeTasks.any { it.taskKind == TaskKind.Translation }
        if (switchedClip) {
            pendingRetranslation = null
            translationStreamSubtitles = emptyList()
            secondarySubtitles = snapshot.secondaryBody
            secondaryLang = snapshot.secondaryLang
            showTranslatedSubtitles = false
            return
        }
        val pending = pendingRetranslation
        if (snapshot.secondaryBody.isNotEmpty()) {
            if (activeTranslation) {
                translationStreamSubtitles = snapshot.secondaryBody
            } else {
                secondarySubtitles = snapshot.secondaryBody
                secondaryLang = snapshot.secondaryLang
            }
            return
        }
        if (activeTranslation) return
        val hasDisplayedTranslation = showTranslatedSubtitles &&
            secondarySubtitles.any { it.content.isNotBlank() }
        if (pending != null && hasDisplayedTranslation &&
            snapshot.clipKey == pending.clipKey &&
            snapshot.clip.selectedSubtitleId == pending.trackId
        ) {
            if (pending.waitForSnapshotInvalidation) {
                if (currentMatchedSnapshot() != null) {
                    startTranslation(pending.targetLanguage)
                } else {
                    pendingRetranslation = null
                    secondarySubtitles = emptyList()
                    secondaryLang = null
                    showTranslatedSubtitles = false
                }
            }
            return
        }
        pendingRetranslation = null
        translationStreamSubtitles = emptyList()
        secondarySubtitles = emptyList()
        secondaryLang = null
        showTranslatedSubtitles = false
    }

    private fun handleSettingsUpdate(loaded: Boolean, currentSettings: MobileSettings) {
        if (!loaded) return
        val providers = store.aiProviders.value
        aiProviderConfigured = isAiProviderConfigured(providers, currentSettings)
        aiModelChoices = resolveModelChoices(providers)
    }

    private fun ensureSubtitlesLoaded(current: ReaderSnapshotModel) {
        val key = current.clipKey to current.clip.selectedSubtitleId
        if (lastSubtitleLoadKey == key) return
        lastSubtitleLoadKey = key
        if (current.clip.subtitleBody.isNotEmpty()) {
            loadedSubtitles = current.clip.subtitleBody
            return
        }
        if (current.clip.subtitleTracks.isEmpty()) return
        loadSubtitleTrack(current.clipKey, current.clip.selectedSubtitleId, manualSelection = false)
    }

    private fun loadSubtitleTrack(clipKey: String, trackId: String?, manualSelection: Boolean) {
        subtitleLoadJob?.cancel()
        subtitleLoadJob = scope.launch {
            subtitleLoading = true
            if (manualSelection) {
                translationError = null
                showTranslatedSubtitles = false
                translationStreamSubtitles = emptyList()
                pendingRetranslation = null
            }
            publishState()
            if (manualSelection) {
                taskLedger.activeTasks.firstOrNull { it.taskKind == TaskKind.Translation }?.let { task ->
                    store.cancelTask(clipKey, task.requestId)
                }
            }
            val result = store.loadSubtitles(clipKey, trackId)
            if (currentMatchedSnapshot()?.clipKey != clipKey) return@launch
            result.onSuccess { raw ->
                if (manualSelection) showTranslatedSubtitles = false
                applySubtitleTrack(raw, fallbackBody = emptyList())
            }
            subtitleLoading = false
            evaluateAutoPolicies()
            publishState()
        }
    }

    private fun applySubtitleTrack(raw: String, fallbackBody: List<SubtitleCue>) {
        val track = runCatching { JSONObject(raw) }.getOrNull()
        loadedSubtitles = SubtitleCue.listFromJsonArray(track?.optJSONArray("body")).ifEmpty { fallbackBody }
        val secondary = track?.optJSONObject("secondary")
        secondarySubtitles = SubtitleCue.listFromJsonArray(secondary?.optJSONArray("body"))
        secondaryLang = secondary?.optString("language")?.takeIf { it.isNotBlank() }
        translationStreamSubtitles = emptyList()
    }

    private fun runningConversationId(clipKey: String): String? =
        store.host.activeTask(clipKey)?.takeIf { it.first == TaskKind.Chat.wire }?.second?.takeIf { it.isNotBlank() }

    private fun restoreActiveChat(clipKey: String) {
        if (session.isNewConversation || session.conversationId.isBlank() || chat.requestId != null) return
        val preview = store.activeChatPreview(clipKey, session.conversationId) ?: return
        chat.restorePreview(preview)
        taskLedger.adoptChat(preview)
    }

    private fun ensureConversationLoaded() {
        val current = currentMatchedSnapshot() ?: return
        val targetConvId = if (session.isNewConversation) {
            ""
        } else {
            session.conversationId.ifBlank { runningConversationId(current.clipKey) ?: current.conversationId.orEmpty() }
        }
        if (!session.isNewConversation && targetConvId.isNotBlank() && session.conversationId != targetConvId) {
            session = session.copy(conversationId = targetConvId)
        }
        restoreActiveChat(current.clipKey)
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
                if (pendingTranscription?.action is AfterTranscription.Question) evaluateAutoPolicies()
                publishState()
            }
            val listResult = store.listConversations(current.clipKey)
            if (currentMatchedSnapshot()?.clipKey != current.clipKey) return@launch
            listResult.onSuccess { list ->
                conversations = list
                publishState()
            }
        }
    }

    private suspend fun reloadConversation(clipKey: String, id: String) {
        chat.reload(clipKey, id,
            selected = { session.conversationId == id && currentMatchedSnapshot()?.clipKey == clipKey },
            onFailure = { lastConversationLoadKey = null }
        ) { json ->
            if (json != null) activeConversationJson = json.toString()
            else if (store.activeChatPreview(clipKey, id) == null) startNewConversation()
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

    private suspend fun finishChat(clipKey: String, requestId: String, cancelled: Boolean) {
        val id = session.conversationId
        chat.complete()
        publishState()
        reloadConversation(clipKey, id)
        if (session.conversationId == id && currentMatchedSnapshot()?.clipKey == clipKey) {
            chat.finish(requestId, cancelled)
        }
    }

    private suspend fun handleClipEvent(clipKey: String, event: ReaderUiEvent) {
        when (event) {
            is ReaderUiEvent.Snapshot -> {
                val adoption = taskLedger.applyEventSnapshot(
                    tasks = event.snapshot.activeTasks,
                    chat = session.chatFilter(),
                    chatRequestId = chat.requestId
                )
                adoption.subtitleChange?.let(::applySubtitleTaskLatest)
                event.snapshot.overview?.let { liveOverview = it }
                if (event.snapshot.clip.subtitleBody.isNotEmpty()) {
                    loadedSubtitles = event.snapshot.clip.subtitleBody
                }
                applySnapshotTranslation(event.snapshot, switchedClip = false)
                adoption.chat?.let(chat::restorePreview)
                adoption.overview?.let(overviewPreview::replace)
            }
            is ReaderUiEvent.Progress -> {
                when (taskLedger.progressTarget(event.requestId)) {
                    TaskProgressTarget.Overview -> return overviewPreview.progress(event.message)
                    TaskProgressTarget.Chat -> {
                        if (chat.requestId == event.requestId) chat.preview.progress(event.message)
                        return
                    }
                    TaskProgressTarget.Subtitle -> {
                        subtitleProgress = event.message
                        event.fraction?.let { subtitleFraction = it }
                        event.asrPreview?.let { asrPreview = it }
                    }
                    null -> Unit
                }
            }
            is ReaderUiEvent.SubtitlesReady -> {
                if (!taskLedger.acceptSubtitlesReady(event.requestId)) return
                loadedSubtitles = event.body
                subtitleProgress = ""
                subtitleFraction = null
                asrPreview = null
                subtitleError = null
                subtitleLoadJob?.cancel()
                subtitleLoadJob = scope.launch {
                    val result = store.loadSubtitles(clipKey, event.trackId)
                    if (currentMatchedSnapshot()?.clipKey != clipKey) return@launch
                    result.onSuccess { raw ->
                        applySubtitleTrack(raw, fallbackBody = loadedSubtitles)
                        publishState()
                    }
                    evaluateAutoPolicies()
                    publishState()
                }
                return
            }
            is ReaderUiEvent.TranslationDelta -> {
                val currentTransId = taskLedger.latestTranslationRequestId
                if (currentTransId != null && event.requestId != currentTransId) {
                    return
                }
                val updated = translationStreamSubtitles.toMutableList()
                event.items.forEachIndexed { offset, cue ->
                    val targetIndex = event.startIndex + offset
                    while (updated.size <= targetIndex) {
                        updated.add(SubtitleCue(0.0, 0.0, ""))
                    }
                    updated[targetIndex] = cue
                }
                translationStreamSubtitles = updated
            }
            is ReaderUiEvent.TranslationReady -> {
                if (!taskLedger.acceptTranslationReady(event.requestId)) return
                secondarySubtitles = event.body
                translationStreamSubtitles = emptyList()
                pendingRetranslation = null
                secondaryLang = event.language ?: secondaryLang
                showTranslatedSubtitles = true
                translationError = null
            }
            is ReaderUiEvent.OverviewDelta -> return overviewPreview.appendOverview(event.frame)
            is ReaderUiEvent.OverviewReady -> {
                if (overviewStream.value?.let { it.requestId != event.requestId } == true) return
                overviewPreview.flush()
                liveOverview = event.analysis
                overviewPreview.replace(null)
                overviewError = null
                overviewCostGuardMessage = null
                taskLedger.complete(TaskKind.Overview, event.requestId)
            }
            is ReaderUiEvent.ChatStream -> {
                val frame = event.frame
                val selected = !session.isNewConversation && session.conversationId.isNotBlank() &&
                    frame.conversationId == session.conversationId
                if (frame.eventType == "done") {
                    taskLedger.remove(event.requestId)
                    if (selected && chat.matchesTerminal(event.requestId)) {
                        finishChat(clipKey, event.requestId, cancelled = false)
                    }
                    refreshConversations()
                } else {
                    if (!selected || chat.requestId?.let { it != event.requestId } == true) return
                    val attaching = chat.requestId == null
                    chat.acceptFrame(frame, event.offset)
                    if (!attaching) return
                    chatStream.value?.let(taskLedger::adoptChat)
                    publishState()
                    reloadConversation(clipKey, frame.conversationId)
                }
            }
            is ReaderUiEvent.Cancelled, is ReaderUiEvent.Failed -> {
                val requestId = event.requestId
                val failure = event as? ReaderUiEvent.Failed
                when (val terminal = taskLedger.finishTerminal(requestId, chat.requestId)) {
                    TaskTerminal.Overview -> {
                        overviewPreview.replace(null)
                        if (failure?.isCostGuardError == true) {
                            overviewCostGuardMessage = failure.error
                            overviewError = null
                        } else if (failure != null) {
                            overviewError = failure.error
                        }
                    }
                    is TaskTerminal.Chat -> {
                        if (chat.matchesTerminal(requestId)) {
                            if (failure == null) {
                                finishChat(clipKey, requestId, cancelled = true)
                            } else {
                                if (!chat.isLoaded(session.conversationId)) startNewConversation()
                                chat.fail(failure.error, failure.isCostGuardError)
                            }
                        }
                        refreshConversations()
                    }
                    is TaskTerminal.Subtitle -> {
                        val kind = terminal.latestKind
                        if (kind != null) {
                            // 宿主先更新恢复进度再发布终态，界面的快照订阅可能晚于终态抵达。
                            store.host.state.value?.snapshotModel?.takeIf { it.clipKey == clipKey }?.let { snapshot ->
                                latestSnapshot = snapshot
                            }
                            subtitleProgress = ""
                            subtitleFraction = null
                            asrPreview = null
                            if (failure != null) subtitleError = SubtitleTaskError(kind, failure.error)
                            finishTranscription(requestId, failure?.error)
                        }
                    }
                    is TaskTerminal.Translation -> if (terminal.applies) {
                        if (failure != null) translationError = failure.error
                        pendingRetranslation = null
                        translationStreamSubtitles = emptyList()
                        secondarySubtitles = emptyList()
                        secondaryLang = null
                        showTranslatedSubtitles = false
                    }
                    TaskTerminal.Unmatched -> if (failure != null) playerError = failure.error
                }
            }
        }
        publishState()
    }

    private fun startOverviewTask(
        forceRefresh: Boolean,
        costConfirmed: Boolean,
        requestPermission: Boolean = true,
        deep: Boolean = false
    ) {
        val clipKey = currentMatchedSnapshot()?.clipKey ?: return
        if (requestPermission) {
            onRequestNotificationPermission()
        }
        overviewError = null
        overviewCostGuardMessage = null
        latestOverviewForceRefresh = forceRefresh
        latestOverviewDeep = deep
        val requestId = TaskKind.Overview.newRequestId()
        val task = taskLedger.begin(TaskKind.Overview, requestId).task
        overviewPreview.replace(task)
        publishState()
        scope.launch {
            val payload = JSONObject()
                .put("clipKey", clipKey)
                .put("kind", TaskKind.Overview.wire)
                .put("requestId", requestId)
                .put("forceRefresh", forceRefresh)
                .put("costConfirmed", costConfirmed)
            if (deep) payload.put("deep", true)
            store.startTask(payload).onFailure { error ->
                if (error is CancellationException) throw error
                if (currentMatchedSnapshot()?.clipKey == clipKey && taskLedger.latestOverviewRequestId == requestId) {
                    taskLedger.remove(requestId)
                    overviewPreview.replace(null)
                    val msg = error.message?.takeIf { it.isNotBlank() }
                        ?: "无法生成视频概览，请在设置中检查 AI 平台配置。"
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
        if (taskLedger.activeTasks.any { it.taskKind == TaskKind.Translation }) return
        val displayed = if (showTranslatedSubtitles) effectiveSecondary(current) else emptyList()
        val keepDisplayedTranslation = displayed.any { it.content.isNotBlank() }
        if (keepDisplayedTranslation) {
            secondarySubtitles = displayed
            secondaryLang = secondaryLang ?: current.secondaryLang
        } else {
            secondarySubtitles = emptyList()
            secondaryLang = targetLanguage
        }
        translationError = null
        showTranslatedSubtitles = keepDisplayedTranslation
        translationStreamSubtitles = emptyList()
        val requestId = TaskKind.Translation.newRequestId()
        taskLedger.begin(TaskKind.Translation, requestId, "正在翻译...")
        pendingRetranslation = null
        publishState()
        scope.launch {
            store.startTranslationTask(
                clipKey = current.clipKey,
                requestId = requestId,
                targetLanguage = targetLanguage,
                trackId = clip.selectedSubtitleId
            ).onFailure { error ->
                if (error is CancellationException) throw error
                if (currentMatchedSnapshot()?.clipKey == current.clipKey &&
                    taskLedger.latestTranslationRequestId == requestId
                ) {
                    taskLedger.remove(requestId)
                    translationStreamSubtitles = emptyList()
                    secondarySubtitles = emptyList()
                    secondaryLang = null
                    showTranslatedSubtitles = false
                    translationError = error.message?.takeIf { it.isNotBlank() }
                        ?: "无法启动字幕翻译，请在设置中检查翻译平台配置。"
                    publishState()
                }
            }
        }
    }

    private fun evaluateAutoPolicies() {
        val current = currentMatchedSnapshot() ?: return
        if (!settingsLoaded || store.snapshot.value?.clipKey != current.clipKey) return

        if (pendingTranscription != null) {
            resumeAfterTranscription(current)
            return
        }
        val subtitles = effectiveSubtitles(current)
        val overview = effectiveOverview(current)

        // 视频站点不可达时模型服务仍可能在线，离线重开只允许用户手动请求概览。
        if (!current.offline && !session.skipAutoOverview && settings.autoGenerateOverview &&
            aiProviderConfigured == true &&
            overview == null &&
            taskLedger.activeTasks.none { it.taskKind == TaskKind.Overview || it.subtitleKind != null } &&
            overviewError.isNullOrBlank() &&
            overviewCostGuardMessage.isNullOrBlank() &&
            subtitles.isNotEmpty() &&
            current.clipKey !in drafts.attemptedOverviews
        ) {
            drafts.attemptedOverviews.add(current.clipKey)
            requestOverviewGeneration(forceRefresh = false, costConfirmed = false)
        }
    }

    private fun resetClipScopedState() {
        resumeTranscription = null
        partJump = null
        clipEventsJob?.cancel()
        subtitleLoadJob?.cancel()
        conversationLoadJob?.cancel()
        subscribedClipKey = null
        lastSyncedSnapshot = null
        lastSubtitleLoadKey = null
        lastConversationLoadKey = null

        loadedSubtitles = emptyList()
        secondarySubtitles = emptyList()
        secondaryLang = null
        translationStreamSubtitles = emptyList()
        pendingRetranslation = null
        showTranslatedSubtitles = false

        liveOverview = null
        taskLedger.clear()
        subtitleProgress = ""
        subtitleFraction = null
        asrPreview = null
        subtitleError = null

        translationError = null

        overviewPreview.replace(null)
        overviewError = null
        overviewCostGuardMessage = null
        latestOverviewForceRefresh = false
        latestOverviewDeep = false
        if (pendingTranscription?.clipKey == session.clipKey) pendingTranscription = null

        chat.reset()
        conversations = emptyList()
        conversationsLoading = false
        activeConversationJson = ""

        highlights = emptyList()
    }

    private fun currentMatchedSnapshot(): ReaderSnapshotModel? =
        latestSnapshot?.takeIf { snapshotMatchesTarget(it, session.input, session.clipKey) }

    private fun effectiveSubtitles(matched: ReaderSnapshotModel?): List<SubtitleCue> =
        matched?.clip?.subtitleBody?.takeIf { it.isNotEmpty() } ?: loadedSubtitles

    private fun subtitleAvailability(current: ReaderSnapshotModel): SubtitleAvailability =
        SubtitleAvailability(
            noSubtitleReason = current.clip.noSubtitleReason,
            subtitleFetchState = current.clip.subtitleFetchState,
            hasCues = effectiveSubtitles(current).isNotEmpty(),
            asrEligible = current.asrEligible,
            loggedIn = store.accountState.value is AuthAccountState.Authenticated,
            loading = subtitleLoading,
            transcribing = taskLedger.activeTasks.any { it.subtitleKind != null }
        )

    private fun effectiveSecondary(matched: ReaderSnapshotModel?): List<SubtitleCue> {
        if (taskLedger.activeTasks.any { it.taskKind == TaskKind.Translation }) {
            val displayed = secondarySubtitles.takeIf { it.isNotEmpty() }
            if (showTranslatedSubtitles && displayed != null) return displayed
            return translationStreamSubtitles
        }
        return secondarySubtitles.takeIf { it.isNotEmpty() } ?: matched?.secondaryBody.orEmpty()
    }

    private fun effectiveOverview(matched: ReaderSnapshotModel?): OverviewAnalysisModel? =
        liveOverview ?: matched?.overview

    private fun activeDraftClipKey(): String =
        currentMatchedSnapshot()?.clipKey?.takeIf { it.isNotBlank() } ?: session.clipKey.ifBlank { "__default__" }

    private fun activeDraftKey() = activeDraftClipKey() to session.conversationId

    private fun currentChatDraft(): ChatComposerDraft =
        drafts.input(activeDraftKey()).value

    private fun publishState() {
        drafts.session = session
        _state.value = buildUiState()
    }

    private fun buildUiState(): ReaderWorkspaceUiState {
        val matched = currentMatchedSnapshot()
        val draft = currentChatDraft()
        val pending = pendingTranscription?.takeIf { it.clipKey == matched?.clipKey }
        val turn = (pending?.action as? AfterTranscription.Question)?.turn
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
            partJump = partJump,
            effectiveSubtitles = subtitles,
            effectiveSecondary = secondary,
            secondaryLang = secondaryLang ?: matched?.secondaryLang,
            languageView = languageView?.takeIf {
                languageInput == (matched?.clip?.selectedSubtitleLang to settings.readerBilingualTargetLang)
            },
            showTranslatedSubtitles = showTranslatedSubtitles,
            effectiveOverview = effectiveOverview(matched),
            activeTasks = taskLedger.activeTasks,
            activeChatTask = chatStream.value,
            subtitleProgress = subtitleProgress,
            subtitleFraction = subtitleFraction,
            asrPreview = asrPreview,
            subtitleError = subtitleError,
            translationError = translationError,
            overviewError = overviewError,
            overviewCostGuardMessage = overviewCostGuardMessage,
            pendingTranscription = pending,
            resumeTranscription = resumeTranscription?.takeIf { it.clipKey == matched?.clipKey && it.progress == matched.asrRecovery },
            aiProviderConfigured = aiProviderConfigured ?: true,
            aiModelChoices = aiModelChoices,
            openAtOverview = openAtOverview,
            conversationReady = chat.isLoaded(session.conversationId) && (pending == null || turn != null),
            chatMessages = turn?.messages ?: chat.messages,
            danmakuDigest = chat.conversation
                ?.takeIf { it.contextKey == matched?.clipKey && it.id == session.conversationId }
                ?.rawExtraJson?.optJSONObject("danmakuDigest")
                ?: matched?.clip?.rawClipJson?.optJSONObject("danmakuDigest"),
            conversations = conversations,
            conversationsLoading = conversationsLoading,
            currentChatDraft = if (turn?.clearDraft == true && draft == turn.draft) draft.cleared() else draft,
            chatError = chat.errorFor(draft),
            chatCostGuardMessage = chat.costGuard,
            generatingContactSheetMode = generatingContactSheetMode,
            highlights = highlights,
            activeConversationJson = activeConversationJson
        )
    }
}
