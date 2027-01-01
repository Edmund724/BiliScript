package com.biliscript.android.ui.chat

import com.biliscript.mobile.chat.resolveModelChoices
import androidx.compose.runtime.Immutable
import com.biliscript.android.assistantMessageId
import com.biliscript.android.model.ActiveTaskItem
import com.biliscript.android.model.ChatConversationRecord
import com.biliscript.android.model.ChatMessageRecord
import com.biliscript.android.model.ConversationSummaryModel
import com.biliscript.android.model.GENERAL_CHAT_CONTEXT_KEY
import com.biliscript.android.model.GENERAL_MAIN_STREAM_ID
import com.biliscript.android.model.MobileSettings
import com.biliscript.android.model.ReaderUiEvent
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.navigation.ReaderRoute
import com.biliscript.android.ui.reader.ReaderWorkspaceController
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex

private val BVID_PATTERN = Regex("""BV[0-9A-Za-z]{10}""")

@Immutable
internal data class UnifiedChatUiState(
    val editorId: String,
    val settings: MobileSettings = MobileSettings(),
    val aiModelChoices: List<ChatModelChoice> = emptyList(),
    val activeConversationId: String = GENERAL_MAIN_STREAM_ID,
    val isNewConversation: Boolean = true,
    val pendingManualSegment: Boolean = false,
    val currentSegmentId: String? = null,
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

    private val activeConversationId = GENERAL_MAIN_STREAM_ID
    private var pendingSegmentId by drafts::pendingSegmentId
    private var selectedSegmentId by drafts::selectedSegmentId
    private var legacyGeneralMigrationStarted: Boolean = false
    private var allConversations: List<ConversationSummaryModel> = emptyList()
    private var conversationsLoading: Boolean = false
    private var conversationSearchQuery by drafts::conversationSearchQuery
    private var draft by drafts::general

    private val chat = ChatSessionEngine(
        store, scope, { _, _ -> drafts.generalQueue },
        isCurrent = { key, id -> video.value == null && contextKey == key && activeConversationId == id },
        onStarted = { _, task ->
            onRequestNotificationPermission()
            pendingSegmentId = null
            task.segmentId?.let(drafts::bindDraft)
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
        drafts.reader.attach(store.chatDrafts)
        if (pendingSegmentId == null) {
            chat.restorePreview(store.activeChatPreview(contextKey, activeConversationId, selectedSegmentId))
        }
        loadMainStream()
        scope.launch {
            state.map { it.editorId }.distinctUntilChanged().collectLatest {
                drafts.generalInput.collect { if (state.value.currentDraft != it) publishState() }
            }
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

    private val currentSegmentId: String?
        get() = pendingSegmentId ?: selectedSegmentId ?: chatStream.value?.segmentId ?: findLatestGeneralSegmentId(chat.messages)

    private fun switchGeneralSegment(selected: String?) {
        returnToGeneralChat()
        if (selected == null && pendingSegmentId != null) return
        if (currentSegmentId != selected) {
            chat.reset(keepConversation = true)
            drafts.selectDraft(selected)
        }
        selectedSegmentId = selected
        pendingSegmentId = if (selected == null) newSegmentId() else null
        if (selected != null) {
            attachPreview(selected)
            loadMainStream()
        }
        publishState()
    }

    fun startNewGeneralConversation() = switchGeneralSegment(null)

    fun selectGeneralSegment(segmentId: String) = switchGeneralSegment(segmentId)

    fun deleteGeneralSegment(segmentId: String) {
        val target = segmentId.trim()
        if (target.isEmpty() || store.chatBusy(contextKey, activeConversationId)) return
        scope.launch {
            val current = chat.conversation ?: store.loadConversation(GENERAL_MAIN_STREAM_ID, contextKey)
                .getOrNull()?.let(ChatConversationRecord::fromJson) ?: return@launch
            val kept = current.messages.filterNot { it.generalSegmentId() == target }
            if (kept.size == current.messages.size) return@launch
            val updated = current.copy(updatedAt = System.currentTimeMillis(), messages = kept)
            store.saveConversation(updated.toJson()).onSuccess {
                if (currentSegmentId == target) {
                    drafts.forgetSegment(target)
                    drafts.selectDraft(findLatestGeneralSegmentId(kept))
                    selectedSegmentId = null
                    chat.clearTurnError()
                } else drafts.forgetSegment(target)
                chat.conversation = updated
                publishState()
                refreshAllConversations()
            }
        }
    }

    fun returnToGeneralChat() {
        val reader = video.value ?: return
        reader.close()
        video.value = null
        drafts.reader.session = null
        drafts.reader.pendingTranscription = null
    }

    fun openVideoConversation(summary: ConversationSummaryModel) {
        openVideoForChat(
            ReaderRoute(
                input = resolveVideoInputFromSummary(summary),
                clipKey = summary.contextKey,
                conversationId = summary.id
            )
        )
    }

    fun deleteVideoConversation(summary: ConversationSummaryModel) {
        val targetContextKey = summary.contextKey
        if (store.chatBusy(targetContextKey, summary.id)) return
        scope.launch {
            store.deleteConversation(summary.id, targetContextKey).getOrElse { return@launch }
            drafts.reader.forgetConversation(targetContextKey, summary.id)
            val reader = video.value
            if (reader != null && reader.state.value.session.clipKey == targetContextKey) {
                if (reader.state.value.session.conversationId == summary.id) reader.startNewConversation()
                reader.refreshConversations()
            }
            allConversations = allConversations.filterNot { it.id == summary.id && it.contextKey == targetContextKey }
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
        val legacy = list.filter {
            it.contextKey == contextKey && !it.isVideoContext && it.id.isNotBlank() && it.id != GENERAL_MAIN_STREAM_ID
        }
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
            val legacyRecord = store.loadConversation(summary.id, contextKey)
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
            store.saveConversation(merged.toJson()).getOrElse {
                legacyGeneralMigrationStarted = false
                return
            }
            chat.conversation = merged
        }
        for (id in migratedIds) {
            store.deleteConversation(id, contextKey)
        }
        if (migratedIds.isNotEmpty()) {
            allConversations = allConversations.filterNot { it.contextKey == contextKey && it.id in migratedIds }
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

    fun followUpActions() = chat.followUpActions(
        ChatTarget(contextKey, activeConversationId, null, segmentId = selectedSegmentId ?: pendingSegmentId),
        { draft }, ::updateDraft
    )

    fun sendMessage() {
        val target = sendTarget() ?: return
        chat.send(target, draft, null) { draft = it }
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

    private fun attachPreview(segment: String) {
        if (chat.requestId == null) chat.restorePreview(store.activeChatPreview(contextKey, activeConversationId, segment))
    }

    private fun loadMainStream() {
        conversationLoadJob?.cancel()
        conversationLoadJob = scope.launch {
            chat.reload(contextKey, activeConversationId, selected = { true }) { json ->
                if (json == null) chat.conversation = null
                if (pendingSegmentId == null) currentSegmentId?.let { segment ->
                    drafts.bindDraft(segment)
                    attachPreview(segment)
                }
            }
            publishState()
        }
    }

    private suspend fun handleContextEvent(eventContextKey: String, event: ReaderUiEvent) {
        if (eventContextKey != contextKey) return
        when (event) {
            is ReaderUiEvent.Snapshot -> {
                val task = event.snapshot.activeTasks.firstOrNull {
                    it.kind == "chat" && (it.requestId == chat.requestId ||
                        (chat.requestId == null && it.segmentId == currentSegmentId))
                } ?: return
                chat.restorePreview(task)
            }
            is ReaderUiEvent.Progress -> {
                if (chat.requestId == event.requestId) chat.preview.progress(event.message)
                return
            }
            is ReaderUiEvent.ChatStream -> {
                if (event.frame.eventType != "done") {
                    if (chat.requestId == null) currentSegmentId?.let(::attachPreview)
                    if (event.requestId != chat.requestId) return
                    chat.acceptFrame(event.frame, event.offset)
                    return
                }
                finishChat(event.requestId, cancelled = false)
            }
            is ReaderUiEvent.Cancelled -> finishChat(event.requestId, cancelled = true)
            is ReaderUiEvent.Failed -> {
                if (chat.matchesTerminal(event.requestId)) chat.fail(event.error, event.isCostGuardError)
                else refreshBackgroundTurn()
            }
            else -> return
        }
        publishState()
    }

    private fun refreshBackgroundTurn() {
        if (pendingSegmentId == null && selectedSegmentId == null) selectedSegmentId = currentSegmentId
        loadMainStream()
    }

    private suspend fun refreshGeneralTurn(firstUserId: String): Boolean {
        val record = chat.conversation ?: return false
        val index = record.messages.indexOfLast { it.id == firstUserId }
        if (index < 0 || record.messages.drop(index).any { it.generalSegmentId() != record.messages[index].generalSegmentId() }) return false
        val turn = store.loadGeneralTurn(firstUserId).getOrNull() ?: return false
        if (chat.conversation === record) chat.conversation = record.copy(messages = record.messages.take(index) + turn)
        return true
    }

    private suspend fun finishChat(requestId: String, cancelled: Boolean) {
        if (!chat.matchesTerminal(requestId)) return refreshBackgroundTurn()
        val firstUserId = chat.complete()
        if (firstUserId == null || !refreshGeneralTurn(firstUserId)) {
            if (!chat.matchesTerminal(requestId)) return refreshBackgroundTurn()
            chat.reload(contextKey, activeConversationId, selected = { chat.matchesTerminal(requestId) }) { json ->
                if (json == null) chat.conversation = null
            }
        }
        if (!chat.matchesTerminal(requestId)) return
        val segment = chat.messages.lastOrNull { it.id == assistantMessageId(requestId) }?.generalSegmentId()
        if (segment != null) {
            if (segment != findLatestGeneralSegmentId(chat.messages)) selectedSegmentId = segment
            drafts.bindGeneralQueue(segment)
        }
        chat.finish(requestId, cancelled)
        refreshAllConversations()
    }

    private fun sendTarget(): ChatTarget? {
        if (chat.requestId != null || !chat.isLoaded(activeConversationId)) return null
        val targetId = GENERAL_MAIN_STREAM_ID
        val focusedSegId = selectedSegmentId
        val targetSegmentId = focusedSegId ?: pendingSegmentId ?: if (chat.messages.isEmpty()) newSegmentId() else null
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

    private fun publishState() {
        _state.value = buildUiState()
    }

    private fun buildUiState(): UnifiedChatUiState = UnifiedChatUiState(
        settings = settings,
        aiModelChoices = aiModelChoices,
        activeConversationId = activeConversationId,
        isNewConversation = pendingSegmentId != null || chat.messages.isEmpty(),
        pendingManualSegment = pendingSegmentId != null,
        currentSegmentId = currentSegmentId,
        editorId = drafts.generalEditorId,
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
