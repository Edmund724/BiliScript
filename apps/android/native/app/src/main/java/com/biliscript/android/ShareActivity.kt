package com.biliscript.android

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import android.view.KeyEvent
import android.view.KeyboardShortcutGroup
import android.view.Menu
import androidx.activity.ComponentActivity
import com.biliscript.android.ui.navigation.KeyboardShortcuts
import com.biliscript.android.ui.navigation.LocalKeyboardShortcuts
import com.biliscript.android.ui.navigation.handleKeyboardShortcuts
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.TextButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.core.view.WindowCompat
import androidx.lifecycle.viewmodel.compose.viewModel
import com.biliscript.android.ui.chat.ChatDrafts
import com.biliscript.android.ui.chat.VideoChatHistory
import com.biliscript.android.ui.navigation.LocalRequestNotificationPermission
import com.biliscript.android.ui.navigation.SyncSystemBars
import com.biliscript.android.ui.navigation.mainAuthLoginIntent
import com.biliscript.android.ui.navigation.mainSettingsIntent
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.reader.ArticleWorkspace
import com.biliscript.android.ui.reader.LocalReaderSessionObserver
import com.biliscript.mobile.core.ReadingInput
import com.biliscript.mobile.reader.READER_TAB_CHAT
import com.biliscript.mobile.reader.READER_TAB_SUBTITLES
import com.biliscript.android.ui.share.VideoHandoff
import com.biliscript.android.ui.reader.ReaderSessionState
import com.biliscript.android.ui.reader.ReaderWorkspaceController
import com.biliscript.android.ui.reader.ReaderWorkspaceScreen
import com.biliscript.android.ui.reader.applyResponsiveOrientation
import com.biliscript.android.ui.theme.avoidWindowFold
import com.biliscript.android.ui.reader.snapshotMatchesTarget
import com.biliscript.android.ui.share.CompanionSheetDetent
import com.biliscript.android.ui.share.DraggableCompanionSheet
import com.biliscript.android.ui.share.InSheetNavigatorHost
import com.biliscript.android.ui.share.InSheetQuickSettingsContent
import com.biliscript.android.ui.share.InSheetRoute
import com.biliscript.android.ui.share.InSheetSubpageScaffold
import com.biliscript.android.ui.share.rememberInSheetNavigator
import com.biliscript.mobile.theme.BiliPrimaryButton
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliSurfaceCard
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch

/**
 * Translucent draggable companion overlay for ACTION_SEND / ACTION_PROCESS_TEXT.
 * Remains alive in Recents when jumping back to Bilibili; explicit user dismissal
 * or opening full settings/login in MainActivity removes this auxiliary task cleanly.
 */
class ShareActivity : ComponentActivity() {
    private val shortcuts = KeyboardShortcuts()

    override fun onKeyShortcut(keyCode: Int, event: KeyEvent): Boolean =
        shortcuts.handle(event) || super.onKeyShortcut(keyCode, event)

    override fun onProvideKeyboardShortcuts(data: MutableList<KeyboardShortcutGroup>?, menu: Menu?, deviceId: Int) {
        super.onProvideKeyboardShortcuts(data, menu, deviceId)
        shortcuts.addTo(data)
    }

    private val activeSession = MutableStateFlow<ReaderSessionState?>(null)
    private val launchTarget = MutableStateFlow<Pair<Long, ReaderSessionState?>>(0L to null)
    private var pendingOpen by mutableStateOf(false)
    private lateinit var notificationPermissionLauncher: ActivityResultLauncher<String>
    private var requestedNotifications = false
    private var visible = false

    override fun onStart() {
        super.onStart()
        visible = true
        QuickCompanion.readerStarted()
        (application as ReaderApplication).keepAlive.started()
    }

    override fun onStop() {
        visible = false
        QuickCompanion.readerStopped(this, activeSession.value?.takeUnless { QuickCompanion.isLookup(intent) })
        (application as ReaderApplication).keepAlive.stopped()
        super.onStop()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        applyResponsiveOrientation()
        WindowCompat.enableEdgeToEdge(window)
        // Compose renders the animated scrim tied to sheet drag progress; disable static window dim.
        window.clearFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)

        val app = application as ReaderApplication
        app.windowCoordinator.registerShareWindow(this)
        notificationPermissionLauncher = registerForActivityResult(
            ActivityResultContracts.RequestPermission()
        ) { granted ->
            if (granted) app.keepAlive.refreshNotifications()
        }

        val restored = ReaderSessionState.fromBundle(savedInstanceState) ?: QuickCompanion.resumeSession(intent)
        val initialSession = if (restored != null && restored.clipKey.isNotBlank()) {
            restored.resolveWithActiveTask(app.reader.activeTask(restored.clipKey, restored.conversationId.ifBlank { null }))
        } else {
            restored ?: sharedReadingInput(intent)?.let(::chatSession)
        }
        activeSession.value = initialSession
        launchTarget.value = 0L to initialSession
        pendingOpen = savedInstanceState == null && initialSession != null &&
            intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0

        setContent {
            val store = remember(app.reader) { app.store }
            val settings by store.settings.collectAsState()
            val snapshot by store.snapshot.collectAsState()
            val session by activeSession.collectAsState()
            val incomingLaunch by launchTarget.collectAsState()
            val opening by store.videoOpening.collectAsState()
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
                store.refreshSettings().onFailure {
                    if (store.videoOpening.value == null && pendingOpen) {
                        launchTarget.value.second?.let(::openSubtitles)
                    }
                }
                launch(Dispatchers.IO) {
                    app.authManager.initialize()
                }
            }

            LaunchedEffect(incomingLaunch.first) {
                if (incomingLaunch.first > 0L) {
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
                BiliRiskDialog(app.authManager.requests)
                val chatDrafts = viewModel<ChatDrafts>()
                val drafts = chatDrafts.reader
                val (generation, requested) = incomingLaunch
                var resolved by remember(generation) {
                    val cached = chatDrafts.article?.takeIf { generation == 0L && it.url == requested?.input }
                    mutableStateOf<ReadingInput?>(cached?.let { ReadingInput.Article(it) })
                }
                if (requested != null && requested.clipKey.isBlank() && resolved == null) {
                    key(generation) {
                        ResolveSharedInput(store, requested.input, ::dismissOverlay) { target ->
                            if (generation != launchTarget.value.first || isFinishing) return@ResolveSharedInput
                            when (target) {
                                is ReadingInput.Article -> {
                                    pendingOpen = false
                                    chatDrafts.selectArticle(target.article)
                                    activeSession.value = requested.copy(input = target.article.url)
                                }
                                is ReadingInput.Video -> {
                                    chatDrafts.selectArticle(null)
                                    val video = requested.copy(input = target.input)
                                    activeSession.value = video
                                    launchTarget.value = generation to video
                                }
                            }
                            resolved = target
                        }
                    }
                    return@BiliScriptTheme
                }
                val article = (resolved as? ReadingInput.Article)?.article
                if (pendingOpen && requested != null && article == null) {
                    val current = opening ?: return@BiliScriptTheme
                    val preference = remember(generation) { current }
                    if (preference != current) {
                        LaunchedEffect(generation) { openSubtitles(requested) }
                        return@BiliScriptTheme
                    } else if (preference.mode == VideoOpenMode.READER) {
                        LaunchedEffect(generation) { pendingOpen = false }
                    } else {
                        key(generation) {
                            VideoHandoff(
                                store = store,
                                input = requested.input,
                                opening = preference,
                                isCurrent = {
                                    pendingOpen && launchTarget.value.first == generation &&
                                        store.videoOpening.value == preference && !isFinishing
                                },
                                onRead = { video, pending ->
                                    drafts.pendingTranscription = pending
                                    if (video == null) openSubtitles(requested)
                                    else openSubtitles(requested.copy(input = video.url, clipKey = video.clipKey))
                                },
                                onCancel = ::dismissOverlay,
                                onDelivered = { video ->
                                    activeSession.value = requested.copy(input = video.url, clipKey = video.clipKey)
                                    finish()
                                }
                            )
                        }
                        return@BiliScriptTheme
                    }
                }
                CompositionLocalProvider(
                    LocalKeyboardShortcuts provides shortcuts,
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
                        modifier = Modifier.handleKeyboardShortcuts().avoidWindowFold().testTag("share_reader_host"),
                        inlineHandle = article == null && session?.hasTarget() == true &&
                            navigator.current == InSheetRoute.ReaderRoot
                    ) { requestFullSheet, requestDismiss ->
                        if (article != null) {
                            key(generation) {
                                ArticleWorkspace(
                                    article = article,
                                    drafts = chatDrafts,
                                    store = store,
                                    onOpenSettings = ::openSettingsInMainApp,
                                    onExit = requestDismiss
                                )
                            }
                            return@DraggableCompanionSheet
                        }
                        val currentSession = session
                        if (currentSession == null || !currentSession.hasTarget()) {
                            BackHandler(onBack = requestDismiss)
                            if (QuickCompanion.isLookup(intent)) {
                                key(generation) {
                                    QuickCompanionContent(
                                        store = store,
                                        onOpen = { input ->
                                            if (generation == launchTarget.value.first) {
                                                launchSession(chatSession(input))
                                            }
                                        },
                                        onClose = requestDismiss,
                                        onLogin = ::openAuthLoginInMainApp
                                    )
                                }
                            } else {
                                ShareInvalidInputContent(onClose = requestDismiss)
                            }
                        } else {
                            // Scope controller to valid share targets so invalid input never binds stale store snapshots.
                            val controllerScope = rememberCoroutineScope()
                            val workspaceController = remember(store, drafts) {
                                ReaderWorkspaceController(
                                    store = store,
                                    parentScope = controllerScope,
                                    initialRoute = currentSession.toRoute(),
                                    drafts = drafts,
                                    navigationMutex = app.navigation,
                                    onRequestNotificationPermission = ::requestNotificationPermissionIfNeeded
                                )
                            }
                            DisposableEffect(workspaceController) {
                                onDispose { workspaceController.close() }
                            }
                            val workspaceState by workspaceController.state.collectAsState()

                            LaunchedEffect(workspaceState.session) {
                                if (launchTarget.value.second?.hasTarget() == true && workspaceState.session.hasTarget()) {
                                    activeSession.value = workspaceState.session
                                }
                            }

                            LaunchedEffect(incomingLaunch.first) {
                                if (generation > 0L) {
                                    requested?.takeIf { it.hasTarget() }?.toRoute()?.let(workspaceController::bindRoute)
                                }
                            }

                            InSheetNavigatorHost(
                                navigator = navigator,
                                onDismissRoot = requestDismiss
                            ) { sheetRoute ->
                                when (sheetRoute) {
                                    InSheetRoute.ReaderRoot -> {
                                        ReaderWorkspaceScreen(
                                            route = currentSession.toRoute(),
                                            store = store,
                                            onExitVideo = requestDismiss,
                                            onOpenSettings = { group ->
                                                navigator.push(InSheetRoute.QuickSettings(group))
                                            },
                                            onOpenAuthLogin = ::openAuthLoginInMainApp,
                                            applySystemInsets = false,
                                            onTransferToMain = null,
                                            onOpenConversationHistoryExternal = {
                                                navigator.push(InSheetRoute.ConversationHistory)
                                            },
                                            onRequestFullSheet = requestFullSheet,
                                            controller = workspaceController,
                                            shareFocusChatMode = true,
                                            sheetIsFullscreen = sheetDetent == CompanionSheetDetent.Full,
                                            onToggleSheetFullscreen = {
                                                sheetDetent = if (sheetDetent == CompanionSheetDetent.Full) {
                                                    CompanionSheetDetent.Half
                                                } else {
                                                    CompanionSheetDetent.Full
                                                }
                                            },
                                        )
                                    }
                                    InSheetRoute.ConversationHistory -> {
                                        val historyListState = rememberLazyListState()
                                        val isHistoryScrolled by remember(historyListState) {
                                            derivedStateOf {
                                                historyListState.firstVisibleItemIndex > 0 ||
                                                    historyListState.firstVisibleItemScrollOffset > 0
                                            }
                                        }
                                        InSheetSubpageScaffold(
                                            title = "对话历史",
                                            isScrolled = isHistoryScrolled,
                                            onBack = { navigator.pop() },
                                            pageTag = "in_sheet_history_page"
                                        ) { topOverlayPadding ->
                                            VideoChatHistory(
                                                store = store,
                                                state = workspaceState,
                                                controller = workspaceController,
                                                onClose = { navigator.pop() },
                                                topOverlayPadding = topOverlayPadding,
                                                listState = historyListState
                                            )
                                        }
                                    }
                                    is InSheetRoute.QuickSettings -> {
                                        val quickSettingsScrollState = rememberScrollState()
                                        val isQuickSettingsScrolled by remember(quickSettingsScrollState) {
                                            derivedStateOf { quickSettingsScrollState.value > 0 }
                                        }
                                        InSheetSubpageScaffold(
                                            title = "快捷设置",
                                            isScrolled = isQuickSettingsScrolled,
                                            onBack = { navigator.pop() },
                                            pageTag = "in_sheet_settings_page"
                                        ) { topOverlayPadding ->
                                            InSheetQuickSettingsContent(
                                                settings = settings,
                                                onUpdateSettings = { patch -> store.updateSettings(patch) },
                                                onOpenFullSettingsInMain = { openSettingsInMainApp(sheetRoute.initialGroup) },
                                                topOverlayPadding = topOverlayPadding,
                                                scrollState = quickSettingsScrollState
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
        activeSession.value?.takeIf { it.hasTarget() }?.let {
            if (pendingOpen) it.copy(activeTab = READER_TAB_SUBTITLES, skipAutoOverview = true).writeToBundle(outState)
            else it.writeToBundle(outState)
        }
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        applyResponsiveOrientation(newConfig)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        val previousLookup = QuickCompanion.isLookup(this.intent)
        setIntent(intent)
        val resumed = QuickCompanion.resumeSession(intent)
        if (resumed != null && !previousLookup && activeSession.value != null &&
            (application as ReaderApplication).store.videoOpening.value?.mode == VideoOpenMode.READER
        ) return
        launchSession(resumed ?: sharedReadingInput(intent)?.let(::chatSession))
    }

    private fun chatSession(input: String) = ReaderSessionState(input = input, activeTab = READER_TAB_CHAT)

    private fun openSubtitles(session: ReaderSessionState) {
        launchSession(session.copy(activeTab = READER_TAB_SUBTITLES, skipAutoOverview = true), false)
    }

    private fun launchSession(nextSession: ReaderSessionState?, usePreference: Boolean = true) {
        pendingOpen = usePreference && nextSession != null
        activeSession.value = nextSession
        launchTarget.value = (launchTarget.value.first + 1L) to nextSession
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

    private fun openSettingsInMainApp(initialGroup: String = "") {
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
private fun ResolveSharedInput(
    store: ReaderStore,
    input: String,
    onClose: () -> Unit,
    onResolved: (ReadingInput) -> Unit
) {
    var attempt by remember { mutableStateOf(0) }
    var failed by remember { mutableStateOf(false) }
    LaunchedEffect(attempt) {
        store.resolveReadingInput(input).onSuccess(onResolved).onFailure { failed = true }
    }
    AlertDialog(
        containerColor = BiliScriptTheme.colors.card,
        onDismissRequest = onClose,
        text = {
            Text(
                if (failed) "无法读取 B 站内容，请检查链接、访问权限和网络后重试。" else "正在读取 B 站内容…",
                color = BiliScriptTheme.colors.textPrimary
            )
        },
        confirmButton = {
            if (failed) TextButton(onClick = {
                failed = false
                attempt++
            }) { Text("重试") }
        },
        dismissButton = { TextButton(onClick = onClose) { Text("取消") } }
    )
}

@Composable
private fun ShareInvalidInputContent(onClose: () -> Unit) {
    val colors = BiliScriptTheme.colors
    Box(
        modifier = Modifier
            .fillMaxSize()
            .navigationBarsPadding()
            .padding(BiliScriptTheme.pageGutter)
            .testTag("share_invalid_input"),
        contentAlignment = Alignment.Center
    ) {
        BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
            Text(
                text = "未识别到 B 站内容",
                style = MaterialTheme.typography.titleLarge,
                color = colors.textPrimary
            )
            Spacer(modifier = Modifier.height(BiliScriptSpacing.related))
            Text(
                text = "请从 B 站分享图文链接、视频链接或 BV/av 号。",
                style = MaterialTheme.typography.bodyMedium,
                color = colors.textSecondary
            )
            Spacer(modifier = Modifier.height(BiliScriptSpacing.group))
            BiliPrimaryButton(
                text = "关闭",
                onClick = onClose,
                modifier = Modifier.fillMaxWidth()
            )
        }
    }
}
