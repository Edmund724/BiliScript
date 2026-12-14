package com.biliscript.android.ui.reader

import androidx.compose.runtime.Immutable
import com.biliscript.android.export.NoteTemplateRenderer
import com.biliscript.android.model.ActiveTaskItem
import com.biliscript.android.model.AsrPreviewSnapshot
import com.biliscript.android.model.ChatConversationRecord
import com.biliscript.android.model.ChatMessageRecord
import com.biliscript.android.model.ChatQuoteAttachment
import com.biliscript.android.model.ChatSearchSourceItem
import com.biliscript.android.model.ChatToolStep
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
import com.biliscript.android.ui.chat.expandSlashSkillPrompt
import com.biliscript.android.ui.chat.resolveModelChoices
import com.biliscript.android.ui.chat.toMeta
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
import org.json.JSONArray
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
    val overviewStreamingText: String = "",
    val overviewStreamingProgress: String = "",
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
    val chatStreamingText: String = "",
    val chatStreamingThinking: String = "",
    val chatStreamingProgress: String = "",
    val chatStreamingToolSteps: List<ChatToolStep> = emptyList(),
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

    private var overviewStreamingText: String = ""
    private var overviewStreamingProgress: String = ""
    private var overviewError: String? = null
    private var overviewCostGuardMessage: String? = null
    private var latestOverviewRequestId: String? = null
    private var latestOverviewForceRefresh: Boolean = false
    private var pendingOverviewAfterAsr: PendingOverviewRequest? = null

    private var aiProviderConfigured: Boolean? = null
    private var aiModelChoices: List<ChatModelChoice> = emptyList()
    private var autoOverviewAttemptedKeys: MutableSet<String> = initialAutoOverviewAttemptedKeys.toMutableSet()

    private var chatConversation: ChatConversationRecord? = null
    private var chatMessages: List<ChatMessageRecord> = emptyList()
    private var conversations: List<ConversationSummaryModel> = emptyList()
    private var conversationsLoading: Boolean = false
    private val chatDraftsByClip = mutableMapOf<String, ChatComposerDraft>()
    private var savedChatDraftText: String = initialSavedChatDraftText
    private var chatFocusNonce: Int = 0
    private var chatStreamingText: String = ""
    private var chatStreamingThinking: String = ""
    private var chatStreamingProgress: String = ""
    private var chatStreamingToolSteps: List<ChatToolStep> = emptyList()
    private var chatError: String? = null
    private var chatCostGuardMessage: String? = null
    private var latestChatRequestId: String? = null
    private var pendingChatTaskForCostRetry: JSONObject? = null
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
        } else if (nextSession.isNewConversation && !previousSession.isNewConversation) {
            chatError = null
            chatCostGuardMessage = null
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
                    chatConversation = null
                    chatMessages = emptyList()
                    activeConversationJson = ""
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
        val current = currentMatchedSnapshot() ?: return
        if (strategy == settings.subtitleSegmentationStrategy) return
        val previousStrategy = settings.subtitleSegmentationStrategy
        val shouldRetranslate = effectiveBilingualEnabled(current)
        appliedSegmentationStrategy = strategy
        scope.launch {
            val saved = store.updateSettings(
                JSONObject().put("subtitleSegmentationStrategy", strategy)
            )
            if (saved.isFailure) {
                appliedSegmentationStrategy = previousStrategy
                return@launch
            }
            val latest = currentMatchedSnapshot() ?: current
            if (effectiveSubtitles(latest).isNotEmpty() || latest.clip.selectedSubtitleId != null) {
                val retranslateTarget = if (shouldRetranslate) {
                    resolveEffectiveTargetLanguage(
                        latest.clip.selectedSubtitleLang,
                        settings.readerBilingualTargetLang
                    )
                } else {
                    null
                }
                reloadSubtitlesTrack(latest.clipKey, latest.clip.selectedSubtitleId, retranslateTarget)
            }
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
        overviewStreamingProgress = ""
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

    fun updateChatDraft(next: ChatComposerDraft) {
        chatDraftsByClip[activeDraftClipKey()] = next
        savedChatDraftText = next.text
        publishState()
    }

    fun sendChatMessage(quickPromptOverride: String? = null) {
        val clipKey = currentMatchedSnapshot()?.clipKey ?: return
        val draft = currentChatDraft()
        val rawInput = (quickPromptOverride ?: draft.text).trim()
        val attachedQuote = if (quickPromptOverride == null) draft.quote else null
        val attachedImages = if (quickPromptOverride == null) draft.images else emptyList()
        val attachedFiles = if (quickPromptOverride == null) draft.attachments else emptyList()
        val selectedSkill = if (quickPromptOverride == null) draft.selectedSlashSkill else null
        if (rawInput.isEmpty() && attachedQuote == null && attachedImages.isEmpty() && attachedFiles.isEmpty() && selectedSkill == null) {
            return
        }

        val expandedBody = when {
            selectedSkill != null -> expandSlashSkillPrompt(selectedSkill, rawInput)
            rawInput.isNotEmpty() -> rawInput
            attachedQuote != null -> "请结合视频内容解析这段引用内容。"
            else -> "请结合视频内容分析我附加的文件或图片。"
        }
        val outgoingPrompt = if (attachedQuote != null) {
            attachedQuote.toPromptPrefix() + expandedBody
        } else {
            expandedBody
        }

        val convId = session.conversationId.ifBlank { "conv-${UUID.randomUUID()}" }
        val userRecord = ChatMessageRecord(
            id = ChatMessageRecord.newId("user"),
            role = "user",
            content = outgoingPrompt,
            userInput = rawInput.takeIf { it.isNotEmpty() },
            images = attachedImages,
            attachments = attachedFiles,
            slashSkill = selectedSkill?.toMeta(),
            quote = attachedQuote
        )
        val nextMessages = chatMessages + userRecord
        chatMessages = nextMessages
        chatConversation = buildConversationRecordForSave(convId, clipKey, nextMessages)
        if (quickPromptOverride == null) {
            chatDraftsByClip[activeDraftClipKey()] = draft.copy(
                text = "",
                quote = null,
                images = emptyList(),
                attachments = emptyList(),
                selectedSlashSkill = null
            )
            savedChatDraftText = ""
        }
        dispatchChatTask(
            clipKey = clipKey,
            convId = convId,
            messagesToSend = nextMessages,
            providerId = draft.overrideProviderId,
            model = draft.overrideModel,
            thinkingLevel = draft.overrideThinkingLevel,
            costConfirmed = false
        )
    }

    fun editAndResendChatMessage(target: ChatMessageRecord, newUserText: String) {
        val clipKey = currentMatchedSnapshot()?.clipKey ?: return
        val targetIndex = chatMessages.indexOfFirst { it.id == target.id }
        if (targetIndex < 0) return
        val trimmed = newUserText.trim()
        if (trimmed.isEmpty() && target.images.isEmpty() && target.attachments.isEmpty() && target.slashSkill == null) {
            return
        }
        val matchedSkill = target.slashSkill?.let { meta ->
            settings.slashSkills.firstOrNull { it.id == meta.id || it.command == meta.command }
        }
        val expandedBody = when {
            matchedSkill != null -> expandSlashSkillPrompt(matchedSkill, trimmed)
            trimmed.isNotEmpty() -> trimmed
            else -> "请结合视频内容分析我附加的文件或图片。"
        }
        val outgoingPrompt = if (target.quote != null) {
            target.quote.toPromptPrefix() + expandedBody
        } else {
            expandedBody
        }
        val editedUser = target.copy(
            content = outgoingPrompt,
            userInput = trimmed.takeIf { it.isNotEmpty() }
        )
        val truncated = chatMessages.take(targetIndex) + editedUser
        val convId = session.conversationId.ifBlank { "conv-${UUID.randomUUID()}" }
        val updatedConv = buildConversationRecordForSave(convId, clipKey, truncated)
        chatMessages = truncated
        chatConversation = updatedConv
        publishState()
        val draft = currentChatDraft()
        scope.launch {
            store.saveConversation(updatedConv.toJson())
            if (currentMatchedSnapshot()?.clipKey != clipKey || session.isNewConversation) return@launch
            dispatchChatTask(
                clipKey = clipKey,
                convId = convId,
                messagesToSend = truncated,
                providerId = draft.overrideProviderId,
                model = draft.overrideModel,
                thinkingLevel = draft.overrideThinkingLevel,
                costConfirmed = false
            )
        }
    }

    fun regenerateAssistantMessage(target: ChatMessageRecord) {
        val clipKey = currentMatchedSnapshot()?.clipKey ?: return
        val targetIndex = chatMessages.indexOfFirst { it.id == target.id }
        val searchEnd = if (targetIndex >= 0) targetIndex else chatMessages.size
        val userIndex = (searchEnd - 1 downTo 0).firstOrNull { chatMessages[it].role == "user" } ?: return
        val truncated = chatMessages.take(userIndex + 1)
        val convId = session.conversationId.ifBlank { "conv-${UUID.randomUUID()}" }
        val updatedConv = buildConversationRecordForSave(convId, clipKey, truncated)
        chatMessages = truncated
        chatConversation = updatedConv
        publishState()
        val draft = currentChatDraft()
        scope.launch {
            store.saveConversation(updatedConv.toJson())
            if (currentMatchedSnapshot()?.clipKey != clipKey || session.isNewConversation) return@launch
            dispatchChatTask(
                clipKey = clipKey,
                convId = convId,
                messagesToSend = truncated,
                providerId = draft.overrideProviderId,
                model = draft.overrideModel,
                thinkingLevel = draft.overrideThinkingLevel,
                costConfirmed = false
            )
        }
    }

    fun confirmChatCostGuard() {
        val pending = pendingChatTaskForCostRetry ?: return
        chatCostGuardMessage = null
        chatError = null
        val clipKey = pending.optString("clipKey").ifBlank { currentMatchedSnapshot()?.clipKey.orEmpty() }
        val convId = pending.optString("conversationId").ifBlank { session.conversationId }
        if (clipKey.isBlank() || convId.isBlank()) {
            publishState()
            return
        }
        val retryMessages = ChatMessageRecord.listFromJsonArray(pending.optJSONArray("messages"))
            .ifEmpty { chatMessages }
        dispatchChatTask(
            clipKey = clipKey,
            convId = convId,
            messagesToSend = retryMessages,
            providerId = pending.optString("providerId").takeIf { it.isNotBlank() },
            model = pending.optString("model").takeIf { it.isNotBlank() },
            thinkingLevel = pending.optString("thinkingLevel").takeIf { it.isNotBlank() },
            costConfirmed = true
        )
    }

    fun dismissChatCostGuard() {
        chatCostGuardMessage = null
        pendingChatTaskForCostRetry = null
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
        session = session.copy(
            activeTab = READER_TAB_CHAT,
            conversationId = conversationId,
            isNewConversation = false
        )
        ensureConversationLoaded()
        publishState()
    }

    fun startNewConversation(switchToChatTab: Boolean = false) {
        session = session.copy(
            activeTab = if (switchToChatTab) READER_TAB_CHAT else session.activeTab,
            conversationId = "",
            isNewConversation = true
        )
        chatConversation = null
        chatMessages = emptyList()
        chatError = null
        chatCostGuardMessage = null
        activeConversationJson = ""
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
                chatConversation = null
                chatMessages = emptyList()
                activeConversationJson = ""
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
        scope.launch {
            store.saveHighlights(clipKey, updated)
        }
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

        val current = currentMatchedSnapshot() ?: return
        val nextStrategy = currentSettings.subtitleSegmentationStrategy
        val previousStrategy = appliedSegmentationStrategy
        appliedSegmentationStrategy = nextStrategy
        if (previousStrategy != null &&
            previousStrategy != nextStrategy &&
            activeTasks.none { it.kind == "asr" || it.kind == "translation" } &&
            (effectiveSubtitles(current).isNotEmpty() || current.clip.selectedSubtitleId != null)
        ) {
            // Respect per-clip bilingualVisibleOverride (including explicit false) over global setting,
            // while avoiding races with optimistic settings before saveSettings invalidates secondary cues.
            val shouldRetranslate = bilingualVisibleOverride ?: currentSettings.bilingualSubtitles
            val retranslateTarget = if (shouldRetranslate) {
                resolveEffectiveTargetLanguage(
                    current.clip.selectedSubtitleLang,
                    currentSettings.readerBilingualTargetLang
                )
            } else {
                null
            }
            reloadSubtitlesTrack(current.clipKey, current.clip.selectedSubtitleId, retranslateTarget)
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
                chatConversation = null
                chatMessages = emptyList()
                activeConversationJson = ""
                publishState()
            } else {
                val convResult = store.loadConversation(targetConvId)
                if (currentMatchedSnapshot()?.clipKey != current.clipKey) return@launch
                convResult.onSuccess { json ->
                    val record = json?.let(ChatConversationRecord::fromJson)
                    chatConversation = record
                    chatMessages = record?.messages.orEmpty()
                    activeConversationJson = json?.toString().orEmpty()
                    publishState()
                }
            }
            val listResult = store.listConversations()
            if (currentMatchedSnapshot()?.clipKey != current.clipKey) return@launch
            listResult.onSuccess { list ->
                conversations = list
                publishState()
            }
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
                    latestChatRequestId = chatTask.requestId
                    chatStreamingText = chatTask.partialText
                    chatStreamingThinking = chatTask.partialThinking
                    chatStreamingProgress = chatTask.progress
                    chatStreamingToolSteps = chatTask.partialToolSteps
                }
                val ovTask = event.snapshot.activeTasks.firstOrNull { it.kind == "overview" }
                if (ovTask != null) {
                    overviewStreamingText = ovTask.partialText
                    overviewStreamingProgress = ovTask.progress
                }
            }
            is ReaderUiEvent.Progress -> {
                val task = activeTasks.firstOrNull { it.requestId == event.requestId }
                when {
                    task?.kind == "overview" -> overviewStreamingProgress = event.message
                    task?.kind == "chat" -> chatStreamingProgress = event.message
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
            is ReaderUiEvent.OverviewDelta -> {
                overviewStreamingText += event.text
            }
            is ReaderUiEvent.OverviewReady -> {
                liveOverview = event.analysis
                overviewStreamingText = ""
                overviewStreamingProgress = ""
                overviewError = null
                overviewCostGuardMessage = null
                activeTasks = activeTasks.filterNot { it.requestId == event.requestId || it.kind == "overview" }
            }
            is ReaderUiEvent.ChatStream -> {
                when (event.eventType) {
                    "reasoning" -> {
                        chatStreamingProgress = "正在思考"
                        chatStreamingThinking += event.data
                    }
                    "token" -> {
                        chatStreamingProgress = "正在生成内容"
                        chatStreamingText += event.data
                    }
                    "tool-call" -> {
                        val toolName = event.toolName ?: "web_search"
                        val query = event.toolQuery?.takeIf { it.isNotBlank() }
                        val label = query?.let { "正在检索：$it" } ?: "正在查询资料"
                        chatStreamingProgress = label
                        chatStreamingToolSteps = upsertLiveToolStep(
                            existing = chatStreamingToolSteps,
                            id = event.toolId,
                            name = toolName,
                            query = query,
                            status = event.toolStatus ?: "searching",
                            sources = emptyList()
                        )
                    }
                    "tool-result" -> {
                        val toolName = event.toolName ?: "web_search"
                        val query = event.toolQuery?.takeIf { it.isNotBlank() }
                        val status = event.toolStatus ?: "done"
                        chatStreamingProgress = when {
                            status == "done" && event.toolSources.isNotEmpty() -> "已检索 ${event.toolSources.size} 条资料"
                            status == "failed" -> "资料检索失败"
                            else -> "正在整理资料"
                        }
                        chatStreamingToolSteps = upsertLiveToolStep(
                            existing = chatStreamingToolSteps,
                            id = event.toolId,
                            name = toolName,
                            query = query,
                            status = status,
                            sources = event.toolSources
                        )
                    }
                    "notice" -> {
                        if (event.data.isNotBlank()) {
                            chatStreamingProgress = event.data
                        }
                    }
                    "stream-reset" -> {
                        chatStreamingThinking = ""
                        chatStreamingText = ""
                    }
                    "done" -> {
                        chatStreamingText = ""
                        chatStreamingThinking = ""
                        chatStreamingProgress = ""
                        chatStreamingToolSteps = emptyList()
                        chatError = null
                        chatCostGuardMessage = null
                        pendingChatTaskForCostRetry = null
                        activeTasks = activeTasks.filterNot { it.requestId == event.requestId || it.kind == "chat" }
                        val convId = event.conversationId.ifBlank { session.conversationId }
                        if (convId.isNotBlank()) {
                            session = session.copy(conversationId = convId, isNewConversation = false)
                            lastConversationLoadKey = Triple(clipKey, convId, false)
                            publishState()
                            store.loadConversation(convId).onSuccess { json ->
                                val record = json?.let(ChatConversationRecord::fromJson)
                                chatConversation = record
                                chatMessages = record?.messages.orEmpty()
                                activeConversationJson = json?.toString().orEmpty()
                            }
                            store.listConversations().onSuccess { list ->
                                conversations = list
                            }
                        }
                    }
                }
            }
            is ReaderUiEvent.Cancelled -> {
                val cancelledTask = activeTasks.firstOrNull { it.requestId == event.requestId }
                activeTasks = activeTasks.filterNot { it.requestId == event.requestId }
                val isOverviewCancelled = cancelledTask?.kind == "overview" ||
                    event.requestId == latestOverviewRequestId ||
                    event.requestId.startsWith("overview-")
                when {
                    isOverviewCancelled -> {
                        overviewStreamingText = ""
                        overviewStreamingProgress = ""
                    }
                    cancelledTask?.kind == "chat" || event.requestId == latestChatRequestId || event.requestId.startsWith("chat-") -> {
                        chatStreamingText = ""
                        chatStreamingThinking = ""
                        chatStreamingProgress = ""
                        chatStreamingToolSteps = emptyList()
                        val convId = cancelledTask?.conversationId ?: session.conversationId
                        if (convId.isNotBlank()) {
                            publishState()
                            store.loadConversation(convId).onSuccess { json ->
                                val record = json?.let(ChatConversationRecord::fromJson)
                                chatConversation = record
                                chatMessages = record?.messages.orEmpty()
                                activeConversationJson = json?.toString().orEmpty()
                            }
                        }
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
                                overviewStreamingProgress = ""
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
                        overviewStreamingText = ""
                        overviewStreamingProgress = ""
                        if (event.isCostGuardError) {
                            overviewCostGuardMessage = event.error
                            overviewError = null
                        } else {
                            overviewError = event.error
                        }
                    }
                    failedTask?.kind == "chat" || event.requestId == latestChatRequestId || event.requestId.startsWith("chat-") -> {
                        chatStreamingText = ""
                        chatStreamingThinking = ""
                        chatStreamingProgress = ""
                        chatStreamingToolSteps = emptyList()
                        if (event.isCostGuardError) {
                            chatCostGuardMessage = event.error
                            chatError = null
                        } else {
                            chatError = event.error
                        }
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
        overviewStreamingText = ""
        overviewStreamingProgress = "正在启动概览生成..."
        latestOverviewForceRefresh = forceRefresh
        val requestId = "overview-${UUID.randomUUID()}"
        latestOverviewRequestId = requestId
        val task = ActiveTaskItem(requestId = requestId, kind = "overview", progress = overviewStreamingProgress)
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
                    overviewStreamingProgress = ""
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

    private fun buildConversationRecordForSave(
        convId: String,
        clipKey: String,
        messagesToSave: List<ChatMessageRecord>
    ): ChatConversationRecord {
        val now = System.currentTimeMillis()
        val existing = chatConversation?.takeIf { it.id == convId }
        val clip = currentMatchedSnapshot()?.clip
        val fallbackTitle = messagesToSave.firstOrNull { it.role == "user" }
            ?.displayUserText()
            ?.take(48)
            ?.ifBlank { "新对话" }
            ?: "新对话"
        return ChatConversationRecord(
            id = convId,
            title = existing?.title?.takeIf { it.isNotBlank() } ?: fallbackTitle,
            contextKey = clipKey,
            contextTitle = existing?.contextTitle?.takeIf { it.isNotBlank() } ?: clip?.title.orEmpty(),
            contextUrl = existing?.contextUrl?.takeIf { it.isNotBlank() } ?: clip?.url.orEmpty(),
            createdAt = existing?.createdAt ?: now,
            updatedAt = now,
            messages = messagesToSave,
            rawConversationJson = existing?.rawConversationJson
        )
    }

    private fun dispatchChatTask(
        clipKey: String,
        convId: String,
        messagesToSend: List<ChatMessageRecord>,
        providerId: String?,
        model: String?,
        thinkingLevel: String?,
        costConfirmed: Boolean
    ) {
        onRequestNotificationPermission()
        chatError = null
        chatCostGuardMessage = null
        chatStreamingText = ""
        chatStreamingThinking = ""
        chatStreamingProgress = "正在思考"
        chatStreamingToolSteps = emptyList()
        val requestId = "chat-${UUID.randomUUID()}"
        latestChatRequestId = requestId
        session = session.copy(conversationId = convId, isNewConversation = false)
        lastConversationLoadKey = Triple(clipKey, convId, false)
        val payloadMessages = JSONArray().apply {
            messagesToSend.forEach { put(it.toJson()) }
        }
        val taskJson = JSONObject()
            .put("clipKey", clipKey)
            .put("kind", "chat")
            .put("requestId", requestId)
            .put("conversationId", convId)
            .put("messages", payloadMessages)
            .apply {
                if (!providerId.isNullOrBlank()) put("providerId", providerId)
                if (!model.isNullOrBlank()) put("model", model)
                if (!thinkingLevel.isNullOrBlank()) put("thinkingLevel", thinkingLevel)
                if (costConfirmed) put("costConfirmed", true)
            }
        pendingChatTaskForCostRetry = JSONObject(taskJson.toString())
        val task = ActiveTaskItem(
            requestId = requestId,
            kind = "chat",
            progress = chatStreamingProgress,
            conversationId = convId
        )
        activeTasks = activeTasks.filterNot { it.kind == "chat" } + task
        publishState()
        scope.launch {
            store.startTask(taskJson).onFailure { error ->
                if (error is CancellationException) throw error
                if (currentMatchedSnapshot()?.clipKey == clipKey && latestChatRequestId == requestId) {
                    activeTasks = activeTasks.filterNot { it.requestId == requestId }
                    chatStreamingProgress = ""
                    chatStreamingToolSteps = emptyList()
                    val msg = error.message?.takeIf { it.isNotBlank() }
                        ?: "无法发送对话请求，请在设置中检查 AI 平台配置。"
                    if (msg.startsWith("费用确认：")) {
                        chatCostGuardMessage = msg
                    } else {
                        chatError = msg
                    }
                    publishState()
                }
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

        overviewStreamingText = ""
        overviewStreamingProgress = ""
        overviewError = null
        overviewCostGuardMessage = null
        latestOverviewRequestId = null
        latestOverviewForceRefresh = false
        pendingOverviewAfterAsr = null

        chatConversation = null
        chatMessages = emptyList()
        conversations = emptyList()
        conversationsLoading = false
        savedChatDraftText = ""
        chatStreamingText = ""
        chatStreamingThinking = ""
        chatStreamingProgress = ""
        chatStreamingToolSteps = emptyList()
        chatError = null
        chatCostGuardMessage = null
        latestChatRequestId = null
        pendingChatTaskForCostRetry = null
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
            overviewStreamingText = overviewStreamingText,
            overviewStreamingProgress = overviewStreamingProgress,
            overviewError = overviewError,
            overviewCostGuardMessage = overviewCostGuardMessage,
            chainingAsrForOverview = pendingOverviewAfterAsr?.clipKey == matched?.clipKey && matched != null,
            aiProviderConfigured = aiProviderConfigured ?: true,
            aiModelChoices = aiModelChoices,
            chatMessages = chatMessages,
            conversations = conversations,
            conversationsLoading = conversationsLoading,
            activeConversationTitle = conversations.firstOrNull { it.id == session.conversationId }?.title.orEmpty(),
            currentChatDraft = currentChatDraft(),
            chatFocusNonce = chatFocusNonce,
            chatStreamingText = chatStreamingText,
            chatStreamingThinking = chatStreamingThinking,
            chatStreamingProgress = chatStreamingProgress,
            chatStreamingToolSteps = chatStreamingToolSteps,
            chatError = chatError,
            chatCostGuardMessage = chatCostGuardMessage,
            noteDraft = noteDraft,
            noteSaving = noteSaving,
            noteSavedNotice = noteSavedNotice,
            highlights = highlights,
            activeConversationJson = activeConversationJson,
            autoOverviewAttemptedKeys = autoOverviewAttemptedKeys.toSet()
        )
    }
}

private fun upsertLiveToolStep(
    existing: List<ChatToolStep>,
    id: String?,
    name: String,
    query: String?,
    status: String,
    sources: List<ChatSearchSourceItem>
): List<ChatToolStep> {
    val idx = existing.indexOfFirst { step ->
        if (!id.isNullOrBlank() && step.id == id) {
            true
        } else {
            step.name == name && step.query == query && step.status == "searching"
        }
    }
    return if (idx >= 0) {
        val current = existing[idx]
        val updated = current.copy(
            status = status,
            query = query ?: current.query,
            sources = if (sources.isNotEmpty()) sources else current.sources
        )
        existing.toMutableList().apply { set(idx, updated) }
    } else {
        existing + ChatToolStep(
            id = id?.takeIf { it.isNotBlank() } ?: "live_tool_${existing.size}_$name",
            name = name,
            query = query,
            status = status,
            sources = sources
        )
    }
}
