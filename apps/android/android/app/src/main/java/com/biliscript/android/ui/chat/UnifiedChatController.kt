package com.biliscript.android.ui.chat

import androidx.compose.runtime.Immutable
import com.biliscript.android.export.NoteTemplateRenderer
import com.biliscript.android.model.ActiveTaskItem
import com.biliscript.android.model.ChatConversationRecord
import com.biliscript.android.model.ChatMessageRecord
import com.biliscript.android.model.ChatQuoteAttachment
import com.biliscript.android.model.ChatToolStep
import com.biliscript.android.model.ConversationSummaryModel
import com.biliscript.android.model.GENERAL_CHAT_CONTEXT_KEY
import com.biliscript.android.model.MobileSettings
import com.biliscript.android.model.ProviderFamily
import com.biliscript.android.model.ReaderSnapshotModel
import com.biliscript.android.model.ReaderUiEvent
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.reader.snapshotMatchesTarget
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

private val BVID_PATTERN = Regex("""BV[0-9A-Za-z]{10}""")
private const val NOTE_SAVED_NOTICE_DURATION_MS = 2000L

@Immutable
internal data class UnifiedChatUiState(
    val contextKey: String = GENERAL_CHAT_CONTEXT_KEY,
    val isVideoContext: Boolean = false,
    val videoInput: String = "",
    val videoSnapshot: ReaderSnapshotModel? = null,
    val loadingVideo: Boolean = false,
    val videoLoadError: String? = null,
    val settings: MobileSettings = MobileSettings(),
    val aiModelChoices: List<ChatModelChoice> = emptyList(),
    val activeConversationId: String = "",
    val activeConversationTitle: String = "",
    val isNewConversation: Boolean = true,
    val messages: List<ChatMessageRecord> = emptyList(),
    val allConversations: List<ConversationSummaryModel> = emptyList(),
    val conversationsLoading: Boolean = false,
    val conversationSearchQuery: String = "",
    val currentDraft: ChatComposerDraft = ChatComposerDraft(),
    val activeChatTask: ActiveTaskItem? = null,
    val errorMessage: String? = null,
    val costGuardMessage: String? = null,
    val noteSavedNotice: String? = null
)

internal class UnifiedChatController(
    private val store: ReaderStore,
    parentScope: CoroutineScope,
    private val navigationMutex: Mutex? = null,
    private val onRequestNotificationPermission: () -> Unit = {}
) {
    private val scope = CoroutineScope(
        parentScope.coroutineContext + SupervisorJob(parentScope.coroutineContext[Job])
    )

    private var contextKey: String = GENERAL_CHAT_CONTEXT_KEY
    private var isVideoContext: Boolean = false
    private var videoInput: String = ""
    private var videoSnapshot: ReaderSnapshotModel? = null
    private var loadingVideo: Boolean = false
    private var videoLoadError: String? = null
    private var currentNoteDraft: String = ""

    private var settings: MobileSettings = store.settings.value
    private var aiModelChoices: List<ChatModelChoice> = emptyList()
    private var lastAiProviderQueryKey: Triple<Boolean, String, String>? = null

    private var activeConversationId: String = ""
    private var isNewConversation: Boolean = true
    private var allConversations: List<ConversationSummaryModel> = emptyList()
    private var conversationsLoading: Boolean = false
    private var conversationSearchQuery: String = ""

    private val draftsByContext = mutableMapOf<String, ChatComposerDraft>()
    private val pendingQuotesByClip = mutableMapOf<String, ChatQuoteAttachment>()

    private val chat = ChatSessionEngine(
        store, scope,
        isCurrent = { key, id -> contextKey == key && activeConversationId == id && !isNewConversation },
        onStarted = { key, task ->
            onRequestNotificationPermission()
            ensureContextEventSubscription(key)
            activeConversationId = task.conversationId.orEmpty()
            isNewConversation = false
        },
        publish = ::publishState,
        prepareContext = ::prepareChatContext
    )
    val chatStream = chat.preview.state
    private var noteSavedNotice: String? = null

    private var openVideoJob: Job? = null
    private var subtitlePreloadJob: Job? = null
    private var conversationLoadJob: Job? = null
    private var conversationsRefreshJob: Job? = null
    private var contextEventsJob: Job? = null
    private var aiProviderLoadJob: Job? = null
    private var noteNoticeClearJob: Job? = null

    private var subscribedContextKey: String? = null
    private var lastPreloadedSubtitleKey: Pair<String, String?>? = null
    private var videoOpenGeneration: Long = 0L

    private val _state = MutableStateFlow(buildUiState())
    val state: StateFlow<UnifiedChatUiState> = _state.asStateFlow()

    init {
        if (!store.settingsLoaded.value) {
            scope.launch {
                store.refreshSettings()
            }
        }
        lastAiProviderQueryKey = Triple(
            store.settingsLoaded.value,
            settings.defaultModel,
            settings.defaultAiModel
        )
        loadAiModelChoices()
        scope.launch {
            combine(store.snapshot, store.settingsLoaded, store.settings) { snap, loaded, currentSettings ->
                Triple(snap, loaded, currentSettings)
            }.collect { (snap, loaded, currentSettings) ->
                settings = currentSettings
                if (isVideoContext && snap != null && snapshotMatchesTarget(snap, videoInput, contextKey)) {
                    videoSnapshot = snap
                    currentNoteDraft = snap.noteDraft
                }
                val providerKey = Triple(loaded, currentSettings.defaultModel, currentSettings.defaultAiModel)
                if (lastAiProviderQueryKey != providerKey) {
                    lastAiProviderQueryKey = providerKey
                    loadAiModelChoices()
                }
                publishState()
            }
        }
        refreshAllConversations()
        val initialGeneralPreview = store.activeChatPreview(GENERAL_CHAT_CONTEXT_KEY)
        if (initialGeneralPreview != null) {
            chat.preview.replace(initialGeneralPreview)
            val convId = initialGeneralPreview.conversationId.orEmpty()
            if (convId.isNotBlank()) {
                activeConversationId = convId
                isNewConversation = false
                loadConversationForContext(GENERAL_CHAT_CONTEXT_KEY, convId)
            }
        }
        ensureContextEventSubscription(GENERAL_CHAT_CONTEXT_KEY)
        publishState()
    }

    fun close() {
        scope.cancel()
    }

    fun openVideoForChat(
        input: String,
        clipKey: String = "",
        preferredConversationId: String = "",
        isNewConversation: Boolean = false
    ) {
        val targetInput = input.trim()
        val targetClipKey = clipKey.trim()
        val preferredId = preferredConversationId.trim()
        if (targetInput.isBlank() && targetClipKey.isBlank()) return

        val generation = ++videoOpenGeneration
        openVideoJob?.cancel()
        subtitlePreloadJob?.cancel()
        conversationLoadJob?.cancel()

        val alreadySameVideo = isVideoContext &&
            videoSnapshot != null &&
            snapshotMatchesTarget(videoSnapshot, targetInput, targetClipKey)

        if (alreadySameVideo) {
            val currentSnap = videoSnapshot!!
            val resolvedKey = currentSnap.clipKey
            applyPendingQuoteForClip(resolvedKey)
            ensureContextEventSubscription(resolvedKey)
            preloadSubtitlesIfNeeded(currentSnap)
            when {
                isNewConversation -> {
                    activeConversationId = ""
                    this.isNewConversation = true
                    chat.reset()
                    publishState()
                }
                preferredId.isNotBlank() -> {
                    if (activeConversationId != preferredId || chat.messages.isEmpty()) {
                        activeConversationId = preferredId
                        this.isNewConversation = false
                        chat.reset()
                        syncActiveChatPreviewForContext(resolvedKey, preferredId)
                        publishState()
                        loadConversationForContext(resolvedKey, preferredId)
                    } else {
                        publishState()
                    }
                }
                else -> {
                    val activePreview = store.activeChatPreview(resolvedKey)
                    if (activePreview != null) {
                        chat.preview.replace(activePreview)
                        val taskConvId = activePreview.conversationId.orEmpty()
                        if (taskConvId.isNotBlank() && activeConversationId != taskConvId) {
                            activeConversationId = taskConvId
                            this.isNewConversation = false
                            publishState()
                            loadConversationForContext(resolvedKey, taskConvId)
                            return
                        }
                    }
                    if (activeConversationId.isBlank()) {
                        resolveLatestVideoConversation(resolvedKey, currentSnap.conversationId.orEmpty(), generation)
                    } else {
                        publishState()
                    }
                }
            }
            return
        }

        contextEventsJob?.cancel()
        subscribedContextKey = null
        lastPreloadedSubtitleKey = null

        isVideoContext = true
        videoInput = targetInput
        contextKey = targetClipKey
        videoSnapshot = null
        currentNoteDraft = ""
        videoLoadError = null
        activeConversationId = if (isNewConversation) "" else preferredId
        this.isNewConversation = isNewConversation || preferredId.isBlank()
        chat.reset()
        noteSavedNotice = null

        val cachedSnapshot = store.snapshot.value?.takeIf {
            snapshotMatchesTarget(it, targetInput, targetClipKey)
        }
        if (cachedSnapshot != null) {
            loadingVideo = false
            applyOpenedVideoSnapshot(
                opened = cachedSnapshot,
                fallbackInput = targetInput,
                preferredConversationId = preferredId,
                forceNewConversation = isNewConversation,
                generation = generation
            )
            return
        }

        loadingVideo = true
        publishState()

        openVideoJob = scope.launch {
            suspend fun performOpen() {
                val latestStoreSnap = store.snapshot.value?.takeIf {
                    snapshotMatchesTarget(it, targetInput, targetClipKey)
                }
                if (latestStoreSnap != null) {
                    if (generation != videoOpenGeneration) return
                    applyOpenedVideoSnapshot(
                        opened = latestStoreSnap,
                        fallbackInput = targetInput,
                        preferredConversationId = preferredId,
                        forceNewConversation = isNewConversation,
                        generation = generation
                    )
                    return
                }
                val openArg = targetInput.ifBlank { targetClipKey }
                if (openArg.isBlank()) {
                    if (generation != videoOpenGeneration) return
                    loadingVideo = false
                    videoLoadError = "缺少视频链接或标识。"
                    publishState()
                    return
                }
                val result = store.openVideo(openArg)
                if (generation != videoOpenGeneration) return
                result.onSuccess { opened ->
                    applyOpenedVideoSnapshot(
                        opened = opened,
                        fallbackInput = targetInput,
                        preferredConversationId = preferredId,
                        forceNewConversation = isNewConversation,
                        generation = generation
                    )
                }.onFailure { error ->
                    if (error is CancellationException) throw error
                    loadingVideo = false
                    videoLoadError = error.message?.takeIf { it.isNotBlank() }
                        ?: "视频信息加载失败，请检查网络或链接后重试。"
                    publishState()
                }
            }
            if (navigationMutex != null) {
                navigationMutex.withLock { performOpen() }
            } else {
                performOpen()
            }
        }
    }

    fun retryLoadVideo() {
        if (!isVideoContext) return
        val fallbackKey = contextKey.takeIf { it != GENERAL_CHAT_CONTEXT_KEY }.orEmpty()
        openVideoForChat(
            input = videoInput,
            clipKey = fallbackKey,
            preferredConversationId = activeConversationId,
            isNewConversation = isNewConversation
        )
    }

    fun startNewGeneralConversation() {
        videoOpenGeneration += 1L
        openVideoJob?.cancel()
        subtitlePreloadJob?.cancel()
        conversationLoadJob?.cancel()

        val switchingContext = contextKey != GENERAL_CHAT_CONTEXT_KEY
        contextKey = GENERAL_CHAT_CONTEXT_KEY
        isVideoContext = false
        videoInput = ""
        videoSnapshot = null
        loadingVideo = false
        videoLoadError = null
        currentNoteDraft = ""
        lastPreloadedSubtitleKey = null

        activeConversationId = ""
        isNewConversation = true
        chat.reset()
        noteSavedNotice = null

        if (switchingContext) {
            contextEventsJob?.cancel()
            subscribedContextKey = null
        }
        ensureContextEventSubscription(GENERAL_CHAT_CONTEXT_KEY)
        publishState()
    }

    fun startNewConversationInCurrentContext() {
        if (!isVideoContext || contextKey == GENERAL_CHAT_CONTEXT_KEY) {
            startNewGeneralConversation()
            return
        }
        conversationLoadJob?.cancel()
        activeConversationId = ""
        isNewConversation = true
        chat.reset()
        publishState()
    }

    fun openConversation(summary: ConversationSummaryModel) {
        val isGeneral = !summary.isVideoContext ||
            summary.contextKey == GENERAL_CHAT_CONTEXT_KEY ||
            summary.contextKey.isBlank()
        if (isGeneral) {
            videoOpenGeneration += 1L
            openVideoJob?.cancel()
            subtitlePreloadJob?.cancel()
            conversationLoadJob?.cancel()

            val switchingContext = contextKey != GENERAL_CHAT_CONTEXT_KEY
            contextKey = GENERAL_CHAT_CONTEXT_KEY
            isVideoContext = false
            videoInput = ""
            videoSnapshot = null
            loadingVideo = false
            videoLoadError = null
            currentNoteDraft = ""
            lastPreloadedSubtitleKey = null

            activeConversationId = summary.id
            isNewConversation = false
            chat.reset()
            noteSavedNotice = null

            if (switchingContext) {
                contextEventsJob?.cancel()
                subscribedContextKey = null
            }
            syncActiveChatPreviewForContext(GENERAL_CHAT_CONTEXT_KEY, summary.id)
            ensureContextEventSubscription(GENERAL_CHAT_CONTEXT_KEY)
            publishState()
            loadConversationForContext(GENERAL_CHAT_CONTEXT_KEY, summary.id)
        } else {
            val resolvedInput = resolveVideoInputFromSummary(summary)
            openVideoForChat(
                input = resolvedInput,
                clipKey = summary.contextKey,
                preferredConversationId = summary.id,
                isNewConversation = false
            )
        }
    }

    fun deleteConversation(summary: ConversationSummaryModel) {
        val targetContextKey = summary.contextKey.ifBlank { GENERAL_CHAT_CONTEXT_KEY }
        scope.launch {
            store.deleteConversation(summary.id, targetContextKey)
            allConversations = allConversations.filterNot { item ->
                item.id == summary.id &&
                    item.contextKey.ifBlank { GENERAL_CHAT_CONTEXT_KEY } == targetContextKey
            }
            if (activeConversationId == summary.id && contextKey == targetContextKey) {
                activeConversationId = ""
                isNewConversation = true
                chat.reset()
            }
            publishState()
            refreshAllConversations()
        }
    }

    fun refreshAllConversations() {
        conversationsRefreshJob?.cancel()
        conversationsRefreshJob = scope.launch {
            conversationsLoading = true
            publishState()
            store.listAllConversations("")
                .onSuccess { list ->
                    allConversations = list.sortedByDescending { it.updatedAtMs }
                }
            conversationsLoading = false
            publishState()
        }
    }

    fun updateConversationSearchQuery(query: String) {
        if (conversationSearchQuery == query) return
        conversationSearchQuery = query
        publishState()
    }

    fun applyExternalQuote(clipKey: String, quote: ChatQuoteAttachment) {
        val trimmedKey = clipKey.trim()
        if (trimmedKey.isBlank()) return
        if (isVideoContext && contextKey == trimmedKey) {
            val existing = draftsByContext[trimmedKey] ?: ChatComposerDraft()
            draftsByContext[trimmedKey] = existing.copy(quote = quote)
            publishState()
        } else {
            pendingQuotesByClip[trimmedKey] = quote
        }
    }

    fun selectThinkingLevel(level: String) = chat.selectThinkingLevel(level)

    fun updateDraft(next: ChatComposerDraft) {
        draftsByContext[activeDraftKey()] = next
        publishState()
    }

    fun saveMessageToNotes(markdown: String) {
        if (!isVideoContext) return
        val snapshot = videoSnapshot ?: return
        val clipKey = snapshot.clipKey.ifBlank { contextKey }
            .takeIf { it.isNotBlank() && it != GENERAL_CHAT_CONTEXT_KEY }
            ?: return
        val baseDraft = currentNoteDraft.ifEmpty { snapshot.noteDraft }
        val updated = NoteTemplateRenderer.appendMarkdownToNoteDraft(baseDraft, markdown)
        if (updated == baseDraft) return
        currentNoteDraft = updated
        scope.launch {
            store.saveNoteDraft(clipKey, updated)
                .onSuccess {
                    if (isVideoContext && contextKey == clipKey) {
                        showTransientNoteSavedNotice("已存入笔记")
                    }
                }
                .onFailure { error ->
                    if (error is CancellationException) throw error
                    if (isVideoContext && contextKey == clipKey) {
                        chat.error = error.message?.takeIf { it.isNotBlank() } ?: "存入笔记失败，请重试。"
                        publishState()
                    }
                }
        }
    }

    fun sendMessage(quickPromptOverride: String? = null) {
        val target = sendTarget() ?: return
        chat.send(target, currentDraft(), quickPromptOverride) { draftsByContext[activeDraftKey()] = it }
    }

    fun editAndResendMessage(target: ChatMessageRecord, newUserText: String) {
        chat.edit(sendTarget() ?: return, currentDraft(), target, newUserText, settings.slashSkills)
    }

    fun regenerateMessage(target: ChatMessageRecord) {
        chat.regenerate(sendTarget() ?: return, currentDraft(), target)
    }

    fun confirmCostGuard() = chat.confirmCostGuard()

    fun dismissCostGuard() {
        chat.dismissCostGuard()
        publishState()
    }

    fun cancelTask(requestId: String) {
        val targetKey = contextKey.takeIf { it.isNotBlank() } ?: return
        scope.launch {
            store.cancelTask(targetKey, requestId)
        }
    }

    private fun applyOpenedVideoSnapshot(
        opened: ReaderSnapshotModel,
        fallbackInput: String,
        preferredConversationId: String,
        forceNewConversation: Boolean,
        generation: Long
    ) {
        val clipKey = opened.clipKey
        isVideoContext = true
        contextKey = clipKey
        videoSnapshot = opened
        videoInput = opened.clip.url.ifBlank { fallbackInput.ifBlank { opened.clip.bvid } }
        loadingVideo = false
        videoLoadError = null
        currentNoteDraft = opened.noteDraft

        applyPendingQuoteForClip(clipKey)
        ensureContextEventSubscription(clipKey)
        preloadSubtitlesIfNeeded(opened)

        val preview = store.activeChatPreview(clipKey)
            ?: opened.activeTasks.firstOrNull { it.kind == "chat" }

        when {
            forceNewConversation -> {
                activeConversationId = ""
                isNewConversation = true
                chat.reset()
                publishState()
            }
            preferredConversationId.isNotBlank() -> {
                activeConversationId = preferredConversationId
                isNewConversation = false
                if (preview != null && (preview.conversationId.isNullOrBlank() || preview.conversationId == preferredConversationId)) {
                    chat.preview.replace(preview)
                } else {
                    chat.preview.replace(null)
                }
                publishState()
                loadConversationForContext(clipKey, preferredConversationId)
            }
            preview != null && !preview.conversationId.isNullOrBlank() -> {
                activeConversationId = preview.conversationId
                isNewConversation = false
                chat.preview.replace(preview)
                publishState()
                loadConversationForContext(clipKey, preview.conversationId)
            }
            else -> {
                chat.preview.replace(preview)
                publishState()
                resolveLatestVideoConversation(clipKey, opened.conversationId.orEmpty(), generation)
            }
        }
    }

    private fun resolveLatestVideoConversation(
        clipKey: String,
        snapshotFallbackConvId: String,
        generation: Long
    ) {
        conversationLoadJob?.cancel()
        conversationLoadJob = scope.launch {
            val listResult = store.listConversations(clipKey)
            if (generation != videoOpenGeneration || !isVideoContext || contextKey != clipKey) return@launch
            val latestId = listResult.getOrNull()?.firstOrNull()?.id?.takeIf { it.isNotBlank() }
                ?: snapshotFallbackConvId.takeIf { it.isNotBlank() }
            if (latestId == null) {
                activeConversationId = ""
                isNewConversation = true
                chat.conversation = null
                publishState()
                return@launch
            }
            activeConversationId = latestId
            isNewConversation = false
            publishState()
            val convResult = store.loadConversation(latestId, clipKey)
            if (generation != videoOpenGeneration || !isVideoContext || contextKey != clipKey || activeConversationId != latestId) {
                return@launch
            }
            convResult.onSuccess { json ->
                val record = json?.let(ChatConversationRecord::fromJson)
                chat.conversation = record
                if (record == null) {
                    activeConversationId = ""
                    isNewConversation = true
                }
                publishState()
            }
        }
    }

    private fun loadConversationForContext(targetContextKey: String, conversationId: String) {
        conversationLoadJob?.cancel()
        conversationLoadJob = scope.launch {
            val result = store.loadConversation(conversationId, targetContextKey)
            if (contextKey != targetContextKey || activeConversationId != conversationId) return@launch
            result.onSuccess { json ->
                chat.conversation = json?.let(ChatConversationRecord::fromJson)
                publishState()
            }
        }
    }

    private fun preloadSubtitlesIfNeeded(snapshot: ReaderSnapshotModel) {
        if (snapshot.clip.subtitleBody.isNotEmpty() || snapshot.clip.subtitleTracks.isEmpty()) return
        val key = snapshot.clipKey to snapshot.clip.selectedSubtitleId
        if (lastPreloadedSubtitleKey == key) return
        lastPreloadedSubtitleKey = key
        subtitlePreloadJob?.cancel()
        subtitlePreloadJob = scope.launch {
            if (store.snapshot.value?.clipKey != snapshot.clipKey) return@launch
            store.loadSubtitles(snapshot.clipKey, snapshot.clip.selectedSubtitleId)
        }
    }

    private fun ensureContextEventSubscription(targetContextKey: String) {
        if (targetContextKey.isBlank() || subscribedContextKey == targetContextKey) return
        subscribedContextKey = targetContextKey
        contextEventsJob?.cancel()
        contextEventsJob = scope.launch {
            store.subscribeClip(targetContextKey).collect { event ->
                handleContextEvent(targetContextKey, event)
            }
        }
    }

    private suspend fun handleContextEvent(eventContextKey: String, event: ReaderUiEvent) {
        if (eventContextKey != contextKey) return
        when (event) {
            is ReaderUiEvent.Snapshot -> {
                if (isVideoContext && event.snapshot.clipKey == eventContextKey) {
                    videoSnapshot = event.snapshot
                    currentNoteDraft = event.snapshot.noteDraft
                }
                val chatTask = event.snapshot.activeTasks.firstOrNull { it.kind == "chat" }
                if (chatTask != null) {
                    val matchesCurrent = chatTask.requestId == chat.requestId ||
                        (!isNewConversation && (activeConversationId.isBlank() ||
                            chatTask.conversationId.isNullOrBlank() ||
                            chatTask.conversationId == activeConversationId))
                    if (matchesCurrent) {
                        chat.preview.replace(chatTask)
                        val taskConvId = chatTask.conversationId.orEmpty()
                        if (taskConvId.isNotBlank() && activeConversationId.isBlank()) {
                            activeConversationId = taskConvId
                            isNewConversation = false
                        }
                    }
                }
            }
            is ReaderUiEvent.Progress -> {
                if (chat.requestId == event.requestId) chat.preview.progress(event.message)
                return
            }
            is ReaderUiEvent.ChatStream -> {
                val matchesTask = event.requestId == chat.requestId ||
                    (chat.requestId == null && !isNewConversation &&
                        event.conversationId.isNotBlank() && event.conversationId == activeConversationId)
                if (!matchesTask) return
                if (event.eventType != "done") {
                    chat.preview.acceptChat(event) { name, query ->
                        val label = ChatToolStep(id = "", name = name).displayName
                        query?.let { "正在$label：$it" } ?: "正在$label"
                    }
                    return
                }
                chat.complete()
                activeConversationId = event.conversationId.ifBlank { activeConversationId }
                if (activeConversationId.isNotBlank()) isNewConversation = false
                finishChat(eventContextKey, event.requestId, activeConversationId)
            }
            is ReaderUiEvent.Cancelled -> {
                if (!chat.matchesTerminal(event.requestId)) return
                chat.complete()
                finishChat(eventContextKey, event.requestId, chatStream.value?.conversationId ?: activeConversationId)
            }
            is ReaderUiEvent.Failed -> {
                if (!chat.matchesTerminal(event.requestId)) return
                chat.fail(event.error, event.isCostGuardError)
            }
            else -> return
        }
        publishState()
    }

    private suspend fun finishChat(key: String, requestId: String, id: String) {
        if (id.isNotBlank() && id == activeConversationId) {
            publishState()
            store.loadConversation(id, key).onSuccess { json ->
                if (contextKey == key && activeConversationId == id && json != null) {
                    chat.conversation = ChatConversationRecord.fromJson(json)
                }
            }
        }
        store.listAllConversations("").onSuccess { list ->
            allConversations = list.sortedByDescending { it.updatedAtMs }
        }
        if (chat.requestId == requestId) chat.preview.replace(null)
    }

    private suspend fun prepareChatContext(key: String) {
        if (key == GENERAL_CHAT_CONTEXT_KEY || store.snapshot.value?.clipKey == key) return
        val input = videoInput.ifBlank { videoSnapshot?.clip?.url.orEmpty() }
        if (input.isBlank()) return
        val result = if (navigationMutex != null) {
            navigationMutex.withLock { store.openVideo(input) }
        } else {
            store.openVideo(input)
        }
        result.getOrThrow()
    }

    private fun sendTarget(): ChatTarget? {
        if (chat.requestId != null) return null
        if (!isVideoContext) return ChatTarget(GENERAL_CHAT_CONTEXT_KEY, activeConversationId, null)
        val snap = videoSnapshot
        if (snap == null) {
            chat.error = if (loadingVideo) "视频仍在加载，请稍后再试。" else "当前视频未就绪，请重试加载。"
            publishState()
            return null
        }
        val key = snap.clipKey.ifBlank { contextKey }
        if (key.isBlank() || key == GENERAL_CHAT_CONTEXT_KEY) return null
        return ChatTarget(key, activeConversationId, snap.clip)
    }

    private fun resolveVideoInputFromSummary(summary: ConversationSummaryModel): String {
        summary.contextUrl.trim().takeIf { it.isNotEmpty() }?.let { return it }
        store.snapshot.value
            ?.takeIf { it.clipKey == summary.contextKey }
            ?.clip?.let { clip ->
                clip.url.trim().takeIf { it.isNotEmpty() }?.let { return it }
                clip.bvid.trim().takeIf { it.isNotEmpty() }?.let { return it }
            }
        store.history.value
            .firstOrNull { it.clipKey == summary.contextKey }
            ?.input?.trim()?.takeIf { it.isNotEmpty() }
            ?.let { return it }
        BVID_PATTERN.find(summary.contextKey)?.value?.let { return it }
        return summary.contextKey.trim()
    }

    private fun loadAiModelChoices() {
        aiProviderLoadJob?.cancel()
        aiProviderLoadJob = scope.launch {
            store.listProviders(ProviderFamily.AI)
                .onSuccess { providers ->
                    aiModelChoices = resolveModelChoices(providers)
                }
                .onFailure { error ->
                    if (error is CancellationException) throw error
                    aiModelChoices = emptyList()
                }
            publishState()
        }
    }

    private fun applyPendingQuoteForClip(clipKey: String) {
        val pending = pendingQuotesByClip.remove(clipKey) ?: return
        val existing = draftsByContext[clipKey] ?: ChatComposerDraft()
        draftsByContext[clipKey] = existing.copy(quote = pending)
    }

    private fun syncActiveChatPreviewForContext(targetContextKey: String, conversationId: String) {
        val preview = store.activeChatPreview(targetContextKey)
        chat.preview.replace(preview?.takeIf { it.conversationId.isNullOrBlank() || it.conversationId == conversationId })
    }

    private fun showTransientNoteSavedNotice(notice: String) {
        noteSavedNotice = notice
        publishState()
        noteNoticeClearJob?.cancel()
        noteNoticeClearJob = scope.launch {
            delay(NOTE_SAVED_NOTICE_DURATION_MS)
            if (noteSavedNotice == notice) {
                noteSavedNotice = null
                publishState()
            }
        }
    }

    private fun activeDraftKey(): String =
        contextKey.ifBlank { videoInput.ifBlank { GENERAL_CHAT_CONTEXT_KEY } }

    private fun currentDraft(): ChatComposerDraft =
        draftsByContext[activeDraftKey()] ?: ChatComposerDraft()

    private fun resolvedActiveConversationTitle(): String {
        if (activeConversationId.isBlank()) return ""
        val matched = allConversations.firstOrNull {
            it.id == activeConversationId &&
                it.contextKey.ifBlank { GENERAL_CHAT_CONTEXT_KEY } == contextKey
        } ?: allConversations.firstOrNull { it.id == activeConversationId }
        return matched?.title?.takeIf { it.isNotBlank() }
            ?: chat.conversation?.takeIf { it.id == activeConversationId }?.title?.takeIf { it.isNotBlank() }
            ?: ""
    }

    private fun publishState() {
        _state.value = buildUiState()
    }

    private fun buildUiState(): UnifiedChatUiState = UnifiedChatUiState(
        contextKey = contextKey,
        isVideoContext = isVideoContext,
        videoInput = videoInput,
        videoSnapshot = videoSnapshot,
        loadingVideo = loadingVideo,
        videoLoadError = videoLoadError,
        settings = settings,
        aiModelChoices = aiModelChoices,
        activeConversationId = activeConversationId,
        activeConversationTitle = resolvedActiveConversationTitle(),
        isNewConversation = isNewConversation,
        messages = chat.messages,
        allConversations = allConversations,
        conversationsLoading = conversationsLoading,
        conversationSearchQuery = conversationSearchQuery,
        currentDraft = currentDraft(),
        activeChatTask = chatStream.value,
        errorMessage = chat.error,
        costGuardMessage = chat.costGuard,
        noteSavedNotice = noteSavedNotice
    )
}
