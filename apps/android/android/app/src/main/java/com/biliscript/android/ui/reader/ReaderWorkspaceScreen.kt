package com.biliscript.android.ui.reader

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.horizontalScroll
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
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.EditNote
import androidx.compose.material.icons.rounded.KeyboardArrowDown
import androidx.compose.material.icons.rounded.OpenInFull
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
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
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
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
import com.biliscript.android.model.OverviewAnalysisModel
import com.biliscript.android.model.OverviewQuote
import com.biliscript.android.model.ProviderFamily
import com.biliscript.android.model.ReaderSnapshotModel
import com.biliscript.android.model.ReaderUiEvent
import com.biliscript.android.model.SubtitleCue
import com.biliscript.android.model.VideoPageItem
import com.biliscript.android.openPlayer
import com.biliscript.android.playbackUri
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.chat.ChatComposerDraft
import com.biliscript.android.ui.chat.ChatModelChoice
import com.biliscript.android.ui.chat.ChatPanelInput
import com.biliscript.android.ui.chat.expandSlashSkillPrompt
import com.biliscript.android.ui.chat.resolveModelChoices
import com.biliscript.android.ui.chat.toMeta
import com.biliscript.android.ui.navigation.LocalRequestNotificationPermission
import com.biliscript.android.ui.navigation.ReaderRoute
import com.biliscript.android.ui.navigation.findActivity
import com.biliscript.android.ui.navigation.taskKindToInitialTab
import com.biliscript.android.ui.richmedia.RichMediaSandboxEngine
import com.biliscript.android.ui.theme.BiliPrimaryButton
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.BiliSegmentOption
import com.biliscript.android.ui.theme.BiliSegmentedControl
import com.biliscript.android.ui.theme.BiliSurfaceCard
import com.biliscript.android.ui.theme.BiliTouchIconButton
import com.biliscript.android.ui.theme.tabularNumberStyle
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.withLock
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

internal const val WIDE_SPLIT_DEFAULT = 0.5f
internal const val WIDE_SPLIT_MIN = 0.30f
internal const val WIDE_SPLIT_MAX = 0.70f

private enum class InlineSubpage {
    NONE,
    NOTES,
    CONVERSATION_HISTORY
}

private data class PendingOverviewRequest(
    val clipKey: String,
    val forceRefresh: Boolean,
    val costConfirmed: Boolean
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
    panelSlots: ReaderPanelSlots = remember { ReaderPanelSlots() }
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val requestNotificationPermission = LocalRequestNotificationPermission.current
    val sessionObserver = LocalReaderSessionObserver.current
    val conversationTextObserver = LocalReaderConversationTextObserver.current
    val navigationMutex = LocalReaderNavigationMutex.current
    val snapshot by store.snapshot.collectAsState()
    val settings by store.settings.collectAsState()
    val settingsLoaded by store.settingsLoaded.collectAsState()

    LaunchedEffect(Unit) {
        RichMediaSandboxEngine.prewarm(context)
    }

    LaunchedEffect(settingsLoaded) {
        if (!settingsLoaded) {
            store.refreshSettings()
        }
    }

    var session by rememberSaveable(stateSaver = ReaderSessionState.Saver) {
        mutableStateOf(ReaderSessionState.fromRoute(route))
    }

    // Keep session synchronized when caller routes a different video, tab, or conversation.
    LaunchedEffect(route.input, route.clipKey, route.initialTab, route.conversationId, route.isNewConversation) {
        val incoming = ReaderSessionState.fromRoute(route)
        val sameVideo = (incoming.clipKey.isNotBlank() && incoming.clipKey == session.clipKey) ||
            (incoming.clipKey.isBlank() && incoming.input.isNotBlank() && incoming.input == session.input)
        session = if (!sameVideo && incoming.hasTarget()) {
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
    }

    // On initial mount or recreation, inspect active background tasks for this clipKey.
    LaunchedEffect(session.clipKey) {
        val key = session.clipKey
        if (key.isBlank()) return@LaunchedEffect
        val activeTask = store.host.activeTask(key)
        if (activeTask != null) {
            session = session.resolveWithActiveTask(activeTask)
        }
    }

    var loadingVideo by remember { mutableStateOf(false) }
    var loadError by remember { mutableStateOf<String?>(null) }
    var playerError by remember { mutableStateOf<String?>(null) }
    var subtitleLoading by remember { mutableStateOf(false) }
    var subtitlesSettledClipKey by remember(session.clipKey) { mutableStateOf<String?>(null) }
    var subtitleSearchQuery by rememberSaveable { mutableStateOf("") }
    var loadedSubtitles by remember(session.clipKey) { mutableStateOf<List<SubtitleCue>>(emptyList()) }
    var secondarySubtitles by remember(session.clipKey) { mutableStateOf<List<SubtitleCue>>(emptyList()) }
    var secondaryLang by remember(session.clipKey) { mutableStateOf<String?>(null) }
    var bilingualVisibleOverride by remember(session.clipKey) { mutableStateOf<Boolean?>(null) }
    var lastSyncedBilingualSetting by remember(session.clipKey) { mutableStateOf<Boolean?>(null) }
    LaunchedEffect(settingsLoaded, settings.bilingualSubtitles) {
        if (!settingsLoaded) return@LaunchedEffect
        val previous = lastSyncedBilingualSetting
        lastSyncedBilingualSetting = settings.bilingualSubtitles
        if (previous != null && previous != settings.bilingualSubtitles) {
            bilingualVisibleOverride = settings.bilingualSubtitles
        }
    }
    var liveOverview by remember(session.clipKey) { mutableStateOf<OverviewAnalysisModel?>(null) }
    var activeTasks by remember(session.clipKey) { mutableStateOf<List<ActiveTaskItem>>(emptyList()) }
    var asrProgress by remember(session.clipKey) { mutableStateOf("") }
    var asrFraction by remember(session.clipKey) { mutableStateOf<Double?>(null) }
    var asrPreview by remember(session.clipKey) { mutableStateOf<AsrPreviewSnapshot?>(null) }
    var asrError by remember(session.clipKey) { mutableStateOf<String?>(null) }
    var latestAsrRequestId by remember(session.clipKey) { mutableStateOf<String?>(null) }
    var autoAsrAttemptedClipKey by remember(session.clipKey) { mutableStateOf<String?>(null) }
    var translationError by remember(session.clipKey) { mutableStateOf<String?>(null) }
    var latestTranslationRequestId by remember(session.clipKey) { mutableStateOf<String?>(null) }
    var overviewStreamingText by remember(session.clipKey) { mutableStateOf("") }
    var overviewStreamingProgress by remember(session.clipKey) { mutableStateOf("") }
    var overviewError by remember(session.clipKey) { mutableStateOf<String?>(null) }
    var overviewCostGuardMessage by remember(session.clipKey) { mutableStateOf<String?>(null) }
    var latestOverviewRequestId by remember(session.clipKey) { mutableStateOf<String?>(null) }
    var latestOverviewForceRefresh by remember(session.clipKey) { mutableStateOf(false) }
    var pendingOverviewAfterAsr by remember(session.clipKey) { mutableStateOf<PendingOverviewRequest?>(null) }
    var aiProviderConfigured by remember { mutableStateOf<Boolean?>(null) }
    var aiModelChoices by remember { mutableStateOf<List<ChatModelChoice>>(emptyList()) }
    var autoOverviewAttemptedKeys by rememberSaveable { mutableStateOf("") }

    LaunchedEffect(store, settingsLoaded, settings.defaultModel, settings.defaultAiModel) {
        if (!settingsLoaded) return@LaunchedEffect
        store.listProviders(ProviderFamily.AI)
            .onSuccess { providers ->
                aiProviderConfigured = isAiProviderConfigured(providers, settings)
                aiModelChoices = resolveModelChoices(providers)
            }
            .onFailure {
                aiProviderConfigured = false
                aiModelChoices = emptyList()
            }
    }

    var chatConversation by remember(session.clipKey) { mutableStateOf<ChatConversationRecord?>(null) }
    var chatMessages by remember(session.clipKey) { mutableStateOf<List<ChatMessageRecord>>(emptyList()) }
    var conversations by remember(session.clipKey) { mutableStateOf<List<ConversationSummaryModel>>(emptyList()) }
    var conversationsLoading by remember(session.clipKey) { mutableStateOf(false) }
    val chatDraftsByClip = remember { mutableStateMapOf<String, ChatComposerDraft>() }
    var savedChatDraftText by rememberSaveable(session.clipKey) { mutableStateOf("") }
    var chatFocusNonce by remember { mutableIntStateOf(0) }
    var chatStreamingText by remember(session.clipKey) { mutableStateOf("") }
    var chatStreamingThinking by remember(session.clipKey) { mutableStateOf("") }
    var chatStreamingProgress by remember(session.clipKey) { mutableStateOf("") }
    var chatStreamingToolSteps by remember(session.clipKey) { mutableStateOf<List<ChatToolStep>>(emptyList()) }
    var chatError by remember(session.clipKey) { mutableStateOf<String?>(null) }
    var chatCostGuardMessage by remember(session.clipKey) { mutableStateOf<String?>(null) }
    var latestChatRequestId by remember(session.clipKey) { mutableStateOf<String?>(null) }
    var pendingChatTaskForCostRetry by remember(session.clipKey) { mutableStateOf<JSONObject?>(null) }

    var noteDraft by remember(session.clipKey) { mutableStateOf("") }
    var noteDraftDirty by remember(session.clipKey) { mutableStateOf(false) }
    var noteSaving by remember(session.clipKey) { mutableStateOf(false) }
    var noteSavedNotice by remember(session.clipKey) { mutableStateOf<String?>(null) }
    var highlights by remember(session.clipKey) { mutableStateOf<List<HighlightItem>>(emptyList()) }

    var inlineSubpage by remember { mutableStateOf(InlineSubpage.NONE) }
    var showMultiPagePicker by remember { mutableStateOf(false) }

    val matchedSnapshot = snapshot?.takeIf { current ->
        snapshotMatchesTarget(current, session.input, session.clipKey)
    }

    // Open target video automatically on cold launch or process-death restore when store.snapshot is missing or different.
    LaunchedEffect(session.input, session.clipKey) {
        val targetInput = session.input
        val targetClipKey = session.clipKey
        suspend fun openIfNeeded() {
            if (snapshotMatchesTarget(store.snapshot.value, targetInput, targetClipKey)) {
                val existing = store.snapshot.value
                if (existing != null) {
                    val switchedClip = session.clipKey.isNotBlank() && session.clipKey != existing.clipKey
                    val keepNew = session.isNewConversation && !switchedClip
                    val updated = session.copy(
                        input = existing.clip.url.ifBlank { session.input.ifBlank { existing.clip.bvid } },
                        clipKey = existing.clipKey,
                        conversationId = if (keepNew) "" else session.conversationId.ifBlank { existing.conversationId.orEmpty() },
                        isNewConversation = keepNew
                    )
                    val resolved = updated.resolveWithActiveTask(store.host.activeTask(existing.clipKey))
                    if (resolved != session) session = resolved
                }
                return
            }
            if (targetInput.isBlank()) return
            loadingVideo = true
            loadError = null
            store.openVideo(targetInput)
                .onSuccess { opened ->
                    val switchedClip = session.clipKey.isNotBlank() && session.clipKey != opened.clipKey
                    val keepNew = session.isNewConversation && !switchedClip
                    val resolved = session.copy(
                        input = opened.clip.url.ifBlank { targetInput },
                        clipKey = opened.clipKey,
                        conversationId = if (keepNew) "" else session.conversationId.ifBlank { opened.conversationId.orEmpty() },
                        isNewConversation = keepNew
                    ).resolveWithActiveTask(store.host.activeTask(opened.clipKey))
                    session = resolved
                }
                .onFailure { error ->
                    loadError = error.message?.takeIf { it.isNotBlank() }
                        ?: "视频信息加载失败，请检查网络或链接后重试。"
                }
            loadingVideo = false
        }
        if (navigationMutex != null) {
            navigationMutex.withLock { openIfNeeded() }
        } else {
            openIfNeeded()
        }
    }

    // Report session changes upstream for Activity onSaveInstanceState & ShareActivity handoff.
    LaunchedEffect(session) {
        if (session.hasTarget()) {
            sessionObserver(session)
        }
    }

    // Sync local derived state from matchedSnapshot.
    LaunchedEffect(matchedSnapshot) {
        val current = matchedSnapshot ?: return@LaunchedEffect
        val switchedClip = session.clipKey.isNotBlank() && session.clipKey != current.clipKey
        if (session.clipKey != current.clipKey || session.input.isBlank()) {
            val keepNew = session.isNewConversation && !switchedClip
            session = session.copy(
                input = current.clip.url.ifBlank { session.input.ifBlank { current.clip.bvid } },
                clipKey = current.clipKey,
                conversationId = if (keepNew) "" else session.conversationId.ifBlank { current.conversationId.orEmpty() },
                isNewConversation = keepNew
            )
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
        }
        highlights = current.highlights
    }

    val latestSettings by rememberUpdatedState(settings)

    // Fetch subtitles automatically when tracks exist and subtitleBody is not yet loaded.
    LaunchedEffect(matchedSnapshot?.clipKey, matchedSnapshot?.clip?.selectedSubtitleId) {
        val current = matchedSnapshot ?: return@LaunchedEffect
        if (current.clip.subtitleBody.isNotEmpty()) {
            loadedSubtitles = current.clip.subtitleBody
            subtitlesSettledClipKey = current.clipKey
            return@LaunchedEffect
        }
        if (current.clip.subtitleTracks.isEmpty()) {
            subtitlesSettledClipKey = current.clipKey
            return@LaunchedEffect
        }
        subtitleLoading = true
        store.loadSubtitles(current.clipKey, current.clip.selectedSubtitleId)
            .onSuccess { raw ->
                val track = runCatching { JSONObject(raw) }.getOrNull()
                loadedSubtitles = SubtitleCue.listFromJsonArray(track?.optJSONArray("body"))
                val secondary = track?.optJSONObject("secondary")
                secondarySubtitles = SubtitleCue.listFromJsonArray(secondary?.optJSONArray("body"))
                secondaryLang = secondary?.optString("language")?.takeIf { it.isNotBlank() }
            }
        subtitlesSettledClipKey = current.clipKey
        subtitleLoading = false
    }

    // Load active conversation & list of conversations for this clip.
    LaunchedEffect(matchedSnapshot?.clipKey, session.conversationId, session.isNewConversation) {
        val current = matchedSnapshot ?: return@LaunchedEffect
        val targetConvId = if (session.isNewConversation) {
            ""
        } else {
            session.conversationId.ifBlank { current.conversationId.orEmpty() }
        }
        if (!session.isNewConversation && targetConvId.isNotBlank() && session.conversationId != targetConvId) {
            session = session.copy(conversationId = targetConvId)
        }
        if (targetConvId.isBlank()) {
            chatConversation = null
            chatMessages = emptyList()
            conversationTextObserver("")
        } else {
            store.loadConversation(targetConvId).onSuccess { json ->
                val record = json?.let(ChatConversationRecord::fromJson)
                chatConversation = record
                chatMessages = record?.messages.orEmpty()
                conversationTextObserver(json?.toString().orEmpty())
            }
        }
        store.listConversations().onSuccess { list ->
            conversations = list
        }
    }

    // Subscribe to live clip events from ReaderHost (ASR, translations, overview streaming, chat streaming).
    LaunchedEffect(matchedSnapshot?.clipKey) {
        val clipKey = matchedSnapshot?.clipKey ?: return@LaunchedEffect
        store.subscribeClip(clipKey).collect { event ->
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
                        return@collect
                    }
                    loadedSubtitles = event.body
                    asrProgress = ""
                    asrFraction = null
                    asrPreview = null
                    asrError = null
                    activeTasks = activeTasks.filterNot { it.requestId == event.requestId || it.kind == "asr" }
                    val pendingOverview = pendingOverviewAfterAsr?.takeIf { it.clipKey == clipKey }
                    pendingOverviewAfterAsr = null
                    scope.launch {
                        store.loadSubtitles(clipKey, event.trackId ?: "asr").onSuccess { raw ->
                            val track = runCatching { JSONObject(raw) }.getOrNull()
                            val body = SubtitleCue.listFromJsonArray(track?.optJSONArray("body"))
                            if (body.isNotEmpty()) loadedSubtitles = body
                            val secondary = track?.optJSONObject("secondary")
                            secondarySubtitles = SubtitleCue.listFromJsonArray(secondary?.optJSONArray("body"))
                            secondaryLang = secondary?.optString("language")?.takeIf { it.isNotBlank() }
                        }
                        if (pendingOverview != null && store.snapshot.value?.clipKey == clipKey) {
                            val currentSettings = latestSettings
                            overviewError = null
                            overviewCostGuardMessage = null
                            overviewStreamingText = ""
                            overviewStreamingProgress = "正在启动概览生成..."
                            latestOverviewForceRefresh = pendingOverview.forceRefresh
                            val overviewReqId = "overview-${UUID.randomUUID()}"
                            latestOverviewRequestId = overviewReqId
                            val ovTask = ActiveTaskItem(
                                requestId = overviewReqId,
                                kind = "overview",
                                progress = overviewStreamingProgress
                            )
                            activeTasks = activeTasks.filterNot { it.kind == "overview" } + ovTask
                            store.startTask(
                                JSONObject()
                                    .put("clipKey", clipKey)
                                    .put("kind", "overview")
                                    .put("requestId", overviewReqId)
                                    .put("forceRefresh", pendingOverview.forceRefresh)
                                    .put("costConfirmed", pendingOverview.costConfirmed)
                                    .put(
                                        "sections",
                                        JSONObject()
                                            .put("summary", currentSettings.overviewAiSummary)
                                            .put("chapters", currentSettings.overviewAiChapters)
                                            .put("quotes", currentSettings.overviewAiQuotes)
                                    )
                            ).onFailure { error ->
                                activeTasks = activeTasks.filterNot { it.requestId == overviewReqId }
                                overviewStreamingProgress = ""
                                overviewError = error.message?.takeIf { it.isNotBlank() }
                                    ?: "无法启动章节概览生成，请在设置中检查 AI 平台配置。"
                            }
                        }
                    }
                }
                is ReaderUiEvent.TranslationDelta -> {
                    val currentTransId = latestTranslationRequestId
                    if (currentTransId != null && event.requestId != currentTransId) {
                        return@collect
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
                        return@collect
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
                                store.loadConversation(convId).onSuccess { json ->
                                    val record = json?.let(ChatConversationRecord::fromJson)
                                    chatConversation = record
                                    chatMessages = record?.messages.orEmpty()
                                    conversationTextObserver(json?.toString().orEmpty())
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
                                store.loadConversation(convId).onSuccess { json ->
                                    val record = json?.let(ChatConversationRecord::fromJson)
                                    chatConversation = record
                                    chatMessages = record?.messages.orEmpty()
                                    conversationTextObserver(json?.toString().orEmpty())
                                }
                            }
                        }
                        cancelledTask?.kind == "translation" || event.requestId == latestTranslationRequestId || event.requestId.startsWith("translation-") -> {
                            if (latestTranslationRequestId == null || event.requestId == latestTranslationRequestId) {
                                secondarySubtitles = matchedSnapshot?.secondaryBody.orEmpty()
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
                                secondarySubtitles = matchedSnapshot?.secondaryBody.orEmpty()
                            }
                        }
                        else -> {
                            playerError = event.error
                        }
                    }
                }
            }
        }
    }

    // Debounced auto-save for noteDraft edits.
    LaunchedEffect(matchedSnapshot?.clipKey, noteDraft, noteDraftDirty) {
        val clipKey = matchedSnapshot?.clipKey ?: return@LaunchedEffect
        if (!noteDraftDirty) return@LaunchedEffect
        delay(700L)
        noteSaving = true
        store.saveNoteDraft(clipKey, noteDraft)
            .onSuccess {
                noteDraftDirty = false
                noteSavedNotice = "已保存"
            }
        noteSaving = false
    }

    fun jumpToBilibili(seconds: Double?) {
        playerError = null
        val clip = matchedSnapshot?.clip ?: return
        val uri = playbackUri(clip.rawClipJson, seconds)
        if (uri == null) {
            playerError = "当前视频缺少有效播放定位信息，无法跳转 B 站客户端。"
            return
        }
        val activity = context.findActivity()
        if (activity == null || !activity.openPlayer(uri)) {
            playerError = "未检测到可用的 B 站客户端，请安装或更新后重试。"
        }
    }

    fun selectVideoPage(page: VideoPageItem) {
        showMultiPagePicker = false
        if (page.input.isBlank()) return
        scope.launch {
            loadingVideo = true
            loadError = null
            playerError = null
            store.openVideo(page.input)
                .onSuccess { opened ->
                    loadedSubtitles = opened.clip.subtitleBody
                    secondarySubtitles = opened.secondaryBody
                    liveOverview = opened.overview
                    noteDraft = opened.noteDraft
                    noteDraftDirty = false
                    highlights = opened.highlights
                    activeTasks = opened.activeTasks
                    chatConversation = null
                    chatMessages = emptyList()
                    session = session.copy(
                        input = page.input,
                        clipKey = opened.clipKey,
                        conversationId = opened.conversationId.orEmpty(),
                        isNewConversation = false
                    ).resolveWithActiveTask(store.host.activeTask(opened.clipKey))
                }
                .onFailure { error ->
                    loadError = error.message?.takeIf { it.isNotBlank() }
                        ?: "切换分 P 失败，请检查网络连接后重试。"
                }
            loadingVideo = false
        }
    }

    fun startOverviewTask(forceRefresh: Boolean, costConfirmed: Boolean) {
        val clipKey = matchedSnapshot?.clipKey ?: return
        requestNotificationPermission()
        overviewError = null
        overviewCostGuardMessage = null
        overviewStreamingText = ""
        overviewStreamingProgress = "正在启动概览生成..."
        latestOverviewForceRefresh = forceRefresh
        val requestId = "overview-${UUID.randomUUID()}"
        latestOverviewRequestId = requestId
        val task = ActiveTaskItem(requestId = requestId, kind = "overview", progress = overviewStreamingProgress)
        activeTasks = activeTasks.filterNot { it.kind == "overview" } + task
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
                            .put("summary", settings.overviewAiSummary)
                            .put("chapters", settings.overviewAiChapters)
                            .put("quotes", settings.overviewAiQuotes)
                    )
            ).onFailure { error ->
                activeTasks = activeTasks.filterNot { it.requestId == requestId }
                overviewStreamingProgress = ""
                val msg = error.message?.takeIf { it.isNotBlank() }
                    ?: "无法启动章节概览生成，请在设置中检查 AI 平台配置。"
                if (msg.startsWith("费用确认：")) {
                    overviewCostGuardMessage = msg
                } else {
                    overviewError = msg
                }
            }
        }
    }

    fun startAsr() {
        val current = matchedSnapshot ?: return
        if (!current.asrEligible) return
        if (activeTasks.any { it.kind == "asr" }) return
        requestNotificationPermission()
        // Retrying or starting ASR clears ONLY the previous ASR error without disturbing other panels.
        asrError = null
        asrPreview = null
        asrFraction = null
        asrProgress = "正在启动语音转写..."
        val requestId = "asr-${UUID.randomUUID()}"
        latestAsrRequestId = requestId
        val task = ActiveTaskItem(requestId = requestId, kind = "asr", progress = asrProgress)
        activeTasks = activeTasks.filterNot { it.kind == "asr" } + task
        scope.launch {
            store.startAsrTask(
                clipKey = current.clipKey,
                requestId = requestId,
                providerId = settings.activeAsrProviderId.takeIf { it.isNotBlank() },
                language = settings.asrLanguage.takeIf { it.isNotBlank() }
            ).onFailure { error ->
                if (latestAsrRequestId == requestId) {
                    activeTasks = activeTasks.filterNot { it.requestId == requestId }
                    asrProgress = ""
                    asrFraction = null
                    asrPreview = null
                    asrError = error.message?.takeIf { it.isNotBlank() }
                        ?: "无法启动语音转写，请在设置中检查语音识别平台配置。"
                }
            }
        }
    }

    fun startTranslation(targetLanguage: String) {
        val current = matchedSnapshot ?: return
        val clip = current.clip
        if (activeTasks.any { it.kind == "translation" }) return
        translationError = null
        val requestId = "translation-${UUID.randomUUID()}"
        latestTranslationRequestId = requestId
        secondarySubtitles = emptyList()
        secondaryLang = targetLanguage
        val task = ActiveTaskItem(requestId = requestId, kind = "translation", progress = "正在翻译...")
        activeTasks = activeTasks.filterNot { it.kind == "translation" } + task
        scope.launch {
            store.startTranslationTask(
                clipKey = current.clipKey,
                requestId = requestId,
                targetLanguage = targetLanguage,
                trackId = clip.selectedSubtitleId
            ).onFailure { error ->
                if (latestTranslationRequestId == requestId) {
                    activeTasks = activeTasks.filterNot { it.requestId == requestId }
                    secondarySubtitles = matchedSnapshot?.secondaryBody.orEmpty()
                    translationError = error.message?.takeIf { it.isNotBlank() }
                        ?: "无法启动双语字幕翻译，请在设置中检查翻译平台配置。"
                }
            }
        }
    }

    fun reloadSubtitlesTrack(
        clipKey: String,
        trackId: String?,
        retranslateTargetLang: String? = null
    ) {
        scope.launch {
            subtitleLoading = true
            translationError = null
            val result = store.loadSubtitles(clipKey, trackId)
            result.onSuccess { raw ->
                val track = runCatching { JSONObject(raw) }.getOrNull()
                loadedSubtitles = SubtitleCue.listFromJsonArray(track?.optJSONArray("body"))
                val secondary = track?.optJSONObject("secondary")
                secondarySubtitles = SubtitleCue.listFromJsonArray(secondary?.optJSONArray("body"))
                secondaryLang = secondary?.optString("language")?.takeIf { it.isNotBlank() }
            }
            subtitleLoading = false
            if (result.isSuccess && !retranslateTargetLang.isNullOrBlank() && loadedSubtitles.isNotEmpty()) {
                startTranslation(retranslateTargetLang)
            }
        }
    }

    val activeDraftClipKey = matchedSnapshot?.clipKey?.takeIf { it.isNotBlank() } ?: session.clipKey.ifBlank { "__default__" }
    val currentChatDraft = (chatDraftsByClip[activeDraftClipKey] ?: ChatComposerDraft(text = savedChatDraftText))
        .let { draft ->
            if (draft.text.isEmpty() && savedChatDraftText.isNotEmpty() && !chatDraftsByClip.containsKey(activeDraftClipKey)) {
                draft.copy(text = savedChatDraftText)
            } else {
                draft
            }
        }

    fun updateCurrentChatDraft(next: ChatComposerDraft) {
        chatDraftsByClip[activeDraftClipKey] = next
        savedChatDraftText = next.text
    }

    fun buildConversationRecordForSave(
        convId: String,
        clipKey: String,
        messagesToSave: List<ChatMessageRecord>
    ): ChatConversationRecord {
        val now = System.currentTimeMillis()
        val existing = chatConversation?.takeIf { it.id == convId }
        val clip = matchedSnapshot?.clip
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

    fun dispatchChatTask(
        clipKey: String,
        convId: String,
        messagesToSend: List<ChatMessageRecord>,
        providerId: String?,
        model: String?,
        thinkingLevel: String?,
        costConfirmed: Boolean
    ) {
        requestNotificationPermission()
        chatError = null
        chatCostGuardMessage = null
        chatStreamingText = ""
        chatStreamingThinking = ""
        chatStreamingProgress = "正在思考"
        chatStreamingToolSteps = emptyList()
        val requestId = "chat-${UUID.randomUUID()}"
        latestChatRequestId = requestId
        session = session.copy(conversationId = convId, isNewConversation = false)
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
        scope.launch {
            store.startTask(taskJson).onFailure { error ->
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
            }
        }
    }

    fun sendChatMessage(quickPromptOverride: String? = null) {
        val clipKey = matchedSnapshot?.clipKey ?: return
        val draft = currentChatDraft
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
            updateCurrentChatDraft(
                draft.copy(
                    text = "",
                    quote = null,
                    images = emptyList(),
                    attachments = emptyList(),
                    selectedSlashSkill = null
                )
            )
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
        val clipKey = matchedSnapshot?.clipKey ?: return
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
        val draft = currentChatDraft
        scope.launch {
            store.saveConversation(updatedConv.toJson())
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
        val clipKey = matchedSnapshot?.clipKey ?: return
        val targetIndex = chatMessages.indexOfFirst { it.id == target.id }
        val searchEnd = if (targetIndex >= 0) targetIndex else chatMessages.size
        val userIndex = (searchEnd - 1 downTo 0).firstOrNull { chatMessages[it].role == "user" } ?: return
        val truncated = chatMessages.take(userIndex + 1)
        val convId = session.conversationId.ifBlank { "conv-${UUID.randomUUID()}" }
        val updatedConv = buildConversationRecordForSave(convId, clipKey, truncated)
        chatMessages = truncated
        chatConversation = updatedConv
        val draft = currentChatDraft
        scope.launch {
            store.saveConversation(updatedConv.toJson())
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
        val clipKey = pending.optString("clipKey").ifBlank { matchedSnapshot?.clipKey.orEmpty() }
        val convId = pending.optString("conversationId").ifBlank { session.conversationId }
        if (clipKey.isBlank() || convId.isBlank()) return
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

    fun cancelTask(requestId: String) {
        val clipKey = matchedSnapshot?.clipKey ?: return
        scope.launch {
            store.cancelTask(clipKey, requestId)
        }
    }

    fun saveNoteNow() {
        val clipKey = matchedSnapshot?.clipKey ?: return
        scope.launch {
            noteSaving = true
            store.saveNoteDraft(clipKey, noteDraft)
                .onSuccess {
                    noteDraftDirty = false
                    noteSavedNotice = "已保存"
                }
            noteSaving = false
        }
    }

    fun flushNoteDraftOnDispose() {
        val clipKey = matchedSnapshot?.clipKey ?: return
        if (!noteDraftDirty) return
        val draftToPersist = noteDraft
        noteDraftDirty = false
        store.saveNoteDraftInBackground(clipKey, draftToPersist)
    }

    fun appendToNoteDraft(markdown: String, heading: String? = null) {
        val clipKey = matchedSnapshot?.clipKey ?: return
        val updated = NoteTemplateRenderer.appendMarkdownToNoteDraft(noteDraft, markdown, heading)
        if (updated == noteDraft) return
        noteDraft = updated
        noteDraftDirty = false
        scope.launch {
            noteSaving = true
            store.saveNoteDraft(clipKey, updated)
                .onSuccess { noteSavedNotice = "已存入笔记" }
            noteSaving = false
        }
    }

    fun saveHighlights(updated: List<HighlightItem>) {
        val clipKey = matchedSnapshot?.clipKey ?: return
        highlights = updated
        scope.launch {
            store.saveHighlights(clipKey, updated)
        }
    }

    fun saveOverviewQuoteToNotes(quote: OverviewQuote): Boolean {
        val (updated, added) = NoteTemplateRenderer.appendOverviewQuoteToHighlights(highlights, quote)
        if (added) {
            saveHighlights(updated)
        }
        return added
    }

    fun deleteHighlight(id: String) {
        saveHighlights(highlights.filterNot { it.id == id })
    }

    val effectiveSubtitles = matchedSnapshot?.clip?.subtitleBody?.takeIf { it.isNotEmpty() } ?: loadedSubtitles
    val effectiveSecondary = if (activeTasks.any { it.kind == "translation" }) {
        secondarySubtitles
    } else {
        secondarySubtitles.takeIf { it.isNotEmpty() } ?: matchedSnapshot?.secondaryBody.orEmpty()
    }
    val effectiveBilingualEnabled = bilingualVisibleOverride
        ?: (settings.bilingualSubtitles || effectiveSecondary.isNotEmpty())
    val effectiveOverview = liveOverview ?: matchedSnapshot?.overview
    val activeConversationTitle = conversations.firstOrNull { it.id == session.conversationId }?.title.orEmpty()

    fun requestOverviewGeneration(forceRefresh: Boolean = false, costConfirmed: Boolean = false) {
        val current = matchedSnapshot ?: return
        if (aiProviderConfigured == false) {
            overviewError = "请在设置中添加并启用 AI 平台。"
            return
        }
        if (effectiveSubtitles.isEmpty() && current.asrEligible) {
            overviewError = null
            overviewCostGuardMessage = null
            pendingOverviewAfterAsr = PendingOverviewRequest(
                clipKey = current.clipKey,
                forceRefresh = forceRefresh,
                costConfirmed = costConfirmed
            )
            if (activeTasks.none { it.kind == "asr" }) {
                startAsr()
            }
            return
        }
        startOverviewTask(forceRefresh = forceRefresh, costConfirmed = costConfirmed)
    }

    fun cancelAsrChainForOverview() {
        pendingOverviewAfterAsr = null
        overviewStreamingProgress = ""
        activeTasks.firstOrNull { it.kind == "asr" }?.let { cancelTask(it.requestId) }
    }

    // Auto-generate structured chapter overview once per clipKey when enabled & AI provider is ready.
    LaunchedEffect(
        matchedSnapshot?.clipKey,
        settingsLoaded,
        settings.autoGenerateOverview,
        settings.overviewAiSummary,
        settings.overviewAiChapters,
        settings.overviewAiQuotes,
        settings.asrAutoFallback,
        aiProviderConfigured,
        effectiveOverview == null,
        effectiveSubtitles.isEmpty(),
        subtitleLoading,
        subtitlesSettledClipKey,
        activeTasks.any { it.kind == "overview" || it.kind == "asr" },
        overviewError,
        overviewCostGuardMessage
    ) {
        val current = matchedSnapshot ?: return@LaunchedEffect
        if (!settingsLoaded || !settings.autoGenerateOverview) return@LaunchedEffect
        if (aiProviderConfigured != true) return@LaunchedEffect
        if (effectiveOverview != null) return@LaunchedEffect
        val awaitingInitialSubtitles = subtitleLoading ||
            (current.clip.subtitleTracks.isNotEmpty() && effectiveSubtitles.isEmpty() && subtitlesSettledClipKey != current.clipKey)
        if (awaitingInitialSubtitles) return@LaunchedEffect
        if (activeTasks.any { it.kind == "overview" || it.kind == "asr" }) return@LaunchedEffect
        if (pendingOverviewAfterAsr != null) return@LaunchedEffect
        if (!overviewError.isNullOrBlank() || !overviewCostGuardMessage.isNullOrBlank()) return@LaunchedEffect
        if (!settings.overviewAiSummary && !settings.overviewAiChapters && !settings.overviewAiQuotes) return@LaunchedEffect
        val attemptedSet = autoOverviewAttemptedKeys.split('\n').filter { it.isNotBlank() }.toSet()
        if (current.clipKey in attemptedSet) return@LaunchedEffect
        val canRunDirectly = effectiveSubtitles.isNotEmpty()
        val canChainAsr = effectiveSubtitles.isEmpty() && current.asrEligible && settings.asrAutoFallback != "manual"
        if (!canRunDirectly && !canChainAsr) return@LaunchedEffect
        autoOverviewAttemptedKeys = (attemptedSet + current.clipKey).joinToString("\n")
        requestOverviewGeneration(forceRefresh = false, costConfirmed = false)
    }

    // 3-tier ASR auto-fallback policy: only auto-starts on video open when set to "always".
    LaunchedEffect(
        matchedSnapshot?.clipKey,
        matchedSnapshot?.asrEligible,
        effectiveSubtitles.isEmpty(),
        settingsLoaded,
        settings.asrAutoFallback
    ) {
        val current = matchedSnapshot ?: return@LaunchedEffect
        if (!settingsLoaded) return@LaunchedEffect
        if (!current.asrEligible || effectiveSubtitles.isNotEmpty()) return@LaunchedEffect
        if (settings.asrAutoFallback != "always") return@LaunchedEffect
        if (activeTasks.any { it.kind == "asr" }) return@LaunchedEffect
        if (autoAsrAttemptedClipKey == current.clipKey) return@LaunchedEffect
        autoAsrAttemptedClipKey = current.clipKey
        startAsr()
    }

    var appliedSegmentationStrategy by remember(session.clipKey) { mutableStateOf<String?>(null) }
    LaunchedEffect(matchedSnapshot?.clipKey, settingsLoaded, settings.subtitleSegmentationStrategy) {
        val current = matchedSnapshot ?: return@LaunchedEffect
        if (!settingsLoaded) return@LaunchedEffect
        val nextStrategy = settings.subtitleSegmentationStrategy
        val previous = appliedSegmentationStrategy
        appliedSegmentationStrategy = nextStrategy
        if (previous != null &&
            previous != nextStrategy &&
            activeTasks.none { it.kind == "asr" || it.kind == "translation" } &&
            (effectiveSubtitles.isNotEmpty() || current.clip.selectedSubtitleId != null)
        ) {
            val retranslateTarget = if (effectiveBilingualEnabled) {
                resolveEffectiveTargetLanguage(
                    current.clip.selectedSubtitleLang,
                    latestSettings.readerBilingualTargetLang
                )
            } else {
                null
            }
            reloadSubtitlesTrack(current.clipKey, current.clip.selectedSubtitleId, retranslateTarget)
        }
    }

    if (inlineSubpage != InlineSubpage.NONE) {
        BackHandler {
            inlineSubpage = InlineSubpage.NONE
        }
    }

    if (showMultiPagePicker && matchedSnapshot != null && matchedSnapshot.pages.size > 1) {
        MultiPagePickerDialog(
            pages = matchedSnapshot.pages,
            currentPageIndex = matchedSnapshot.clip.pageIndex,
            currentCid = matchedSnapshot.clip.cid,
            onSelectPage = ::selectVideoPage,
            onDismiss = { showMultiPagePicker = false }
        )
    }

    if (inlineSubpage != InlineSubpage.NONE) {
        val colors = BiliScriptTheme.colors
        Surface(
            modifier = modifier
                .fillMaxSize()
                .testTag(
                    if (inlineSubpage == InlineSubpage.NOTES) "reader_inline_notes_page"
                    else "reader_inline_history_page"
                ),
            color = colors.canvas
        ) {
            Column(modifier = Modifier.fillMaxSize()) {
                Surface(color = colors.card, tonalElevation = 0.dp, shadowElevation = 0.dp) {
                    Column(
                        modifier = if (applySystemInsets) Modifier.statusBarsPadding() else Modifier
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = BiliScriptSpacing.sm, vertical = BiliScriptSpacing.xs),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            BiliTouchIconButton(
                                onClick = { inlineSubpage = InlineSubpage.NONE },
                                contentDescription = "返回阅读"
                            ) {
                                Icon(
                                    imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
                                    contentDescription = null
                                )
                            }
                            Spacer(modifier = Modifier.width(BiliScriptSpacing.xs))
                            Text(
                                text = if (inlineSubpage == InlineSubpage.NOTES) "笔记与摘录" else "对话历史",
                                style = MaterialTheme.typography.titleLarge,
                                color = colors.textPrimary
                            )
                        }
                        HorizontalDivider(color = colors.border, thickness = 1.dp)
                    }
                }
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth()
                        .let { if (applySystemInsets) it.navigationBarsPadding().imePadding() else it }
                ) {
                    when (inlineSubpage) {
                        InlineSubpage.NOTES -> {
                            panelSlots.notes(
                                NotesPanelInput(
                                    clip = matchedSnapshot?.clip,
                                    overview = effectiveOverview,
                                    cues = effectiveSubtitles,
                                    secondaryCues = effectiveSecondary,
                                    settings = settings,
                                    noteDraft = noteDraft,
                                    onNoteDraftChange = {
                                        noteDraft = it
                                        noteDraftDirty = true
                                        noteSavedNotice = null
                                    },
                                    saving = noteSaving,
                                    savedNotice = noteSavedNotice,
                                    highlights = highlights,
                                    onSaveNow = ::saveNoteNow,
                                    onFlushDraft = ::flushNoteDraftOnDispose,
                                    onDeleteHighlight = ::deleteHighlight,
                                    onJumpToBilibili = { sec -> jumpToBilibili(sec) },
                                    onRequestFullSheet = onRequestFullSheet
                                )
                            )
                        }
                        InlineSubpage.CONVERSATION_HISTORY -> {
                            ReaderConversationHistoryPanel(
                                conversations = conversations,
                                activeConversationId = session.conversationId,
                                loading = conversationsLoading,
                                onSelectConversation = { item ->
                                    session = session.copy(
                                        activeTab = READER_TAB_CHAT,
                                        conversationId = item.id,
                                        isNewConversation = false
                                    )
                                    inlineSubpage = InlineSubpage.NONE
                                },
                                onNewConversation = {
                                    session = session.copy(
                                        activeTab = READER_TAB_CHAT,
                                        conversationId = "",
                                        isNewConversation = true
                                    )
                                    chatConversation = null
                                    chatMessages = emptyList()
                                    chatError = null
                                    chatCostGuardMessage = null
                                    conversationTextObserver("")
                                    inlineSubpage = InlineSubpage.NONE
                                },
                                onDeleteConversation = { id ->
                                    scope.launch {
                                        store.deleteConversation(id)
                                        conversations = conversations.filterNot { it.id == id }
                                        if (session.conversationId == id) {
                                            session = session.copy(conversationId = "", isNewConversation = true)
                                            chatConversation = null
                                            chatMessages = emptyList()
                                            conversationTextObserver("")
                                        }
                                    }
                                }
                            )
                        }
                        InlineSubpage.NONE -> Unit
                    }
                }
            }
        }
        return
    }

    ReaderWorkspaceContent(
        snapshot = matchedSnapshot,
        loadingVideo = loadingVideo,
        loadError = loadError,
        playerError = playerError,
        activeTab = session.activeTab,
        onSelectTab = { next ->
            session = session.copy(activeTab = normalizeReaderTab(next))
        },
        onRetryLoad = {
            if (session.input.isNotBlank()) {
                scope.launch {
                    loadingVideo = true
                    loadError = null
                    store.openVideo(session.input).onFailure { error ->
                        loadError = error.message ?: "视频加载失败，请重试。"
                    }
                    loadingVideo = false
                }
            }
        },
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
        onOpenSettings = { onOpenSettings("appearance") },
        onTransferToMain = onTransferToMain,
        applySystemInsets = applySystemInsets,
        chatFocusNonce = chatFocusNonce,
        subtitlesContent = {
            val currentSnapshot = matchedSnapshot ?: return@ReaderWorkspaceContent
            val clip = currentSnapshot.clip
            panelSlots.subtitles(
                SubtitlePanelInput(
                    clip = clip,
                    cues = effectiveSubtitles,
                    secondaryCues = effectiveSecondary,
                    secondaryLang = secondaryLang ?: currentSnapshot.secondaryLang,
                    subtitleLoading = subtitleLoading,
                    activeAsrTask = activeTasks.firstOrNull { it.kind == "asr" },
                    asrProgress = asrProgress,
                    asrFraction = asrFraction,
                    asrPreview = asrPreview,
                    asrError = asrError,
                    asrEligible = currentSnapshot.asrEligible,
                    asrAutoFallback = settings.asrAutoFallback,
                    activeTranslationTask = activeTasks.firstOrNull { it.kind == "translation" },
                    translationError = translationError,
                    bilingualEnabled = effectiveBilingualEnabled,
                    bilingualDisplayOrder = settings.bilingualDisplayOrder,
                    targetLanguage = settings.readerBilingualTargetLang,
                    segmentationStrategy = settings.subtitleSegmentationStrategy,
                    fontSizeScale = settings.readerFontSizeScale,
                    defaultExportFormat = settings.defaultSubtitleExportFormat,
                    includeDateInFilename = settings.noteIncludeDateInFilename,
                    highlights = highlights,
                    searchQuery = subtitleSearchQuery,
                    onSearchQueryChange = { subtitleSearchQuery = it },
                    onSelectTrack = { trackId -> reloadSubtitlesTrack(clip.clipKey, trackId) },
                    onToggleBilingual = {
                        val activeTrans = activeTasks.firstOrNull { it.kind == "translation" }
                        if (activeTrans != null) {
                            cancelTask(activeTrans.requestId)
                        } else if (effectiveSecondary.isNotEmpty()) {
                            val nextEnabled = !effectiveBilingualEnabled
                            bilingualVisibleOverride = nextEnabled
                            scope.launch {
                                store.updateSettings(JSONObject().put("bilingualSubtitles", nextEnabled))
                            }
                        } else if (effectiveSubtitles.isNotEmpty()) {
                            val target = resolveEffectiveTargetLanguage(
                                clip.selectedSubtitleLang,
                                settings.readerBilingualTargetLang
                            )
                            bilingualVisibleOverride = true
                            scope.launch {
                                if (!settings.bilingualSubtitles) {
                                    store.updateSettings(JSONObject().put("bilingualSubtitles", true))
                                }
                                startTranslation(target)
                            }
                        }
                    },
                    onSelectTargetLanguage = { lang ->
                        val target = resolveEffectiveTargetLanguage(clip.selectedSubtitleLang, lang)
                        val shouldTranslate = effectiveBilingualEnabled
                        val langChanged = subtitleLangFamily(secondaryLang ?: currentSnapshot.secondaryLang) !=
                            subtitleLangFamily(target)
                        scope.launch {
                            store.updateSettings(JSONObject().put("readerBilingualTargetLang", lang))
                            if (shouldTranslate && langChanged && effectiveSubtitles.isNotEmpty()) {
                                startTranslation(target)
                            }
                        }
                    },
                    onSelectSegmentationStrategy = { strategy ->
                        if (strategy != settings.subtitleSegmentationStrategy) {
                            val previousStrategy = settings.subtitleSegmentationStrategy
                            val shouldRetranslate = effectiveBilingualEnabled
                            appliedSegmentationStrategy = strategy
                            scope.launch {
                                val saved = store.updateSettings(
                                    JSONObject().put("subtitleSegmentationStrategy", strategy)
                                )
                                if (saved.isFailure) {
                                    appliedSegmentationStrategy = previousStrategy
                                    return@launch
                                }
                                if (effectiveSubtitles.isNotEmpty() || clip.selectedSubtitleId != null) {
                                    val retranslateTarget = if (shouldRetranslate) {
                                        resolveEffectiveTargetLanguage(
                                            clip.selectedSubtitleLang,
                                            latestSettings.readerBilingualTargetLang
                                        )
                                    } else {
                                        null
                                    }
                                    reloadSubtitlesTrack(clip.clipKey, clip.selectedSubtitleId, retranslateTarget)
                                }
                            }
                        }
                    },
                    onStartAsr = ::startAsr,
                    onRetryAsr = ::startAsr,
                    onCancelTask = ::cancelTask,
                    onSaveHighlights = ::saveHighlights,
                    onQuoteToChat = { draft ->
                        updateCurrentChatDraft(
                            currentChatDraft.copy(quote = ChatQuoteAttachment.fromSubtitleQuote(draft))
                        )
                        chatFocusNonce += 1
                        session = session.copy(activeTab = READER_TAB_CHAT)
                    },
                    onJumpToBilibili = { sec -> jumpToBilibili(sec) },
                    onOpenAuthLogin = onOpenAuthLogin,
                    onRequestFullSheet = onRequestFullSheet
                )
            )
        },
        overviewContent = {
            panelSlots.overview(
                OverviewPanelInput(
                    overview = effectiveOverview,
                    activeOverviewTask = activeTasks.firstOrNull { it.kind == "overview" },
                    activeAsrTask = activeTasks.firstOrNull { it.kind == "asr" },
                    chainingAsrForOverview = pendingOverviewAfterAsr?.clipKey == matchedSnapshot?.clipKey,
                    asrProgress = asrProgress,
                    streamingOverviewText = overviewStreamingText,
                    streamingProgress = overviewStreamingProgress,
                    errorMessage = overviewError,
                    costGuardMessage = overviewCostGuardMessage,
                    aiProviderConfigured = aiProviderConfigured ?: true,
                    hasSubtitles = effectiveSubtitles.isNotEmpty(),
                    asrEligible = matchedSnapshot?.asrEligible == true,
                    overviewAiSummary = settings.overviewAiSummary,
                    overviewAiChapters = settings.overviewAiChapters,
                    overviewAiQuotes = settings.overviewAiQuotes,
                    summaryIncludeComments = settings.summaryIncludeComments,
                    summaryIncludeDanmaku = settings.summaryIncludeDanmaku,
                    highlights = highlights,
                    onGenerateOverview = { requestOverviewGeneration(forceRefresh = false, costConfirmed = false) },
                    onForceRefresh = { requestOverviewGeneration(forceRefresh = true, costConfirmed = false) },
                    onConfirmCostGuard = {
                        overviewCostGuardMessage = null
                        requestOverviewGeneration(forceRefresh = latestOverviewForceRefresh, costConfirmed = true)
                    },
                    onDismissCostGuard = { overviewCostGuardMessage = null },
                    onCancelTask = ::cancelTask,
                    onCancelAsrChain = ::cancelAsrChainForOverview,
                    onJumpToBilibili = { sec -> jumpToBilibili(sec) },
                    onSaveQuoteToNotes = ::saveOverviewQuoteToNotes,
                    onOpenAiSettings = { onOpenSettings("ai") }
                )
            )
        },
        chatContent = {
            panelSlots.chat(
                ChatPanelInput(
                    messages = chatMessages,
                    activeConversationTitle = activeConversationTitle,
                    videoTitle = matchedSnapshot?.clip?.title.orEmpty(),
                    activeChatTask = activeTasks.firstOrNull { it.kind == "chat" },
                    streamingText = chatStreamingText,
                    streamingThinking = chatStreamingThinking,
                    streamingProgress = chatStreamingProgress,
                    streamingToolSteps = chatStreamingToolSteps,
                    draft = currentChatDraft,
                    onDraftChange = ::updateCurrentChatDraft,
                    slashSkills = settings.slashSkills,
                    modelChoices = aiModelChoices,
                    defaultProviderId = settings.defaultModel,
                    defaultModel = settings.defaultAiModel,
                    defaultThinkingLevel = settings.aiThinkingLevel,
                    errorMessage = chatError,
                    costGuardMessage = chatCostGuardMessage,
                    onSendMessage = { sendChatMessage() },
                    onSendQuickPrompt = { prompt -> sendChatMessage(quickPromptOverride = prompt) },
                    onEditAndResend = ::editAndResendChatMessage,
                    onRegenerate = ::regenerateAssistantMessage,
                    onSaveToNotes = { md -> appendToNoteDraft(md) },
                    onConfirmCostGuard = ::confirmChatCostGuard,
                    onDismissCostGuard = {
                        chatCostGuardMessage = null
                        pendingChatTaskForCostRetry = null
                    },
                    onCancelTask = ::cancelTask,
                    onOpenConversationHistory = {
                        if (onOpenConversationHistoryExternal != null) {
                            onOpenConversationHistoryExternal()
                        } else {
                            inlineSubpage = InlineSubpage.CONVERSATION_HISTORY
                            scope.launch {
                                conversationsLoading = true
                                store.listConversations().onSuccess { conversations = it }
                                conversationsLoading = false
                            }
                        }
                    },
                    onNewConversation = {
                        session = session.copy(conversationId = "", isNewConversation = true)
                        chatConversation = null
                        chatMessages = emptyList()
                        chatError = null
                        chatCostGuardMessage = null
                        conversationTextObserver("")
                    },
                    onJumpToTime = { sec -> jumpToBilibili(sec) },
                    onRequestFullSheet = onRequestFullSheet
                )
            )
        },
        notesContent = {
            panelSlots.notes(
                NotesPanelInput(
                    clip = matchedSnapshot?.clip,
                    overview = effectiveOverview,
                    cues = effectiveSubtitles,
                    secondaryCues = effectiveSecondary,
                    settings = settings,
                    noteDraft = noteDraft,
                    onNoteDraftChange = {
                        noteDraft = it
                        noteDraftDirty = true
                        noteSavedNotice = null
                    },
                    saving = noteSaving,
                    savedNotice = noteSavedNotice,
                    highlights = highlights,
                    onSaveNow = ::saveNoteNow,
                    onFlushDraft = ::flushNoteDraftOnDispose,
                    onDeleteHighlight = ::deleteHighlight,
                    onJumpToBilibili = { sec -> jumpToBilibili(sec) },
                    onRequestFullSheet = onRequestFullSheet
                )
            )
        },
        modifier = modifier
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
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    val activeClip = snapshot?.clip
    val hasMultiPages = (snapshot?.pages?.size ?: 0) > 1
    val multiPageLabel = if (hasMultiPages) {
        "P${activeClip?.pageIndex ?: 1}/${snapshot?.pages?.size ?: 1}"
    } else {
        ""
    }

    var wideLeftTab by rememberSaveable {
        mutableStateOf(
            if (activeTab == READER_TAB_OVERVIEW) READER_TAB_OVERVIEW else READER_TAB_SUBTITLES
        )
    }
    var wideRightTab by rememberSaveable {
        mutableStateOf(
            if (activeTab == READER_TAB_NOTES) READER_TAB_NOTES else READER_TAB_CHAT
        )
    }
    var splitFraction by rememberSaveable {
        mutableFloatStateOf(initialSplitFraction.coerceIn(WIDE_SPLIT_MIN, WIDE_SPLIT_MAX))
    }

    LaunchedEffect(activeTab) {
        when (activeTab) {
            READER_TAB_SUBTITLES, READER_TAB_OVERVIEW -> wideLeftTab = activeTab
            READER_TAB_CHAT, READER_TAB_NOTES -> wideRightTab = activeTab
        }
    }

    LaunchedEffect(chatFocusNonce) {
        if (chatFocusNonce > 0) {
            wideRightTab = READER_TAB_CHAT
        }
    }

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
                if (isUltraShort) {
                    UltraShortMergedHeaderBar(
                        title = activeClip?.title?.ifBlank { "阅读器" }
                            ?: if (loadingVideo) "加载中..." else "阅读器",
                        showTitle = availableWidth >= 460.dp,
                        activeTab = if (activeTab == READER_TAB_NOTES) READER_TAB_SUBTITLES else activeTab,
                        onSelectTab = onSelectTab,
                        hasMultiPages = hasMultiPages,
                        multiPageLabel = multiPageLabel,
                        canOpenBilibili = activeClip != null,
                        onBack = onBack,
                        onOpenMultiPagePicker = onOpenMultiPagePicker,
                        onOpenBilibili = { onJumpToBilibili(null) },
                        onOpenNotes = onOpenNotes,
                        onOpenSettings = onOpenSettings,
                        onTransferToMain = onTransferToMain,
                        applyStatusBarPadding = applySystemInsets
                    )
                } else {
                    ReaderTopHeaderBar(
                        title = activeClip?.title?.ifBlank { "加载中..." }
                            ?: if (loadingVideo) "加载中..." else "阅读器",
                        hasMultiPages = hasMultiPages,
                        multiPageLabel = multiPageLabel,
                        canOpenBilibili = activeClip != null,
                        showNotesAction = !isWide,
                        onBack = onBack,
                        onOpenMultiPagePicker = onOpenMultiPagePicker,
                        onOpenBilibili = { onJumpToBilibili(null) },
                        onOpenNotes = onOpenNotes,
                        onOpenSettings = onOpenSettings,
                        onTransferToMain = onTransferToMain,
                        applyStatusBarPadding = applySystemInsets
                    )
                    if (!isWide) {
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .background(colors.card)
                                .padding(
                                    horizontal = BiliScriptSpacing.lg,
                                    vertical = BiliScriptSpacing.xs
                                )
                                .testTag("reader_stacked_tab_bar")
                        ) {
                            BiliSegmentedControl(
                                options = listOf(
                                    BiliSegmentOption(READER_TAB_SUBTITLES, "字幕"),
                                    BiliSegmentOption(READER_TAB_OVERVIEW, "概览"),
                                    BiliSegmentOption(READER_TAB_CHAT, "对话")
                                ),
                                selected = if (activeTab == READER_TAB_NOTES) READER_TAB_SUBTITLES else activeTab,
                                onSelect = onSelectTab
                            )
                        }
                        HorizontalDivider(color = colors.border, thickness = 1.dp)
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
                        activeClip != null && isWide -> {
                            WideDualPaneBody(
                                leftTab = wideLeftTab,
                                rightTab = wideRightTab,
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
                                when (activeTab) {
                                    READER_TAB_OVERVIEW -> overviewContent()
                                    READER_TAB_CHAT -> chatContent()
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
private fun ReaderTopHeaderBar(
    title: String,
    hasMultiPages: Boolean,
    multiPageLabel: String,
    canOpenBilibili: Boolean,
    showNotesAction: Boolean,
    onBack: () -> Unit,
    onOpenMultiPagePicker: () -> Unit,
    onOpenBilibili: () -> Unit,
    onOpenNotes: () -> Unit,
    onOpenSettings: () -> Unit,
    onTransferToMain: (() -> Unit)?,
    applyStatusBarPadding: Boolean
) {
    val colors = BiliScriptTheme.colors
    Surface(
        color = colors.card,
        tonalElevation = 0.dp,
        shadowElevation = 0.dp,
        modifier = Modifier.testTag("reader_top_bar")
    ) {
        Column(modifier = if (applyStatusBarPadding) Modifier.statusBarsPadding() else Modifier) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = BiliScriptSpacing.xs, vertical = BiliScriptSpacing.xs),
                verticalAlignment = Alignment.CenterVertically
            ) {
                BiliTouchIconButton(
                    onClick = onBack,
                    contentDescription = "返回",
                    modifier = Modifier.testTag("reader_back_button")
                ) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
                        contentDescription = null
                    )
                }
                Text(
                    text = title,
                    style = MaterialTheme.typography.titleLarge,
                    color = colors.textPrimary,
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
                    tint = colors.accent,
                    modifier = Modifier.testTag("reader_open_bilibili_button")
                ) {
                    Icon(
                        imageVector = Icons.Rounded.PlayArrow,
                        contentDescription = null
                    )
                }
                if (showNotesAction) {
                    BiliTouchIconButton(
                        onClick = onOpenNotes,
                        contentDescription = "笔记",
                        enabled = canOpenBilibili,
                        modifier = Modifier.testTag("reader_notes_button")
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.EditNote,
                            contentDescription = null
                        )
                    }
                }
                if (onTransferToMain != null) {
                    BiliTouchIconButton(
                        onClick = onTransferToMain,
                        contentDescription = "转入主应用",
                        modifier = Modifier.testTag("reader_transfer_main_button")
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.OpenInFull,
                            contentDescription = null,
                            modifier = Modifier.size(20.dp)
                        )
                    }
                }
                BiliTouchIconButton(
                    onClick = onOpenSettings,
                    contentDescription = "设置",
                    modifier = Modifier.testTag("reader_settings_button")
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Settings,
                        contentDescription = null
                    )
                }
            }
            HorizontalDivider(color = colors.border, thickness = 1.dp)
        }
    }
}

@Composable
private fun UltraShortMergedHeaderBar(
    title: String,
    showTitle: Boolean,
    activeTab: String,
    onSelectTab: (String) -> Unit,
    hasMultiPages: Boolean,
    multiPageLabel: String,
    canOpenBilibili: Boolean,
    onBack: () -> Unit,
    onOpenMultiPagePicker: () -> Unit,
    onOpenBilibili: () -> Unit,
    onOpenNotes: () -> Unit,
    onOpenSettings: () -> Unit,
    onTransferToMain: (() -> Unit)?,
    applyStatusBarPadding: Boolean
) {
    val colors = BiliScriptTheme.colors
    val tabs = listOf(
        READER_TAB_SUBTITLES to "字幕",
        READER_TAB_OVERVIEW to "概览",
        READER_TAB_CHAT to "对话"
    )
    Surface(
        color = colors.card,
        tonalElevation = 0.dp,
        shadowElevation = 0.dp,
        modifier = Modifier.testTag("reader_compact_merged_bar")
    ) {
        Column(modifier = if (applyStatusBarPadding) Modifier.statusBarsPadding() else Modifier) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(48.dp)
                    .padding(horizontal = BiliScriptSpacing.xs),
                verticalAlignment = Alignment.CenterVertically
            ) {
                BiliTouchIconButton(
                    onClick = onBack,
                    contentDescription = "返回",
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
                    Row(
                        modifier = Modifier
                            .clip(RoundedCornerShape(BiliScriptRadius.md))
                            .background(colors.surface2)
                            .padding(2.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(2.dp)
                    ) {
                        tabs.forEach { (value, label) ->
                            val selected = value == activeTab
                            val itemShape = RoundedCornerShape(BiliScriptRadius.sm)
                            Box(
                                contentAlignment = Alignment.Center,
                                modifier = Modifier
                                    .heightIn(min = BiliScriptTouchMin)
                                    .clip(itemShape)
                                    .background(if (selected) colors.accentSoft else Color.Transparent, itemShape)
                                    .selectable(
                                        selected = selected,
                                        role = Role.Tab,
                                        onClick = { if (!selected) onSelectTab(value) }
                                    )
                                    .padding(horizontal = BiliScriptSpacing.sm)
                            ) {
                                Text(
                                    text = label,
                                    style = MaterialTheme.typography.labelMedium.copy(
                                        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal
                                    ),
                                    color = if (selected) colors.accent else colors.textSecondary,
                                    maxLines = 1
                                )
                            }
                        }
                    }
                    if (showTitle) {
                        Text(
                            text = title,
                            style = MaterialTheme.typography.titleSmall,
                            color = colors.textPrimary,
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
                if (onTransferToMain != null) {
                    BiliTouchIconButton(
                        onClick = onTransferToMain,
                        contentDescription = "转入主应用",
                        modifier = Modifier.testTag("reader_transfer_main_button")
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.OpenInFull,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp)
                        )
                    }
                }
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
            HorizontalDivider(color = colors.border, thickness = 1.dp)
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
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(colors.card)
                        .padding(horizontal = BiliScriptSpacing.md, vertical = BiliScriptSpacing.xs)
                ) {
                    BiliSegmentedControl(
                        options = listOf(
                            BiliSegmentOption(READER_TAB_SUBTITLES, "字幕"),
                            BiliSegmentOption(READER_TAB_OVERVIEW, "概览")
                        ),
                        selected = leftTab,
                        onSelect = onSelectLeftTab
                    )
                }
                HorizontalDivider(color = colors.border, thickness = 1.dp)
                Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
                    if (leftTab == READER_TAB_OVERVIEW) overviewContent() else subtitlesContent()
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
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(colors.card)
                        .padding(horizontal = BiliScriptSpacing.md, vertical = BiliScriptSpacing.xs)
                ) {
                    BiliSegmentedControl(
                        options = listOf(
                            BiliSegmentOption(READER_TAB_CHAT, "AI 对话"),
                            BiliSegmentOption(READER_TAB_NOTES, "笔记")
                        ),
                        selected = rightTab,
                        onSelect = onSelectRightTab
                    )
                }
                HorizontalDivider(color = colors.border, thickness = 1.dp)
                Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
                    if (rightTab == READER_TAB_NOTES) notesContent() else chatContent()
                }
            }
        }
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
