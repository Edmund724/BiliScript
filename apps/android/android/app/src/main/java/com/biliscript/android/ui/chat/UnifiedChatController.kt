package com.biliscript.android.ui.chat

import androidx.compose.runtime.Immutable
import com.biliscript.android.export.NoteTemplateRenderer
import com.biliscript.android.model.ActiveTaskItem
import com.biliscript.android.model.ChatConversationRecord
import com.biliscript.android.model.ChatMessageRecord
import com.biliscript.android.model.ChatQuoteAttachment
import com.biliscript.android.model.ChatSearchSourceItem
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
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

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
    val streamingText: String = "",
    val streamingThinking: String = "",
    val streamingProgress: String = "",
    val streamingToolSteps: List<ChatToolStep> = emptyList(),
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
    private var chatConversation: ChatConversationRecord? = null
    private var messages: List<ChatMessageRecord> = emptyList()
    private var allConversations: List<ConversationSummaryModel> = emptyList()
    private var conversationsLoading: Boolean = false
    private var conversationSearchQuery: String = ""

    private val draftsByContext = mutableMapOf<String, ChatComposerDraft>()
    private val pendingQuotesByClip = mutableMapOf<String, ChatQuoteAttachment>()

    private var activeChatTask: ActiveTaskItem? = null
    private var activeChatTaskContextKey: String? = null
    private var streamingText: String = ""
    private var streamingThinking: String = ""
    private var streamingProgress: String = ""
    private var streamingToolSteps: List<ChatToolStep> = emptyList()
    private var errorMessage: String? = null
    private var costGuardMessage: String? = null
    private var noteSavedNotice: String? = null

    private var latestChatRequestId: String? = null
    private var pendingChatTaskForCostRetry: JSONObject? = null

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
            applyActiveChatPreview(initialGeneralPreview, GENERAL_CHAT_CONTEXT_KEY)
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
                    chatConversation = null
                    messages = emptyList()
                    errorMessage = null
                    costGuardMessage = null
                    pendingChatTaskForCostRetry = null
                    clearStreamingState()
                    publishState()
                }
                preferredId.isNotBlank() -> {
                    if (activeConversationId != preferredId || messages.isEmpty()) {
                        activeConversationId = preferredId
                        this.isNewConversation = false
                        errorMessage = null
                        costGuardMessage = null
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
                        applyActiveChatPreview(activePreview, resolvedKey)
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
        chatConversation = null
        messages = emptyList()
        errorMessage = null
        costGuardMessage = null
        pendingChatTaskForCostRetry = null
        noteSavedNotice = null
        clearStreamingState()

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
        chatConversation = null
        messages = emptyList()
        errorMessage = null
        costGuardMessage = null
        pendingChatTaskForCostRetry = null
        noteSavedNotice = null
        clearStreamingState()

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
        chatConversation = null
        messages = emptyList()
        errorMessage = null
        costGuardMessage = null
        pendingChatTaskForCostRetry = null
        clearStreamingState()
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
            chatConversation = null
            messages = emptyList()
            errorMessage = null
            costGuardMessage = null
            pendingChatTaskForCostRetry = null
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
                chatConversation = null
                messages = emptyList()
                errorMessage = null
                costGuardMessage = null
                pendingChatTaskForCostRetry = null
                clearStreamingState()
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
                        errorMessage = error.message?.takeIf { it.isNotBlank() } ?: "存入笔记失败，请重试。"
                        publishState()
                    }
                }
        }
    }

    fun sendMessage(quickPromptOverride: String? = null) {
        val activeKey = resolveActiveSendContextKey() ?: return
        if (activeChatTask != null) return

        val draft = currentDraft()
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
            attachedQuote != null -> if (isVideoContext) "请结合视频内容解析这段引用内容。" else "请解析这段引用内容。"
            else -> if (isVideoContext) "请结合视频内容分析我附加的文件或图片。" else "请分析我附加的文件或图片。"
        }
        val outgoingPrompt = if (attachedQuote != null) {
            attachedQuote.toPromptPrefix() + expandedBody
        } else {
            expandedBody
        }

        val convId = activeConversationId.ifBlank { "conv-${UUID.randomUUID()}" }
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
        val nextMessages = messages + userRecord
        messages = nextMessages
        chatConversation = buildConversationRecordForSave(convId, activeKey, nextMessages)
        if (quickPromptOverride == null) {
            draftsByContext[activeDraftKey()] = draft.copy(
                text = "",
                quote = null,
                images = emptyList(),
                attachments = emptyList(),
                selectedSlashSkill = null
            )
        }
        dispatchChatTask(
            targetContextKey = activeKey,
            convId = convId,
            messagesToSend = nextMessages,
            providerId = draft.overrideProviderId,
            model = draft.overrideModel,
            thinkingLevel = draft.overrideThinkingLevel,
            costConfirmed = false
        )
    }

    fun editAndResendMessage(target: ChatMessageRecord, newUserText: String) {
        val activeKey = resolveActiveSendContextKey() ?: return
        if (activeChatTask != null) return
        val targetIndex = messages.indexOfFirst { it.id == target.id }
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
            else -> if (isVideoContext) "请结合视频内容分析我附加的文件或图片。" else "请分析我附加的文件或图片。"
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
        val truncated = messages.take(targetIndex) + editedUser
        val convId = activeConversationId.ifBlank { "conv-${UUID.randomUUID()}" }
        val updatedConv = buildConversationRecordForSave(convId, activeKey, truncated)
        messages = truncated
        chatConversation = updatedConv
        activeConversationId = convId
        isNewConversation = false
        publishState()
        val draft = currentDraft()
        scope.launch {
            store.saveConversation(updatedConv.toJson())
            if (contextKey != activeKey || activeConversationId != convId || isNewConversation) return@launch
            dispatchChatTask(
                targetContextKey = activeKey,
                convId = convId,
                messagesToSend = truncated,
                providerId = draft.overrideProviderId,
                model = draft.overrideModel,
                thinkingLevel = draft.overrideThinkingLevel,
                costConfirmed = false
            )
        }
    }

    fun regenerateMessage(target: ChatMessageRecord) {
        val activeKey = resolveActiveSendContextKey() ?: return
        if (activeChatTask != null) return
        val targetIndex = messages.indexOfFirst { it.id == target.id }
        val searchEnd = if (targetIndex >= 0) targetIndex else messages.size
        val userIndex = (searchEnd - 1 downTo 0).firstOrNull { messages[it].role == "user" } ?: return
        val truncated = messages.take(userIndex + 1)
        val convId = activeConversationId.ifBlank { "conv-${UUID.randomUUID()}" }
        val updatedConv = buildConversationRecordForSave(convId, activeKey, truncated)
        messages = truncated
        chatConversation = updatedConv
        activeConversationId = convId
        isNewConversation = false
        publishState()
        val draft = currentDraft()
        scope.launch {
            store.saveConversation(updatedConv.toJson())
            if (contextKey != activeKey || activeConversationId != convId || isNewConversation) return@launch
            dispatchChatTask(
                targetContextKey = activeKey,
                convId = convId,
                messagesToSend = truncated,
                providerId = draft.overrideProviderId,
                model = draft.overrideModel,
                thinkingLevel = draft.overrideThinkingLevel,
                costConfirmed = false
            )
        }
    }

    fun confirmCostGuard() {
        val pending = pendingChatTaskForCostRetry ?: return
        costGuardMessage = null
        errorMessage = null
        val targetKey = pending.optString("clipKey").ifBlank { contextKey }
        val convId = pending.optString("conversationId").ifBlank { activeConversationId }
        if (targetKey.isBlank() || convId.isBlank()) {
            publishState()
            return
        }
        val retryMessages = ChatMessageRecord.listFromJsonArray(pending.optJSONArray("messages"))
            .ifEmpty { messages }
        dispatchChatTask(
            targetContextKey = targetKey,
            convId = convId,
            messagesToSend = retryMessages,
            providerId = pending.optString("providerId").takeIf { it.isNotBlank() },
            model = pending.optString("model").takeIf { it.isNotBlank() },
            thinkingLevel = pending.optString("thinkingLevel").takeIf { it.isNotBlank() },
            costConfirmed = true
        )
    }

    fun dismissCostGuard() {
        costGuardMessage = null
        pendingChatTaskForCostRetry = null
        publishState()
    }

    fun cancelTask(requestId: String) {
        val targetKey = activeChatTaskContextKey?.takeIf { it.isNotBlank() }
            ?: contextKey.takeIf { it.isNotBlank() }
            ?: return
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
                chatConversation = null
                messages = emptyList()
                errorMessage = null
                costGuardMessage = null
                pendingChatTaskForCostRetry = null
                clearStreamingState()
                publishState()
            }
            preferredConversationId.isNotBlank() -> {
                activeConversationId = preferredConversationId
                isNewConversation = false
                if (preview != null && (preview.conversationId.isNullOrBlank() || preview.conversationId == preferredConversationId)) {
                    applyActiveChatPreview(preview, clipKey)
                } else {
                    clearStreamingState()
                }
                publishState()
                loadConversationForContext(clipKey, preferredConversationId)
            }
            preview != null && !preview.conversationId.isNullOrBlank() -> {
                activeConversationId = preview.conversationId
                isNewConversation = false
                applyActiveChatPreview(preview, clipKey)
                publishState()
                loadConversationForContext(clipKey, preview.conversationId)
            }
            else -> {
                if (preview != null) {
                    applyActiveChatPreview(preview, clipKey)
                } else {
                    clearStreamingState()
                }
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
                chatConversation = null
                messages = emptyList()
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
                if (record != null) {
                    chatConversation = record
                    messages = record.messages
                } else {
                    activeConversationId = ""
                    isNewConversation = true
                    chatConversation = null
                    messages = emptyList()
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
                val record = json?.let(ChatConversationRecord::fromJson)
                chatConversation = record
                messages = record?.messages.orEmpty()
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
                    val matchesCurrent = chatTask.requestId == latestChatRequestId ||
                        (!isNewConversation && (activeConversationId.isBlank() ||
                            chatTask.conversationId.isNullOrBlank() ||
                            chatTask.conversationId == activeConversationId))
                    if (matchesCurrent) {
                        applyActiveChatPreview(chatTask, eventContextKey)
                        val taskConvId = chatTask.conversationId.orEmpty()
                        if (taskConvId.isNotBlank() && activeConversationId.isBlank()) {
                            activeConversationId = taskConvId
                            isNewConversation = false
                        }
                    }
                }
            }
            is ReaderUiEvent.Progress -> {
                if (activeChatTask?.requestId == event.requestId || latestChatRequestId == event.requestId) {
                    streamingProgress = event.message
                }
            }
            is ReaderUiEvent.ChatStream -> {
                val matchesTask = event.requestId == latestChatRequestId ||
                    event.requestId == activeChatTask?.requestId ||
                    (activeChatTask == null && !isNewConversation &&
                        event.conversationId.isNotBlank() && event.conversationId == activeConversationId)
                if (!matchesTask) return
                when (event.eventType) {
                    "reasoning" -> {
                        streamingProgress = "正在思考"
                        streamingThinking += event.data
                    }
                    "token" -> {
                        streamingProgress = "正在生成内容"
                        streamingText += event.data
                    }
                    "tool-call" -> {
                        val toolName = event.toolName ?: "web_search"
                        val query = event.toolQuery?.takeIf { it.isNotBlank() }
                        val stepLabel = ChatToolStep(id = event.toolId.orEmpty(), name = toolName).displayName
                        streamingProgress = query?.let { "正在$stepLabel：$it" } ?: "正在$stepLabel"
                        streamingToolSteps = upsertUnifiedLiveToolStep(
                            existing = streamingToolSteps,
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
                        streamingProgress = when {
                            status == "done" && event.toolSources.isNotEmpty() -> "已检索 ${event.toolSources.size} 条资料"
                            status == "failed" -> "资料检索失败"
                            else -> "正在整理资料"
                        }
                        streamingToolSteps = upsertUnifiedLiveToolStep(
                            existing = streamingToolSteps,
                            id = event.toolId,
                            name = toolName,
                            query = query,
                            status = status,
                            sources = event.toolSources
                        )
                    }
                    "notice" -> {
                        if (event.data.isNotBlank()) {
                            streamingProgress = event.data
                        }
                    }
                    "stream-reset" -> {
                        streamingThinking = ""
                        streamingText = ""
                    }
                    "done" -> {
                        clearStreamingState()
                        errorMessage = null
                        costGuardMessage = null
                        pendingChatTaskForCostRetry = null
                        val convId = event.conversationId.ifBlank { activeConversationId }
                        if (convId.isNotBlank()) {
                            activeConversationId = convId
                            isNewConversation = false
                            publishState()
                            store.loadConversation(convId, eventContextKey).onSuccess { json ->
                                if (contextKey == eventContextKey && activeConversationId == convId) {
                                    val record = json?.let(ChatConversationRecord::fromJson)
                                    if (record != null) {
                                        chatConversation = record
                                        messages = record.messages
                                    }
                                }
                            }
                        }
                        store.listAllConversations("").onSuccess { list ->
                            allConversations = list.sortedByDescending { it.updatedAtMs }
                        }
                    }
                }
            }
            is ReaderUiEvent.Cancelled -> {
                val isOurChat = activeChatTask?.requestId == event.requestId ||
                    latestChatRequestId == event.requestId ||
                    (activeChatTask == null && latestChatRequestId == null && !isNewConversation && event.requestId.startsWith("chat-"))
                if (!isOurChat) return
                val convId = activeChatTask?.conversationId ?: activeConversationId
                clearStreamingState()
                if (convId.isNotBlank() && convId == activeConversationId) {
                    publishState()
                    store.loadConversation(convId, eventContextKey).onSuccess { json ->
                        if (contextKey == eventContextKey && activeConversationId == convId) {
                            val record = json?.let(ChatConversationRecord::fromJson)
                            if (record != null) {
                                chatConversation = record
                                messages = record.messages
                            }
                        }
                    }
                }
                store.listAllConversations("").onSuccess { list ->
                    allConversations = list.sortedByDescending { it.updatedAtMs }
                }
            }
            is ReaderUiEvent.Failed -> {
                val isOurChat = activeChatTask?.requestId == event.requestId ||
                    latestChatRequestId == event.requestId ||
                    (activeChatTask == null && latestChatRequestId == null && !isNewConversation && event.requestId.startsWith("chat-"))
                if (!isOurChat) return
                clearStreamingState()
                if (event.isCostGuardError || event.error.startsWith("费用确认：")) {
                    costGuardMessage = event.error
                    errorMessage = null
                } else {
                    errorMessage = event.error
                }
            }
            else -> return
        }
        publishState()
    }

    private fun dispatchChatTask(
        targetContextKey: String,
        convId: String,
        messagesToSend: List<ChatMessageRecord>,
        providerId: String?,
        model: String?,
        thinkingLevel: String?,
        costConfirmed: Boolean
    ) {
        onRequestNotificationPermission()
        ensureContextEventSubscription(targetContextKey)
        errorMessage = null
        costGuardMessage = null
        streamingText = ""
        streamingThinking = ""
        streamingProgress = "正在思考"
        streamingToolSteps = emptyList()
        val requestId = "chat-${UUID.randomUUID()}"
        latestChatRequestId = requestId
        activeConversationId = convId
        isNewConversation = false

        val payloadMessages = JSONArray().apply {
            messagesToSend.forEach { put(it.toJson()) }
        }
        val taskJson = JSONObject()
            .put("clipKey", targetContextKey)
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
        activeChatTask = ActiveTaskItem(
            requestId = requestId,
            kind = "chat",
            progress = streamingProgress,
            conversationId = convId
        )
        activeChatTaskContextKey = targetContextKey
        publishState()

        scope.launch {
            if (targetContextKey != GENERAL_CHAT_CONTEXT_KEY && store.snapshot.value?.clipKey != targetContextKey) {
                val reopenInput = videoInput.ifBlank { videoSnapshot?.clip?.url.orEmpty() }
                if (reopenInput.isNotBlank()) {
                    val reopenResult = if (navigationMutex != null) {
                        navigationMutex.withLock { store.openVideo(reopenInput) }
                    } else {
                        store.openVideo(reopenInput)
                    }
                    reopenResult.onFailure { error ->
                        if (error is CancellationException) throw error
                        if (contextKey == targetContextKey && latestChatRequestId == requestId) {
                            clearStreamingState()
                            errorMessage = error.message?.takeIf { it.isNotBlank() }
                                ?: "视频上下文已失效，请重试。"
                            publishState()
                        }
                        return@launch
                    }
                }
            }
            store.startTask(taskJson).onFailure { error ->
                if (error is CancellationException) throw error
                if (contextKey == targetContextKey && latestChatRequestId == requestId) {
                    clearStreamingState()
                    val msg = error.message?.takeIf { it.isNotBlank() }
                        ?: "无法发送对话请求，请在设置中检查 AI 平台配置。"
                    if (msg.startsWith("费用确认：")) {
                        costGuardMessage = msg
                    } else {
                        errorMessage = msg
                    }
                    publishState()
                }
            }
        }
    }

    private fun buildConversationRecordForSave(
        convId: String,
        targetContextKey: String,
        messagesToSave: List<ChatMessageRecord>
    ): ChatConversationRecord {
        val now = System.currentTimeMillis()
        val existing = chatConversation?.takeIf { it.id == convId && it.contextKey == targetContextKey }
        val isVideo = targetContextKey != GENERAL_CHAT_CONTEXT_KEY
        val clip = if (isVideo) videoSnapshot?.clip else null
        val fallbackTitle = messagesToSave.firstOrNull { it.role == "user" }
            ?.displayUserText()
            ?.take(48)
            ?.ifBlank { "新对话" }
            ?: "新对话"
        return ChatConversationRecord(
            id = convId,
            title = existing?.title?.takeIf { it.isNotBlank() } ?: fallbackTitle,
            contextKey = targetContextKey,
            contextTitle = if (isVideo) {
                existing?.contextTitle?.takeIf { it.isNotBlank() } ?: clip?.title.orEmpty()
            } else {
                ""
            },
            contextUrl = if (isVideo) {
                existing?.contextUrl?.takeIf { it.isNotBlank() } ?: clip?.url.orEmpty()
            } else {
                ""
            },
            createdAt = existing?.createdAt ?: now,
            updatedAt = now,
            messages = messagesToSave,
            rawConversationJson = existing?.rawConversationJson
        )
    }

    private fun resolveActiveSendContextKey(): String? {
        if (!isVideoContext) return GENERAL_CHAT_CONTEXT_KEY
        val snap = videoSnapshot
        if (snap == null) {
            errorMessage = if (loadingVideo) "视频仍在加载，请稍后再试。" else "当前视频未就绪，请重试加载。"
            publishState()
            return null
        }
        return snap.clipKey.ifBlank { contextKey }
            .takeIf { it.isNotBlank() && it != GENERAL_CHAT_CONTEXT_KEY }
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
        if (preview != null && (preview.conversationId.isNullOrBlank() || preview.conversationId == conversationId)) {
            applyActiveChatPreview(preview, targetContextKey)
        } else {
            clearStreamingState()
        }
    }

    private fun applyActiveChatPreview(preview: ActiveTaskItem, targetContextKey: String) {
        activeChatTask = preview
        activeChatTaskContextKey = targetContextKey
        latestChatRequestId = preview.requestId
        streamingText = preview.partialText
        streamingThinking = preview.partialThinking
        streamingProgress = preview.progress
        streamingToolSteps = preview.partialToolSteps
    }

    private fun clearStreamingState() {
        activeChatTask = null
        activeChatTaskContextKey = null
        latestChatRequestId = null
        streamingText = ""
        streamingThinking = ""
        streamingProgress = ""
        streamingToolSteps = emptyList()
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
            ?: chatConversation?.takeIf { it.id == activeConversationId }?.title?.takeIf { it.isNotBlank() }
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
        messages = messages,
        allConversations = allConversations,
        conversationsLoading = conversationsLoading,
        conversationSearchQuery = conversationSearchQuery,
        currentDraft = currentDraft(),
        activeChatTask = activeChatTask,
        streamingText = streamingText,
        streamingThinking = streamingThinking,
        streamingProgress = streamingProgress,
        streamingToolSteps = streamingToolSteps,
        errorMessage = errorMessage,
        costGuardMessage = costGuardMessage,
        noteSavedNotice = noteSavedNotice
    )
}

private fun upsertUnifiedLiveToolStep(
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
