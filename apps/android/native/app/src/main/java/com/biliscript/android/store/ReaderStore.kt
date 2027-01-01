package com.biliscript.android.store

import com.biliscript.android.model.readActiveTask
import android.content.Context
import com.biliscript.android.LocalNetworkFailure
import com.biliscript.android.ReaderHost
import com.biliscript.android.asrRecoveries
import com.biliscript.android.UiBootstrapPrefs
import com.biliscript.android.VideoOpenMode
import com.biliscript.android.VideoOpening
import com.biliscript.android.auth.BiliAuthManager
import com.biliscript.android.auth.BiliCredentialStore
import com.biliscript.mobile.me.parsePersonalFolders
import com.biliscript.mobile.me.parsePersonalLibraryPage
import com.biliscript.mobile.me.parseWatchHistoryPage
import com.biliscript.android.export.ArtifactExporter
import com.biliscript.android.model.VideoClip
import com.biliscript.android.model.isAiProviderConfigured
import com.biliscript.android.ui.chat.SegmentDraft
import com.biliscript.mobile.reader.ConversationDrafts
import com.biliscript.android.ui.home.BiliCoverImageLoader
import com.biliscript.mobile.settings.AboutInfoModel
import com.biliscript.android.model.ActiveTaskItem
import com.biliscript.android.model.ChatMessageRecord
import com.biliscript.mobile.me.AuthAccountState
import com.biliscript.android.model.ConversationSummaryModel
import com.biliscript.android.model.toJson
import com.biliscript.mobile.core.ReadingInput
import com.biliscript.mobile.core.decodeOfficialSummary
import com.biliscript.mobile.reader.HighlightItem
import com.biliscript.mobile.reader.OfficialSummary
import com.biliscript.android.model.HistoryItem
import com.biliscript.android.model.MobileSettings
import com.biliscript.android.model.OverviewAnalysisModel
import com.biliscript.android.model.PersonalFolderItem
import com.biliscript.android.model.PersonalLibraryItem
import com.biliscript.android.model.PersonalLibraryPage
import com.biliscript.android.model.ProviderFamily
import com.biliscript.android.model.ProviderInput
import com.biliscript.android.model.ProviderItem
import com.biliscript.android.model.ProviderTestResult
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderSnapshotModel
import com.biliscript.android.model.SubtitleTaskKind
import com.biliscript.android.model.ReaderThemeMode
import com.biliscript.android.model.ReaderUiEvent
import com.biliscript.android.model.ReleaseCheckResultModel
import com.biliscript.android.model.ThinkingView
import com.biliscript.android.model.SettingsOptions
import com.biliscript.android.model.TranslationLanguageView
import com.biliscript.android.model.readerJson
import com.biliscript.android.model.TransferPreview
import com.biliscript.android.model.WatchHistoryCursor
import com.biliscript.android.model.WatchHistoryPage
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.mapNotNull
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import com.biliscript.android.model.applyPatch
import com.biliscript.android.model.fromJson
import com.biliscript.android.model.listFromJsonArray

internal class ReaderStore(
    private val context: Context,
    val host: ReaderHost,
    private val bootstrapPrefs: UiBootstrapPrefs,
    val authManager: BiliAuthManager = BiliAuthManager(context, BiliCredentialStore(host.storage))
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    val chatDrafts = ConversationDrafts<SegmentDraft>()
    private data class ChatTopic(val key: String, val conversationId: String, val segmentId: String?)
    private val startingChats = ConcurrentHashMap<ChatTopic, ActiveTaskItem>()
    val quizzes = QuizProgressStore(context.applicationContext, host.storage.history, scope)
    private val settingsMutex = Mutex()
    private val transfer = AtomicReference<TransferPreview?>()
    private val backgroundEdits = Mutex()

    private val _settings: MutableStateFlow<MobileSettings>
    private val _aiProviders = MutableStateFlow<List<ProviderItem>>(emptyList())
    val aiProviders = _aiProviders.asStateFlow()
    private val _settingsLoaded = MutableStateFlow(false)
    private val _snapshot: MutableStateFlow<ReaderSnapshotModel?>
    private val _history = MutableStateFlow<List<HistoryItem>>(emptyList())
    private val historyMutex = Mutex()
    private var historyKeyword = ""
    private val _homeBookshelfView = MutableStateFlow(bootstrapPrefs.readHomeBookshelfView())
    private val _videoOpening = MutableStateFlow(bootstrapPrefs.readVideoOpening())
    val videoOpening = _videoOpening.asStateFlow()
    private val _cacheBytes = MutableStateFlow(0L)
    private val _uiEvents = MutableSharedFlow<ReaderUiEvent>(extraBufferCapacity = 64)

    val settings: StateFlow<MobileSettings>
    val settingsLoaded: StateFlow<Boolean> = _settingsLoaded.asStateFlow()
    val snapshot: StateFlow<ReaderSnapshotModel?>
    val history: StateFlow<List<HistoryItem>> = _history.asStateFlow()
    val homeBookshelfView: StateFlow<Boolean> = _homeBookshelfView.asStateFlow()
    val cacheBytes: StateFlow<Long> = _cacheBytes.asStateFlow()
    val accountState: StateFlow<AuthAccountState> = authManager.accountState
    val uiEvents: SharedFlow<ReaderUiEvent> = _uiEvents.asSharedFlow()

    init {
        val bootstrap = bootstrapPrefs.read()
        _settings = MutableStateFlow(
            MobileSettings(
                onboarded = bootstrap.onboarded,
                readerTheme = ReaderThemeMode.fromWire(bootstrap.readerTheme),
                readerPalette = ReaderPalette.fromWire(bootstrap.readerPalette)
            )
        )
        settings = _settings.asStateFlow()
        _snapshot = MutableStateFlow(host.state.value?.snapshotModel)
        snapshot = _snapshot.asStateFlow()

        scope.launch {
            host.state.collect { syncSnapshot() }
        }
        scope.launch {
            host.events.collect { event ->
                ReaderUiEvent.fromReaderEvent(event)?.let { _uiEvents.emit(it) }
            }
        }
        scope.launch(Dispatchers.IO) {
            val _ = runCatching { ArtifactExporter.cleanExpiredExports(context) }
            val _ = runCatching { host.storage.feedback.expire() }
            val _ = runCatching { host.storage.asrRecoveries() }
        }
    }

    suspend fun refreshSettings(): Result<MobileSettings> = safeCall {
        settingsMutex.withLock {
            fetchSettingsLocked()
        }
    }


    suspend fun updateSettings(patch: JSONObject): Result<MobileSettings> = safeCall {
        settingsMutex.withLock {
            val previous = _settings.value
            val optimistic = previous.applyPatch(patch)
            _settings.value = optimistic
            bootstrapPrefs.syncFromSettings(patch)
            try {
                host.dispatch("saveSettings", JSONArray().put(patch))
            } catch (error: Throwable) {
                _settings.value = previous
                syncBootstrapFromSettings(previous)
                throw error
            }
            val refreshed = fetchSettingsLocked()
            if (patch.has("videoCacheMaxMb")) {
                refreshCacheBytes()
                refreshHistory()
            }
            refreshed
        }
    }

    suspend fun getTranslationLanguageView(source: String?, preferred: String): Result<TranslationLanguageView> = safeCall {
        val args = JSONArray().put(source ?: JSONObject.NULL).put(preferred)
        readerJson.decodeFromString<TranslationLanguageView>(host.dispatch("getTranslationLanguageView", args))
    }

    suspend fun getThinkingView(
        provider: ProviderItem,
        model: String,
        level: String
    ): Result<ThinkingView> = safeCall {
        val input = JSONObject()
            .put("presetId", provider.presetId)
            .put("baseUrl", provider.baseUrl)
            .put("model", model)
            .put("level", level)
        readerJson.decodeFromString<ThinkingView>(host.dispatch("getThinkingView", JSONArray().put(input)))
    }

    fun saveChatThinkingLevel(level: String, onFailure: () -> Unit) {
        enqueueEdit {
            updateSettings(JSONObject().put("chatThinkingLevel", level)).onFailure {
                withContext(Dispatchers.Main) { onFailure() }
            }
        }
    }

    fun saveChatModel(providerId: String, model: String, onFailure: () -> Unit) {
        enqueueEdit {
            updateSettings(
                JSONObject().put("defaultModel", providerId).put("defaultAiModel", model)
            ).onFailure {
                withContext(Dispatchers.Main) { onFailure() }
            }
        }
    }

    suspend fun completeOnboarding(): Result<MobileSettings> = safeCall {
        settingsMutex.withLock {
            val current = if (_settingsLoaded.value) _settings.value else fetchSettingsLocked()
            if (current.onboarded) return@withLock current
            val useReader = isAiProviderConfigured(_aiProviders.value, current)
            val patch = JSONObject().put("onboarded", true)

            // 导航观察 onboarded，保存成功并确定打开方式后才能发布完成状态。
            host.dispatch("saveSettings", JSONArray().put(patch))
            if (useReader) setVideoOpening(VideoOpening(VideoOpenMode.READER))
            current.applyPatch(patch).also { _settings.value = it }
        }
    }

    private fun syncSnapshot() {
        _snapshot.update { host.state.value?.snapshotModel }
    }

    fun setVideoOpening(value: VideoOpening) {
        bootstrapPrefs.writeVideoOpening(value)
        _videoOpening.value = value
    }

    suspend fun resolveReadingInput(input: String): Result<ReadingInput> = safeCall { host.resolveReadingInput(input) }

    suspend fun readForShare(input: String): Result<VideoClip> = safeCall { host.readForShare(input) }

    suspend fun openVideo(input: String, expectedClip: String? = null): Result<ReaderSnapshotModel> = safeCall {
        val opened = host.open(input, expectedClip).snapshotModel ?: error("无法解析视频快照，请重试。")
        syncSnapshot()
        opened
    }

    suspend fun pasteVideoFromClipboard(): Result<String> = safeCall {
        val raw = host.dispatch("pasteVideo", JSONArray())
        JSONArray("[$raw]").getString(0)
    }

    suspend fun refreshHistory(keyword: String? = null): Result<List<HistoryItem>> = safeCall {
        historyMutex.withLock {
            if (keyword != null) historyKeyword = keyword
            val raw = host.dispatch("listHistory", JSONArray().put(historyKeyword))
            val pending = host.storage.asrRecoveries()
            HistoryItem.listFromJson(raw).map { item ->
                item.copy(unfinishedAsr = item.clipKey in pending)
            }.also { _history.value = it }
        }
    }

    suspend fun deleteHistory(clipKey: String): Result<Unit> = safeCall {
        historyMutex.withLock {
            host.dispatch("deleteHistory", JSONArray().put(clipKey))
            _history.update { current -> current.filterNot { it.clipKey == clipKey } }
        }
        refreshCacheBytes()
    }

    suspend fun listPresets(family: ProviderFamily): Result<List<ProviderItem>> = safeCall {
        val raw = host.dispatch("listPresets", JSONArray().put(family.wireValue))
        ProviderItem.listFromJsonArray(JSONArray(raw))
    }

    suspend fun listProviders(family: ProviderFamily): Result<List<ProviderItem>> = safeCall {
        val raw = host.dispatch("listProviders", JSONArray().put(family.wireValue))
        ProviderItem.listFromJsonArray(JSONArray(raw))
    }

    suspend fun saveProviders(
        family: ProviderFamily,
        providers: List<ProviderInput>
    ): Result<List<ProviderItem>> = safeCall {
        val payload = JSONArray().apply { providers.forEach { put(it.toJson()) } }
        val raw = host.dispatch("saveProviders", JSONArray().put(family.wireValue).put(payload))
        val saved = ProviderItem.listFromJsonArray(JSONArray(raw))
        refreshSettings()
        if (family == ProviderFamily.AI) _aiProviders.value = saved
        saved
    }

    suspend fun deleteProvider(family: ProviderFamily, id: String): Result<List<ProviderItem>> = safeCall {
        val raw = host.dispatch("deleteProvider", JSONArray().put(family.wireValue).put(id))
        val remaining = ProviderItem.listFromJsonArray(JSONArray(raw))
        refreshSettings()
        if (family == ProviderFamily.AI) _aiProviders.value = remaining
        remaining
    }

    suspend fun testProvider(
        family: ProviderFamily,
        input: ProviderInput
    ): Result<ProviderTestResult> = safeCall {
        try {
            val raw = host.dispatch("testProvider", JSONArray().put(family.wireValue).put(input.toJson()))
            ProviderTestResult.fromJson(JSONObject(raw))
        } catch (local: LocalNetworkFailure) {
            ProviderTestResult(
                ok = false,
                error = local.message,
                isLocalNetworkError = true
            )
        }
    }

    suspend fun listModels(input: ProviderInput): Result<List<String>> = safeCall {
        val raw = host.dispatch("listModels", JSONArray().put(input.toJson()))
        val array = JSONArray(raw)
        buildList(array.length()) {
            for (index in 0 until array.length()) {
                val model = array.optString(index).trim()
                if (model.isNotEmpty()) add(model)
            }
        }
    }

    suspend fun importSettingsJson(
        text: String,
        onSkippedSearchProviders: (Int) -> Unit = {}
    ): Result<MobileSettings> = safeCall {
        val report = host.dispatch("importSettings", JSONArray().put(text))
        val skipped = if (report == "null") 0 else JSONObject(report).optInt("skippedSearchProviders")
        val refreshed = settingsMutex.withLock { fetchSettingsLocked(refreshProviders = true) }
        refreshCacheBytes()
        refreshHistory()
        refreshed to skipped
    }.map { (refreshed, skipped) ->
        if (skipped > 0) onSkippedSearchProviders(skipped)
        refreshed
    }

    suspend fun previewTransfer(text: String, expiresAtMillis: Long): Result<TransferPreview> {
        val token = UUID.randomUUID().toString()
        try {
            val preview = safeCall {
                val args = JSONArray().put(token).put(text).put(expiresAtMillis)
                TransferPreview.fromJson(token, JSONArray(host.dispatch("previewTransfer", args)))
            }
            preview.onSuccess { transfer.set(it) }.onFailure { discardTransfer(token) }
            return preview
        } catch (cancelled: CancellationException) {
            discardTransfer(token)
            throw cancelled
        }
    }

    private fun discardTransfer(token: String) {
        scope.launch {
            safeCall { host.dispatch("cancelTransfer", JSONArray().put(token)) }
        }
    }

    fun cancelTransfer(preview: TransferPreview) {
        if (transfer.compareAndSet(preview, null)) discardTransfer(preview.token)
    }

    suspend fun confirmTransfer(
        preview: TransferPreview,
        selected: Set<Int>,
        replacements: Set<Int>
    ): Result<Boolean> = safeCall {
        settingsMutex.withLock {
            check(transfer.compareAndSet(preview, null)) { "接收会话已结束，请重新接收凭据。" }
            val args = JSONArray().put(preview.token).put(JSONArray(selected)).put(JSONArray(replacements))
            host.dispatch("confirmTransfer", args)
            safeCall { fetchSettingsLocked(refreshProviders = true) }.isSuccess
        }
    }

    suspend fun exportRedactedSettingsJson(): Result<String> = safeCall {
        host.dispatch("exportSettings", JSONArray())
    }

    suspend fun loadAboutInfo(): Result<AboutInfoModel> = safeCall {
        val raw = host.dispatch("getAboutInfo", JSONArray())
        readerJson.decodeFromString<AboutInfoModel>(raw)
    }

    suspend fun checkForUpdates(currentVersion: String): Result<ReleaseCheckResultModel> = safeCall {
        val raw = host.dispatch("checkUpdate", JSONArray().put(currentVersion))
        ReleaseCheckResultModel.fromJson(JSONObject(raw))
    }

    fun setHomeBookshelfView(enabled: Boolean) {
        _homeBookshelfView.value = enabled
        bootstrapPrefs.writeHomeBookshelfView(enabled)
    }

    suspend fun refreshCacheBytes(): Result<Long> = safeCall {
        val bytes = host.dispatch("cacheBytes", JSONArray()).trim().toLong()
        _cacheBytes.value = bytes
        bytes
    }

    suspend fun clearDerivedCache(): Result<Long> = safeCall {
        historyMutex.withLock {
            host.dispatch("clearCache", JSONArray())
            _history.value = emptyList()
        }
        withContext(Dispatchers.IO) {
            val _ = runCatching { ArtifactExporter.cleanExpiredExports(context) }
            val _ = runCatching { BiliCoverImageLoader.clearCache(context) }
        }
        val bytes = host.dispatch("cacheBytes", JSONArray()).trim().toLong()
        _cacheBytes.value = bytes
        bytes
    }

    suspend fun loadSubtitles(clipKey: String, trackId: String? = null): Result<String> = safeCall {
        host.loadSubtitles(clipKey, trackId)
    }

    suspend fun loadCommunity(clipKey: String): Result<JSONObject> = safeCall {
        val raw = host.dispatch("loadCommunity", JSONArray().put(clipKey)).trim()
        if (raw.isEmpty() || raw == "null") JSONObject() else JSONObject(raw)
    }

    suspend fun loadOfficialSummary(clipKey: String): OfficialSummary? = safeCall {
        decodeOfficialSummary(host.dispatch("loadOfficialSummary", JSONArray().put(clipKey)))
    }.getOrNull()

    suspend fun loadOverview(clipKey: String): Result<OverviewAnalysisModel?> = safeCall {
        val raw = host.dispatch("loadOverview", JSONArray().put(clipKey)).trim()
        if (raw.isEmpty() || raw == "null") null else OverviewAnalysisModel.fromJson(JSONObject(raw))
    }

    suspend fun startTask(taskJson: JSONObject): Result<Unit> = safeCall {
        host.dispatch("startTask", JSONArray().put(taskJson))
    }

    suspend fun startSubtitleTask(
        kind: SubtitleTaskKind,
        clipKey: String,
        requestId: String,
        providerId: String? = null,
        language: String? = null,
        resumeAt: Long? = null
    ): Result<Unit> {
        val payload = JSONObject()
            .put("kind", kind.wire)
            .put("clipKey", clipKey)
            .put("requestId", requestId)
            .apply {
                if (!providerId.isNullOrBlank()) put("providerId", providerId)
                if (!language.isNullOrBlank()) put("language", language)
                if (resumeAt != null) put("resumeAt", resumeAt)
            }
        return startTask(payload)
    }

    suspend fun discardAsrRecovery(clipKey: String, updatedAt: Long): Result<Unit> = safeCall {
        host.dispatch("discardAsrRecovery", JSONArray().put(clipKey).put(updatedAt))
        syncSnapshot()
        refreshHistory()
        refreshCacheBytes()
    }

    suspend fun startTranslationTask(
        clipKey: String,
        requestId: String,
        targetLanguage: String,
        trackId: String? = null
    ): Result<Unit> {
        val payload = JSONObject()
            .put("kind", "translation")
            .put("clipKey", clipKey)
            .put("requestId", requestId)
            .put("targetLanguage", targetLanguage)
            .apply {
                if (!trackId.isNullOrBlank()) put("trackId", trackId)
            }
        return startTask(payload)
    }

    suspend fun cancelTask(clipKey: String, requestId: String): Result<Unit> = safeCall {
        val payload = JSONObject()
            .put("clipKey", clipKey)
            .put("requestId", requestId)
        host.dispatch("cancelTask", JSONArray().put(payload))
    }

    fun saveHighlightsInBackground(clipKey: String, highlights: List<HighlightItem>) {
        enqueueEdit {
            safeCall {
                val array = JSONArray().apply { highlights.forEach { put(it.toJson()) } }
                host.dispatch("saveHighlights", JSONArray().put(clipKey).put(array))
            }
        }
    }

    private fun enqueueEdit(save: suspend () -> Unit) {
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            backgroundEdits.withLock { save() }
        }
    }

    suspend fun listAllConversations(keyword: String = ""): Result<List<ConversationSummaryModel>> = safeCall {
        val raw = host.dispatch("listAllConversations", JSONArray().put(keyword))
        ConversationSummaryModel.listFromJson(raw)
    }

    suspend fun listConversations(
        contextKey: String? = null,
        keyword: String = ""
    ): Result<List<ConversationSummaryModel>> = safeCall {
        val args = JSONArray().put(contextKey).put(keyword)
        val raw = host.dispatch("listConversations", args)
        ConversationSummaryModel.listFromJson(raw)
    }

    suspend fun loadConversation(id: String, contextKey: String? = null): Result<JSONObject?> = safeCall {
        val args = JSONArray().put(id).apply {
            if (!contextKey.isNullOrBlank()) put(contextKey)
        }
        val raw = host.dispatch("loadConversation", args).trim()
        if (raw.isEmpty() || raw == "null") null else JSONObject(raw)
    }

    suspend fun loadGeneralTurn(firstUserId: String): Result<List<ChatMessageRecord>?> = safeCall {
        host.storage.latestGeneralTurn(firstUserId)?.let { ChatMessageRecord.listFromJsonArray(JSONArray(it)) }
    }

    suspend fun loadGeneralSegment(id: String?): Result<JSONObject?> = safeCall {
        host.storage.history.loadGeneralSegment(id)?.let(::JSONObject)
    }

    suspend fun generalTopics() = safeCall { host.storage.generalTopics() }

    suspend fun mergeLegacy(ids: List<String>) = safeCall {
        host.storage.mergeLegacy(ids)
        host.scheduleGeneralIndex()
    }

    suspend fun deleteGeneralSegment(id: String) = safeCall {
        host.storage.deleteGeneralSegment(id).also { if (it) host.scheduleGeneralIndex() }
    }

    suspend fun saveConversation(conversation: JSONObject): Result<Unit> = safeCall {
        host.dispatch("saveConversation", JSONArray().put(conversation))
    }

    suspend fun deleteConversation(id: String, contextKey: String? = null): Result<Unit> = safeCall {
        val args = JSONArray().put(id).apply {
            if (!contextKey.isNullOrBlank()) put(contextKey)
        }
        host.dispatch("deleteConversation", args)
    }

    suspend fun queryPersonalFolders(): Result<List<PersonalFolderItem>> = safeCall {
        val raw = host.dispatch(
            "queryPersonalLibrary",
            JSONArray().put(JSONObject().put("source", "folders"))
        )
        parsePersonalFolders(raw)
    }

    suspend fun queryFolderPreview(folder: PersonalFolderItem): Result<List<PersonalLibraryItem>> = safeCall {
        val raw = host.dispatch("queryFolderPreview", JSONArray().put(folder.id).put(folder.kind))
        parsePersonalLibraryPage(raw).items
    }

    suspend fun queryPersonalLibraryPage(
        source: String,
        folderIdentifier: String? = null,
        page: Int = 1,
        pageSize: Int = 20,
        keyword: String = ""
    ): Result<PersonalLibraryPage> = safeCall {
        val query = JSONObject()
            .put("source", source)
            .put("page", page)
            .put("pageSize", pageSize)
            .apply {
                if (!folderIdentifier.isNullOrBlank()) put("folder", folderIdentifier)
                if (keyword.isNotBlank()) put("keyword", keyword)
            }
        val raw = host.dispatch("queryPersonalLibrary", JSONArray().put(query))
        parsePersonalLibraryPage(raw)
    }

    suspend fun queryWatchHistoryPage(
        cursor: WatchHistoryCursor? = null,
        pageSize: Int = 20,
        keyword: String = ""
    ): Result<WatchHistoryPage> = safeCall {
        val query = JSONObject()
            .put("pageSize", pageSize)
            .apply {
                if (cursor != null) {
                    put("max", cursor.max)
                    put("viewAt", cursor.viewAt)
                    if (cursor.business.isNotBlank()) put("business", cursor.business)
                }
                if (keyword.isNotBlank()) put("keyword", keyword)
            }
        val raw = host.dispatch("queryWatchHistory", JSONArray().put(query))
        parseWatchHistoryPage(raw)
    }

    fun chatBusy(key: String, id: String, segmentId: String? = null): Boolean =
        startingChats.keys.any { it.key == key && it.conversationId == id && (segmentId == null || it.segmentId == segmentId) } ||
            host.chatBusy(key, id, segmentId)

    fun beginChatStart(key: String, task: ActiveTaskItem): Boolean {
        val topic = ChatTopic(key, checkNotNull(task.conversationId), task.segmentId)
        if (startingChats.putIfAbsent(topic, task) != null) return false
        if (!host.chatBusy(key, topic.conversationId, topic.segmentId)) return true
        startingChats.remove(topic, task)
        return false
    }

    fun endChatStart(key: String, task: ActiveTaskItem) {
        startingChats.remove(ChatTopic(key, checkNotNull(task.conversationId), task.segmentId), task)
    }

    fun activeChatPreview(contextKey: String, conversationId: String? = null, segmentId: String? = null): ActiveTaskItem? =
        host.activeChatPreview(contextKey, conversationId, segmentId)?.let(::readActiveTask)
            ?: startingChats.entries.singleOrNull { (topic, _) ->
                topic.key == contextKey && (conversationId == null || topic.conversationId == conversationId) &&
                    (segmentId == null || topic.segmentId == segmentId)
            }?.value

    fun subscribeClip(clipKey: String): Flow<ReaderUiEvent> =
        host.subscribe(clipKey).mapNotNull(ReaderUiEvent::fromReaderEvent)

    fun close() {
        scope.cancel()
    }

    private suspend fun fetchSettingsLocked(refreshProviders: Boolean = !_settingsLoaded.value): MobileSettings {
        val raw = host.dispatch("getSettings", JSONArray())
        val options = if (_settingsLoaded.value) _settings.value.options else {
            readerJson.decodeFromString<SettingsOptions>(host.dispatch("getSettingsOptions", JSONArray()))
        }
        val parsed = MobileSettings.fromJson(JSONObject(raw), options)
        if (refreshProviders) {
            listProviders(ProviderFamily.AI).onSuccess {
                _aiProviders.value = it
            }.onFailure { error ->
                if (_videoOpening.value == null) throw error
            }
        }
        _settings.value = parsed
        if (_videoOpening.value == null) {
            val configured = isAiProviderConfigured(_aiProviders.value, parsed)
            setVideoOpening(if (configured) VideoOpening(VideoOpenMode.READER) else VideoOpening())
        }
        _settingsLoaded.value = true
        syncBootstrapFromSettings(parsed)
        return parsed
    }

    private fun syncBootstrapFromSettings(value: MobileSettings) {
        bootstrapPrefs.syncFromSettings(
            JSONObject()
                .put("readerTheme", value.readerTheme.wireValue)
                .put("readerPalette", value.readerPalette.wireValue)
                .put("onboarded", value.onboarded)
        )
    }

    private suspend inline fun <T> safeCall(crossinline block: suspend () -> T): Result<T> = try {
        Result.success(withContext(Dispatchers.Default) { block() })
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (error: Throwable) {
        Result.failure(error)
    }
}
