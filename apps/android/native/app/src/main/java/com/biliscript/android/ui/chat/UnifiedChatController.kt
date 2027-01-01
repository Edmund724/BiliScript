package com.biliscript.android.ui.chat

import com.biliscript.mobile.chat.resolveModelChoices
import androidx.compose.runtime.Immutable
import com.biliscript.android.model.ActiveTaskItem
import com.biliscript.android.model.ChatConversationRecord
import com.biliscript.android.model.ChatMessageRecord
import com.biliscript.mobile.chat.ChatToolStep
import com.biliscript.android.model.ConversationSummaryModel
import com.biliscript.android.model.GENERAL_CHAT_CONTEXT_KEY
import com.biliscript.android.model.GENERAL_MAIN_STREAM_ID
import com.biliscript.android.model.MobileSettings
import com.biliscript.android.model.ReaderUiEvent
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.navigation.ReaderRoute
import com.biliscript.android.ui.reader.ReaderWorkspaceController
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex

private val BVID_PATTERN = Regex("""BV[0-9A-Za-z]{10}""")

@Immutable
internal data class UnifiedChatUiState(
    val settings: MobileSettings = MobileSettings(),
    val aiModelChoices: List<ChatModelChoice> = emptyList(),
    val activeConversationId: String = GENERAL_MAIN_STREAM_ID,
    val activeConversationTitle: String = "",
    val isNewConversation: Boolean = true,
    val pendingManualSegment: Boolean = false,
    val pendingSegmentDividerLabel: String? = null,
    val selectedSegmentId: String? = null,
    val expandedSegmentIds: Set<String> = emptySet(),
    val generalSearchQuery: String = "",
    val messages: List<ChatMessageRecord> = emptyList(),
    val allConversations: List<ConversationSummaryModel> = emptyList(),
    val conversationsLoading: Boolean = false,
    val conversationSearchQuery: String = "",
    val conversationReady: Boolean = true,
    val currentDraft: ChatComposerDraft = ChatComposerDraft(),
    val activeChatTask: ActiveTaskItem? = null,
    val errorMessage: String? = null,
    val costGuardMessage: String? = null,
)

internal class UnifiedChatController(
    private val store: ReaderStore,
    parentScope: CoroutineScope,
    private val drafts: ChatDrafts,
    private val navigationMutex: Mutex? = null,
    private val onRequestNotificationPermission: () -> Unit = {}
) {
    private val scope = CoroutineScope(
        parentScope.coroutineContext + SupervisorJob(parentScope.coroutineContext[Job])
    )

    private val video = MutableStateFlow<ReaderWorkspaceController?>(null)
    val videoWorkspace = video.asStateFlow()
    private val contextKey = GENERAL_CHAT_CONTEXT_KEY

    private var settings: MobileSettings = store.settings.value
    private var aiModelChoices: List<ChatModelChoice> = emptyList()

    private var activeConversationId = GENERAL_MAIN_STREAM_ID
    private var isNewConversation = false
    private var pendingSegmentId: String? = null
    private var pendingSegmentDividerLabel: String? = null
    private var selectedSegmentId: String? = null
    private var expandedSegmentIds: Set<String> = emptySet()
    private var generalSearchQuery: String = ""
    private var initialStreamPrepared: Boolean = false
    private var legacyGeneralMigrationStarted: Boolean = false
    private var allConversations: List<ConversationSummaryModel> = emptyList()
    private var conversationsLoading: Boolean = false
    private var conversationSearchQuery by drafts::conversationSearchQuery
    private var draft by drafts::general

    private val chat = ChatSessionEngine(
        store, scope, drafts.generalFollowUps,
        isCurrent = { key, id -> video.value == null && contextKey == key && activeConversationId == id && !isNewConversation },
        onStarted = { _, task ->
            onRequestNotificationPermission()
            activeConversationId = task.conversationId.orEmpty()
            isNewConversation = false
        },
        publish = ::publishState
    )
    val chatStream = chat.preview.state
    val completedReplies = chat.completedReplies

    private var conversationLoadJob: Job? = null
    private var conversationsRefreshJob: Job? = null


    private val _state = MutableStateFlow(buildUiState())
    val state: StateFlow<UnifiedChatUiState> = _state.asStateFlow()

    init {
        if (drafts.generalConversationId == null) {
            val preview = store.activeChatPreview(contextKey)
            chat.preview.replace(preview)
            activeConversationId = preview?.conversationId?.takeIf { it.isNotBlank() } ?: GENERAL_MAIN_STREAM_ID
            isNewConversation = false
        } else if (activeConversationId.isNotBlank()) {
            syncActiveChatPreviewForContext(contextKey, activeConversationId)
        }
        if (activeConversationId.isNotBlank()) {
            loadConversationForContext(contextKey, activeConversationId)
        }
        if (!store.settingsLoaded.value) {
            scope.launch {
                store.refreshSettings()
            }
        }
        scope.launch {
            combine(store.settings, store.aiProviders, ::Pair).collect { (currentSettings, providers) ->
                settings = currentSettings
                aiModelChoices = resolveModelChoices(providers)
                publishState()
            }
        }
        refreshAllConversations()
        scope.launch {
            store.subscribeClip(contextKey).collect { event -> handleContextEvent(contextKey, event) }
        }
        publishState()
    }

    fun close() {
        chat.pauseFollowUps()
        video.value?.close()
        scope.cancel()
    }

    fun openVideoForChat(route: ReaderRoute) {
        if (route.input.isBlank() && route.clipKey.isBlank()) return
        chat.pauseFollowUps()
        val existing = video.value
        if (existing != null) {
            existing.bindRoute(route)
            return
        }
        video.value = ReaderWorkspaceController(
            store = store,
            parentScope = scope,
            initialRoute = route,
            drafts = drafts.reader,
            navigationMutex = navigationMutex,
            onRequestNotificationPermission = onRequestNotificationPermission
        )
    }

    fun startNewGeneralConversation() {
        if (video.value == null && activeConversationId == GENERAL_MAIN_STREAM_ID) {
            val prevSegId = pendingSegmentId ?: findLatestGeneralSegmentId(chat.messages)
            selectedSegmentId = null
            if (!prevSegId.isNullOrBlank()) {
                expandedSegmentIds = expandedSegmentIds + prevSegId
            }
            if (pendingSegmentId == null) {
                val nextSegId = "seg_${java.util.UUID.randomUUID().toString().take(12)}"
                pendingSegmentId = nextSegId
                expandedSegmentIds = expandedSegmentIds + nextSegId
            }
            pendingSegmentDividerLabel = "新起一段 · 独立上下文"
            publishState()
            return
        }
        openGeneralConversation(GENERAL_MAIN_STREAM_ID)
    }

    fun selectGeneralSegment(segmentId: String?) {
        val clean = segmentId?.trim()?.takeIf { it.isNotEmpty() }
        if (selectedSegmentId == clean) return
        selectedSegmentId = clean
        if (clean != null) {
            pendingSegmentDividerLabel = null
        }
        publishState()
    }

    fun updateGeneralSearchQuery(query: String) {
        if (generalSearchQuery == query) return
        generalSearchQuery = query
        publishState()
    }

    fun deleteGeneralSegment(segmentId: String) {
        val target = segmentId.trim()
        if (target.isEmpty()) return
        scope.launch {
            val current = chat.conversation ?: store.loadConversation(GENERAL_MAIN_STREAM_ID, contextKey)
                .getOrNull()?.let(ChatConversationRecord::fromJson) ?: return@launch
            val kept = current.messages.filterNot { it.generalSegmentId() == target }
            if (kept.size == current.messages.size) return@launch
            val updated = current.copy(updatedAt = System.currentTimeMillis(), messages = kept)
            store.saveConversation(updated.toJson()).onSuccess {
                chat.conversation = updated
                if (selectedSegmentId == target) selectedSegmentId = null
                expandedSegmentIds = expandedSegmentIds - target
                publishState()
                refreshAllConversations()
            }
        }
    }

    private fun openGeneralConversation(id: String) {
        val targetId = GENERAL_MAIN_STREAM_ID
        video.value?.close()
        video.value = null
        drafts.reader.session = null
        drafts.reader.pendingTranscription = null
        conversationLoadJob?.cancel()
        activeConversationId = targetId
        isNewConversation = false
        selectedSegmentId = null
        chat.reset()
        syncActiveChatPreviewForContext(contextKey, targetId)
        loadConversationForContext(contextKey, targetId)
        publishState()
    }

    fun openConversation(summary: ConversationSummaryModel) {
        if (!summary.isVideoContext || summary.contextKey == contextKey || summary.contextKey.isBlank()) {
            openGeneralConversation(summary.id)
            return
        }
        openVideoForChat(
            ReaderRoute(
                input = resolveVideoInputFromSummary(summary),
                clipKey = summary.contextKey,
                conversationId = summary.id
            )
        )
    }

    fun deleteConversation(summary: ConversationSummaryModel) {
        val targetContextKey = summary.contextKey.ifBlank { GENERAL_CHAT_CONTEXT_KEY }
        scope.launch {
            store.deleteConversation(summary.id, targetContextKey).getOrElse { return@launch }
            val queues = if (targetContextKey == contextKey) drafts.generalFollowUps else drafts.reader.followUps
            queues.delete(targetContextKey, summary.id)
            val reader = video.value
            if (reader != null && reader.state.value.session.clipKey == targetContextKey) {
                if (reader.state.value.session.conversationId == summary.id) reader.startNewConversation()
                reader.refreshConversations()
            }
            allConversations = allConversations.filterNot { item ->
                item.id == summary.id &&
                    item.contextKey.ifBlank { GENERAL_CHAT_CONTEXT_KEY } == targetContextKey
            }
            if (activeConversationId == summary.id && contextKey == targetContextKey) {
                activeConversationId = GENERAL_MAIN_STREAM_ID
                isNewConversation = false
                pendingSegmentId = null
                chat.reset()
                loadConversationForContext(contextKey, GENERAL_MAIN_STREAM_ID)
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
                    migrateLegacyGeneralConversationsIfNeeded(list)
                }
            conversationsLoading = false
            publishState()
        }
    }

    private suspend fun migrateLegacyGeneralConversationsIfNeeded(list: List<ConversationSummaryModel>) {
        if (legacyGeneralMigrationStarted) return
        val legacy = list.filter { !it.isVideoContext && it.id.isNotBlank() && it.id != GENERAL_MAIN_STREAM_ID }
        if (legacy.isEmpty()) {
            legacyGeneralMigrationStarted = true
            return
        }
        legacyGeneralMigrationStarted = true
        val mainRecord = chat.conversation ?: store.loadConversation(GENERAL_MAIN_STREAM_ID, contextKey)
            .getOrNull()?.let(ChatConversationRecord::fromJson)
        val existingSegIds = mainRecord?.messages?.mapTo(mutableSetOf()) { it.generalSegmentId() } ?: mutableSetOf()
        val migratedMessages = mutableListOf<ChatMessageRecord>()
        val migratedIds = mutableListOf<String>()
        for (summary in legacy.sortedBy { it.updatedAtMs }) {
            val legacyRecord = store.loadConversation(summary.id, summary.contextKey.ifBlank { contextKey })
                .getOrNull()?.let(ChatConversationRecord::fromJson) ?: continue
            migratedIds.add(summary.id)
            if (summary.id in existingSegIds || legacyRecord.messages.isEmpty()) continue
            val baseTs = legacyRecord.createdAt.takeIf { it > 0L } ?: summary.updatedAtMs
            legacyRecord.messages.forEachIndexed { idx, msg ->
                val extra = msg.rawExtraJson?.let { org.json.JSONObject(it.toString()) } ?: org.json.JSONObject()
                extra.put("segmentId", summary.id)
                if (extra.optLong("createdAt", 0L) <= 0L) extra.put("createdAt", baseTs + idx)
                migratedMessages.add(msg.copy(rawExtraJson = extra))
            }
            existingSegIds.add(summary.id)
        }
        if (migratedMessages.isNotEmpty()) {
            val now = System.currentTimeMillis()
            val merged = (mainRecord ?: ChatConversationRecord(
                id = GENERAL_MAIN_STREAM_ID,
                title = "通用对话",
                contextKey = contextKey,
                contextTitle = "",
                contextUrl = "",
                createdAt = now,
                updatedAt = now,
                messages = emptyList()
            )).copy(
                updatedAt = now,
                messages = migratedMessages + mainRecord?.messages.orEmpty()
            )
            store.saveConversation(merged.toJson()).onSuccess {
                chat.conversation = merged
            }
        }
        for (id in migratedIds) {
            store.deleteConversation(id, contextKey)
        }
        if (migratedIds.isNotEmpty()) {
            allConversations = allConversations.filterNot { it.id in migratedIds }
            publishState()
        }
    }

    fun updateConversationSearchQuery(query: String) {
        if (conversationSearchQuery == query) return
        conversationSearchQuery = query
        publishState()
    }

    fun selectThinkingLevel(level: String) = chat.selectThinkingLevel(level)

    fun selectChatModel(choice: ChatModelChoice) = chat.selectModel(choice)

    fun updateDraft(next: ChatComposerDraft) {
        draft = next
        publishState()
    }

    suspend fun attachSources(text: String, count: Int) {
        val limits = settings.options.textAttachments ?: error("正在读取附件设置，请稍后重试。")
        val attachment = TextAttachmentLoader(store.host, limits).validateAndBuildTextAttachment(
            fileName = "引用的 ${count} 份资料.txt",
            rawBytes = text.encodeToByteArray(),
            existingCount = draft.attachments.size
        )
        returnToGeneralChat()
        updateDraft(draft.copy(attachments = draft.attachments + attachment))
    }

    fun returnToGeneralChat() {
        if (video.value != null) openGeneralConversation(GENERAL_MAIN_STREAM_ID)
    }

    fun followUpActions() = chat.followUpActions(ChatTarget(contextKey, activeConversationId, null), { draft }, ::updateDraft)

    fun sendMessage() {
        if (draft.quote == null && draft.images.isEmpty() && draft.attachments.isEmpty() && isGeneralNewSegmentCommand(draft.text)) {
            if (chat.requestId != null) return
            draft = draft.copy(text = "")
            startNewGeneralConversation()
            return
        }
        val target = sendTarget() ?: return
        val activeSeg = target.segmentId
        chat.send(target, draft, null) {
            pendingSegmentId = null
            pendingSegmentDividerLabel = null
            if (!activeSeg.isNullOrBlank() && selectedSegmentId == null) {
                expandedSegmentIds = expandedSegmentIds + activeSeg
            }
            draft = it
        }
    }

    fun editAndResendMessage(target: ChatMessageRecord, newUserText: String) {
        chat.edit(sendTarget() ?: return, draft, target, newUserText)
    }

    fun regenerateMessage(target: ChatMessageRecord) {
        chat.regenerate(sendTarget() ?: return, draft, target)
    }

    fun confirmCostGuard() = chat.confirmCostGuard()

    fun dismissCostGuard() {
        chat.dismissCostGuard()
        publishState()
    }

    fun cancelTask(requestId: String) {
        val targetKey = contextKey.takeIf { it.isNotBlank() } ?: return
        if (chat.requestId == requestId) chat.pauseFollowUps()
        scope.launch {
            store.cancelTask(targetKey, requestId)
        }
    }

    private fun loadConversationForContext(targetContextKey: String, conversationId: String) {
        conversationLoadJob?.cancel()
        conversationLoadJob = scope.launch {
            val result = store.loadConversation(conversationId, targetContextKey)
            if (contextKey != targetContextKey || activeConversationId != conversationId) return@launch
            result.onSuccess { json ->
                if (json == null && chat.requestId == null) {
                    if (conversationId != GENERAL_MAIN_STREAM_ID) {
                        activeConversationId = GENERAL_MAIN_STREAM_ID
                    }
                    isNewConversation = true
                } else if (json != null) {
                    isNewConversation = false
                }
                chat.conversation = json?.let(ChatConversationRecord::fromJson)
                if (!initialStreamPrepared && conversationId == GENERAL_MAIN_STREAM_ID) {
                    initialStreamPrepared = true
                    val loadedMessages = chat.conversation?.messages.orEmpty()
                    val latestSegId = findLatestGeneralSegmentId(loadedMessages)
                    if (shouldAutoStartGeneralSegmentOnOpen(loadedMessages, latestSegId, reopened = true)) {
                        expandedSegmentIds = emptySet()
                        val nextSegId = "seg_${java.util.UUID.randomUUID().toString().take(12)}"
                        pendingSegmentId = nextSegId
                        expandedSegmentIds = setOf(nextSegId)
                        pendingSegmentDividerLabel = "新话题 · 独立上下文"
                    } else if (!latestSegId.isNullOrBlank()) {
                        expandedSegmentIds = setOf(latestSegId)
                    }
                }
            }.onFailure {
                if (it is CancellationException) throw it
                chat.error = "对话加载失败，请从历史记录重新打开。"
            }
            publishState()
        }
    }

    private suspend fun handleContextEvent(eventContextKey: String, event: ReaderUiEvent) {
        if (eventContextKey != contextKey) return
        when (event) {
            is ReaderUiEvent.Snapshot -> {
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
                        event.frame.conversationId.isNotBlank() && event.frame.conversationId == activeConversationId)
                if (!matchesTask) return
                if (event.frame.eventType != "done") {
                    chat.preview.acceptChat(event.frame) { name, query ->
                        val label = ChatToolStep(id = "", name = name).displayName
                        query?.let { "正在$label：$it" } ?: "正在$label"
                    }
                    return
                }
                activeConversationId = event.frame.conversationId.ifBlank { activeConversationId }
                if (activeConversationId.isNotBlank()) isNewConversation = false
                finishChat(eventContextKey, event.requestId, activeConversationId, cancelled = false)
            }
            is ReaderUiEvent.Cancelled -> {
                if (!chat.matchesTerminal(event.requestId)) return
                finishChat(eventContextKey, event.requestId, chatStream.value?.conversationId ?: activeConversationId, cancelled = true)
            }
            is ReaderUiEvent.Failed -> {
                if (!chat.matchesTerminal(event.requestId)) return
                chat.fail(event.error, event.isCostGuardError)
            }
            else -> return
        }
        publishState()
    }

    private suspend fun refreshGeneralTurn(firstUserId: String): Boolean {
        val record = chat.conversation ?: return false
        val index = record.messages.indexOfLast { it.id == firstUserId }
        if (index < 0) return false
        val turn = store.loadGeneralTurn(firstUserId).getOrNull() ?: return false
        if (chat.conversation === record) chat.conversation = record.copy(messages = record.messages.take(index) + turn)
        return true
    }

    private suspend fun finishChat(key: String, requestId: String, id: String, cancelled: Boolean) {
        val firstUserId = chat.complete()
        if (id.isNotBlank() && id == activeConversationId) {
            publishState()
            if (firstUserId == null || !refreshGeneralTurn(firstUserId)) {
                store.loadConversation(id, key).onSuccess { json ->
                    if (contextKey == key && activeConversationId == id && (json != null || cancelled && id == GENERAL_MAIN_STREAM_ID)) {
                        chat.conversation = json?.let(ChatConversationRecord::fromJson)
                    }
                }
            }
        }
        store.listAllConversations("").onSuccess { list ->
            allConversations = list.sortedByDescending { it.updatedAtMs }
        }
        chat.finish(requestId, cancelled)
    }

    private fun sendTarget(): ChatTarget? {
        if (chat.requestId != null || !chat.isLoaded(activeConversationId)) return null
        val targetId = GENERAL_MAIN_STREAM_ID
        val focusedSegId = selectedSegmentId
        val targetSegmentId = focusedSegId ?: pendingSegmentId
        return ChatTarget(
            key = contextKey,
            conversationId = targetId,
            clip = null,
            segmentId = targetSegmentId,
            manualSegment = focusedSegId == null && pendingSegmentId != null
        )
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

    private fun syncActiveChatPreviewForContext(targetContextKey: String, conversationId: String) {
        val preview = store.activeChatPreview(targetContextKey)
        chat.preview.replace(preview?.takeIf { it.conversationId.isNullOrBlank() || it.conversationId == conversationId })
    }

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
        drafts.generalConversationId = activeConversationId
        _state.value = buildUiState()
    }

    private fun buildUiState(): UnifiedChatUiState = UnifiedChatUiState(
        settings = settings,
        aiModelChoices = aiModelChoices,
        activeConversationId = activeConversationId,
        activeConversationTitle = "主对话",
        isNewConversation = isNewConversation,
        pendingManualSegment = pendingSegmentId != null,
        pendingSegmentDividerLabel = pendingSegmentDividerLabel,
        selectedSegmentId = selectedSegmentId,
        expandedSegmentIds = expandedSegmentIds,
        generalSearchQuery = generalSearchQuery,
        messages = chat.messages,
        allConversations = allConversations,
        conversationsLoading = conversationsLoading,
        conversationSearchQuery = conversationSearchQuery,
        conversationReady = chat.isLoaded(activeConversationId),
        currentDraft = draft,
        activeChatTask = chatStream.value,
        errorMessage = chat.errorFor(draft),
        costGuardMessage = chat.costGuard
    )
}
