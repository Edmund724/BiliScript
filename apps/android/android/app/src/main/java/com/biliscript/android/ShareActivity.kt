package com.biliscript.android

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import com.biliscript.android.model.ConversationSummaryModel
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.navigation.LocalRequestNotificationPermission
import com.biliscript.android.ui.navigation.SyncSystemBars
import com.biliscript.android.ui.navigation.mainAuthLoginIntent
import com.biliscript.android.ui.navigation.mainReaderIntent
import com.biliscript.android.ui.navigation.mainSettingsIntent
import com.biliscript.android.ui.reader.LocalReaderSessionObserver
import com.biliscript.android.ui.reader.NotesPanel
import com.biliscript.android.ui.reader.READER_TAB_CHAT
import com.biliscript.android.ui.reader.READER_TAB_SUBTITLES
import com.biliscript.android.ui.reader.ReaderConversationHistoryPanel
import com.biliscript.android.ui.reader.ReaderSessionState
import com.biliscript.android.ui.reader.ReaderWorkspaceScreen
import com.biliscript.android.ui.reader.applyResponsiveOrientation
import com.biliscript.android.ui.reader.snapshotMatchesTarget
import com.biliscript.android.ui.share.CompanionSheetDetent
import com.biliscript.android.ui.share.DraggableCompanionSheet
import com.biliscript.android.ui.share.InSheetNavigatorHost
import com.biliscript.android.ui.share.InSheetQuickSettingsContent
import com.biliscript.android.ui.share.InSheetRoute
import com.biliscript.android.ui.share.InSheetSubpageScaffold
import com.biliscript.android.ui.share.rememberInSheetNavigator
import com.biliscript.android.ui.theme.BiliPrimaryButton
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliSurfaceCard
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch

/**
 * Translucent draggable companion overlay for ACTION_SEND / ACTION_PROCESS_TEXT.
 * Remains alive in Recents when jumping back to Bilibili; explicit user dismissal
 * or transferring to MainActivity removes this auxiliary task cleanly.
 */
class ShareActivity : ComponentActivity() {
    private val activeSession = MutableStateFlow<ReaderSessionState?>(null)
    private val launchGeneration = MutableStateFlow(0L)
    private lateinit var notificationPermissionLauncher: ActivityResultLauncher<String>
    private var requestedNotifications = false
    private var visible = false

    override fun onStart() {
        super.onStart()
        visible = true
        (application as ReaderApplication).keepAlive.started()
    }

    override fun onStop() {
        visible = false
        (application as ReaderApplication).keepAlive.stopped()
        super.onStop()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        applyResponsiveOrientation()
        enableEdgeToEdge()
        // Compose renders the animated scrim tied to sheet drag progress; disable static window dim.
        window.clearFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)

        val app = application as ReaderApplication
        app.ensureFeaturesRegistered()
        app.windowCoordinator.registerShareWindow(this)
        notificationPermissionLauncher = registerForActivityResult(
            ActivityResultContracts.RequestPermission()
        ) { granted ->
            if (granted) app.keepAlive.refreshNotifications()
        }

        val restored = ReaderSessionState.fromBundle(savedInstanceState)
        activeSession.value = if (restored != null && restored.hasTarget()) {
            if (restored.clipKey.isNotBlank()) {
                restored.resolveWithActiveTask(app.reader.activeTask(restored.clipKey))
            } else {
                restored
            }
        } else {
            sharedVideo(intent)?.let { ReaderSessionState(input = it) }
        }

        setContent {
            val store = remember(app.reader) { app.store }
            val settings by store.settings.collectAsState()
            val snapshot by store.snapshot.collectAsState()
            val session by activeSession.collectAsState()
            val generation by launchGeneration.collectAsState()
            var sheetDetent by rememberSaveable { mutableStateOf(CompanionSheetDetent.Half) }
            val navigator = rememberInSheetNavigator()
            val watchOwner = remember { Any() }

            val activeClipKey = if (session?.hasTarget() == true) {
                session?.clipKey?.takeIf { it.isNotBlank() }
                    ?: snapshot?.takeIf { snapshotMatchesTarget(it, session?.input.orEmpty(), "") }?.clipKey.orEmpty()
            } else {
                ""
            }

            DisposableEffect(watchOwner, activeClipKey) {
                app.keepAlive.watch(watchOwner, activeClipKey.ifBlank { null })
                onDispose {
                    app.keepAlive.watch(watchOwner, null)
                }
            }

            LaunchedEffect(store) {
                store.refreshSettings()
                launch(Dispatchers.IO) {
                    app.authManager.initialize(store)
                }
            }

            LaunchedEffect(generation) {
                if (generation > 0L) {
                    navigator.resetToRoot()
                    sheetDetent = CompanionSheetDetent.Half
                }
            }

            BiliScriptTheme(
                mode = settings.readerTheme,
                palette = settings.readerPalette,
                fontSizeScale = settings.readerFontSizeScale
            ) {
                SyncSystemBars(isDark = BiliScriptTheme.isDark)
                CompositionLocalProvider(
                    LocalRequestNotificationPermission provides ::requestNotificationPermissionIfNeeded,
                    LocalReaderSessionObserver provides { updated ->
                        if (updated.hasTarget()) {
                            activeSession.value = updated
                        }
                    }
                ) {
                    DraggableCompanionSheet(
                        detent = sheetDetent,
                        onDetentChange = { sheetDetent = it },
                        onDismiss = ::dismissOverlay,
                        modifier = Modifier.testTag("share_reader_host")
                    ) { requestFullSheet ->
                        val currentSession = session
                        if (currentSession == null || !currentSession.hasTarget()) {
                            BackHandler { dismissOverlay() }
                            ShareInvalidInputContent(onClose = ::dismissOverlay)
                        } else {
                            InSheetNavigatorHost(
                                navigator = navigator,
                                onDismissRoot = ::dismissOverlay
                            ) { sheetRoute ->
                                when (sheetRoute) {
                                    InSheetRoute.ReaderRoot -> {
                                        ReaderWorkspaceScreen(
                                            route = currentSession.toRoute(),
                                            store = store,
                                            onBack = ::dismissOverlay,
                                            onOpenSettings = { group ->
                                                navigator.push(InSheetRoute.QuickSettings(group))
                                            },
                                            onOpenAuthLogin = ::openAuthLoginInMainApp,
                                            applySystemInsets = false,
                                            onTransferToMain = ::transferToMainApp,
                                            onOpenNotesExternal = {
                                                navigator.push(InSheetRoute.Notes)
                                            },
                                            onOpenConversationHistoryExternal = {
                                                navigator.push(InSheetRoute.ConversationHistory)
                                            },
                                            onRequestFullSheet = requestFullSheet
                                        )
                                    }
                                    InSheetRoute.Notes -> {
                                        InSheetSubpageScaffold(
                                            title = "笔记与摘录",
                                            onBack = { navigator.pop() },
                                            pageTag = "in_sheet_notes_page"
                                        ) {
                                            ShareInSheetNotesPage(
                                                store = store,
                                                onJumpToBilibili = ::jumpCurrentClipToBilibili,
                                                onRequestFullSheet = requestFullSheet
                                            )
                                        }
                                    }
                                    InSheetRoute.ConversationHistory -> {
                                        InSheetSubpageScaffold(
                                            title = "对话历史",
                                            onBack = { navigator.pop() },
                                            pageTag = "in_sheet_history_page"
                                        ) {
                                            ShareInSheetHistoryPage(
                                                store = store,
                                                activeConversationId = currentSession.conversationId,
                                                onSelectConversation = { id ->
                                                    activeSession.value = currentSession.copy(
                                                        activeTab = READER_TAB_CHAT,
                                                        conversationId = id,
                                                        isNewConversation = false
                                                    )
                                                    navigator.pop()
                                                },
                                                onNewConversation = {
                                                    activeSession.value = currentSession.copy(
                                                        activeTab = READER_TAB_CHAT,
                                                        conversationId = "",
                                                        isNewConversation = true
                                                    )
                                                    navigator.pop()
                                                },
                                                onDeletedActiveConversation = {
                                                    activeSession.value = currentSession.copy(
                                                        activeTab = READER_TAB_CHAT,
                                                        conversationId = "",
                                                        isNewConversation = true
                                                    )
                                                }
                                            )
                                        }
                                    }
                                    is InSheetRoute.QuickSettings -> {
                                        InSheetSubpageScaffold(
                                            title = "快捷设置",
                                            onBack = { navigator.pop() },
                                            pageTag = "in_sheet_settings_page"
                                        ) {
                                            InSheetQuickSettingsContent(
                                                settings = settings,
                                                onUpdateSettings = { patch -> store.updateSettings(patch) },
                                                onOpenFullSettingsInMain = { openSettingsInMainApp(sheetRoute.initialGroup) }
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        activeSession.value?.takeIf { it.hasTarget() }?.writeToBundle(outState)
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        applyResponsiveOrientation(newConfig)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        activeSession.value = sharedVideo(intent)?.let { ReaderSessionState(input = it) }
        launchGeneration.value += 1L
    }

    override fun onDestroy() {
        (application as ReaderApplication).windowCoordinator.unregisterShareWindow(this)
        super.onDestroy()
    }

    private fun dismissOverlay() {
        if (!isFinishing) {
            finishAndRemoveTask()
        }
    }

    private fun jumpCurrentClipToBilibili(seconds: Double?) {
        val clip = (application as ReaderApplication).store.snapshot.value?.clip ?: return
        val uri = playbackUri(clip.rawClipJson, seconds) ?: return
        openPlayer(uri)
    }

    private fun transferToMainApp() {
        val app = application as ReaderApplication
        val session = activeSession.value
        val snapshot = app.store.snapshot.value
        val targetInput = session?.input?.takeIf { it.isNotBlank() }
            ?: snapshot?.clip?.url?.takeIf { it.isNotBlank() }
            ?: snapshot?.clip?.bvid.orEmpty()
        val targetClipKey = session?.clipKey?.takeIf { it.isNotBlank() }
            ?: snapshot?.clipKey.orEmpty()
        val targetTab = session?.activeTab ?: READER_TAB_SUBTITLES
        val targetConversationId = if (session?.isNewConversation == true) {
            ""
        } else {
            session?.conversationId?.takeIf { it.isNotBlank() }
                ?: snapshot?.conversationId.orEmpty()
        }

        val targetIntent = if (targetInput.isNotBlank() || targetClipKey.isNotBlank()) {
            mainReaderIntent(
                context = this,
                input = targetInput,
                clipKey = targetClipKey,
                initialTab = targetTab,
                conversationId = targetConversationId,
                isNewConversation = session?.isNewConversation == true
            )
        } else {
            Intent(this, MainActivity::class.java).addFlags(
                Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
            )
        }
        startActivity(targetIntent)
        app.windowCoordinator.closeActiveShareWindow()
        if (!isFinishing) {
            finishAndRemoveTask()
        }
    }

    private fun openSettingsInMainApp(initialGroup: String = "appearance") {
        val app = application as ReaderApplication
        startActivity(mainSettingsIntent(this, initialGroup))
        app.windowCoordinator.closeActiveShareWindow()
        if (!isFinishing) {
            finishAndRemoveTask()
        }
    }

    private fun openAuthLoginInMainApp() {
        val app = application as ReaderApplication
        startActivity(mainAuthLoginIntent(this))
        app.windowCoordinator.closeActiveShareWindow()
        if (!isFinishing) {
            finishAndRemoveTask()
        }
    }

    internal fun requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT < 33 || !visible || requestedNotifications) return
        val permission = Manifest.permission.POST_NOTIFICATIONS
        if (checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED ||
            shouldShowRequestPermissionRationale(permission)
        ) return
        requestedNotifications = true
        notificationPermissionLauncher.launch(permission)
    }
}

@Composable
private fun ShareInSheetNotesPage(
    store: ReaderStore,
    onJumpToBilibili: (Double) -> Unit,
    onRequestFullSheet: () -> Unit
) {
    val snapshot by store.snapshot.collectAsState()
    val settings by store.settings.collectAsState()
    val scope = rememberCoroutineScope()
    val clipKey = snapshot?.clipKey.orEmpty()

    var draft by remember(clipKey) { mutableStateOf(snapshot?.noteDraft.orEmpty()) }
    var dirty by remember(clipKey) { mutableStateOf(false) }
    var saving by remember(clipKey) { mutableStateOf(false) }
    var savedNotice by remember(clipKey) { mutableStateOf<String?>(null) }
    var highlights by remember(clipKey) { mutableStateOf(snapshot?.highlights.orEmpty()) }

    LaunchedEffect(snapshot?.noteDraft, snapshot?.highlights) {
        val current = snapshot ?: return@LaunchedEffect
        if (!dirty) draft = current.noteDraft
        highlights = current.highlights
    }

    LaunchedEffect(clipKey, draft, dirty) {
        if (!dirty || clipKey.isBlank()) return@LaunchedEffect
        delay(600L)
        saving = true
        store.saveNoteDraft(clipKey, draft).onSuccess {
            dirty = false
            savedNotice = "已保存"
        }
        saving = false
    }

    NotesPanel(
        clip = snapshot?.clip,
        overview = snapshot?.overview,
        cues = snapshot?.clip?.subtitleBody.orEmpty(),
        secondaryCues = snapshot?.secondaryBody.orEmpty(),
        settings = settings,
        noteDraft = draft,
        onNoteDraftChange = {
            draft = it
            dirty = true
            savedNotice = null
        },
        saving = saving,
        savedNotice = savedNotice,
        highlights = highlights,
        onSaveNow = {
            if (clipKey.isBlank()) return@NotesPanel
            scope.launch {
                saving = true
                store.saveNoteDraft(clipKey, draft).onSuccess {
                    dirty = false
                    savedNotice = "已保存"
                }
                saving = false
            }
        },
        onFlushDraft = {
            if (!dirty || clipKey.isBlank()) return@NotesPanel
            val draftToPersist = draft
            dirty = false
            CoroutineScope(SupervisorJob() + Dispatchers.Default).launch {
                store.saveNoteDraft(clipKey, draftToPersist)
            }
        },
        onDeleteHighlight = { id ->
            if (clipKey.isBlank()) return@NotesPanel
            val updated = highlights.filterNot { it.id == id }
            highlights = updated
            scope.launch {
                store.saveHighlights(clipKey, updated)
            }
        },
        onJumpToBilibili = onJumpToBilibili,
        onRequestFullSheet = onRequestFullSheet
    )
}

@Composable
private fun ShareInSheetHistoryPage(
    store: ReaderStore,
    activeConversationId: String,
    onSelectConversation: (String) -> Unit,
    onNewConversation: () -> Unit,
    onDeletedActiveConversation: () -> Unit = {}
) {
    val scope = rememberCoroutineScope()
    var conversations by remember { mutableStateOf<List<ConversationSummaryModel>>(emptyList()) }
    var loading by remember { mutableStateOf(true) }

    LaunchedEffect(store) {
        loading = true
        store.listConversations().onSuccess { conversations = it }
        loading = false
    }

    ReaderConversationHistoryPanel(
        conversations = conversations,
        activeConversationId = activeConversationId,
        loading = loading,
        onSelectConversation = { item -> onSelectConversation(item.id) },
        onNewConversation = onNewConversation,
        onDeleteConversation = { id ->
            scope.launch {
                store.deleteConversation(id)
                conversations = conversations.filterNot { it.id == id }
                if (id == activeConversationId) {
                    onDeletedActiveConversation()
                }
            }
        }
    )
}

@Composable
private fun ShareInvalidInputContent(onClose: () -> Unit) {
    val colors = BiliScriptTheme.colors
    Box(
        modifier = Modifier
            .fillMaxSize()
            .padding(BiliScriptSpacing.lg)
            .testTag("share_invalid_input"),
        contentAlignment = Alignment.Center
    ) {
        BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
            Text(
                text = "未识别到 B 站视频",
                style = MaterialTheme.typography.titleLarge,
                color = colors.textPrimary
            )
            Spacer(modifier = Modifier.height(BiliScriptSpacing.sm))
            Text(
                text = "分享文本中未包含有效的 B 站视频链接或 BV/av 编号，请在 B 站视频页重新分享。",
                style = MaterialTheme.typography.bodyMedium,
                color = colors.textSecondary
            )
            Spacer(modifier = Modifier.height(BiliScriptSpacing.lg))
            BiliPrimaryButton(
                text = "关闭",
                onClick = onClose,
                modifier = Modifier.fillMaxWidth()
            )
        }
    }
}
