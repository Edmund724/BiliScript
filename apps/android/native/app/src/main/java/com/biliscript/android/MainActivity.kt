package com.biliscript.android

import android.Manifest
import android.app.Application
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.os.Build
import android.os.Bundle
import android.view.KeyEvent
import android.view.KeyboardShortcutGroup
import android.view.Menu
import androidx.activity.ComponentActivity
import com.biliscript.android.ui.navigation.KeyboardShortcuts
import com.biliscript.android.ui.navigation.LocalKeyboardShortcuts
import androidx.activity.compose.setContent
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.core.view.WindowCompat
import com.biliscript.android.auth.BiliAuthManager
import com.biliscript.android.auth.BiliCredentialStore
import com.biliscript.android.auth.clearLoginReturnNotification
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.store.WindowCoordinator
import com.biliscript.android.ui.navigation.ActiveReaderObserverState
import com.biliscript.android.ui.navigation.AppNavHost
import com.biliscript.android.ui.navigation.LocalRequestNotificationPermission
import com.biliscript.android.ui.navigation.MainLaunchRequest
import com.biliscript.android.ui.navigation.ReaderRoute
import com.biliscript.android.ui.navigation.SyncSystemBars
import com.biliscript.android.ui.navigation.parseMainLaunchIntent
import com.biliscript.android.ui.reader.LocalReaderSessionObserver
import com.biliscript.android.ui.reader.ReaderSessionState
import com.biliscript.android.ui.reader.applyResponsiveOrientation
import com.biliscript.android.ui.home.BiliCoverImageLoader
import com.biliscript.android.ui.richmedia.RichMediaSandboxEngine
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliConfirmDialog
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import java.io.File
import java.util.concurrent.atomic.AtomicLong

internal val appBiliRequests by lazy { BiliRequests() }

class ReaderApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        if (isMainProcess()) {
            // 旧版本下载的画面字幕模型不再使用，启动时清理。
            File(noBackupFilesDir, "ocr").deleteRecursively()
        }
    }

    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        RichMediaSandboxEngine.onTrimMemory(level)
        BiliCoverImageLoader.onTrimMemory(level)
    }

    internal fun isMainProcess(): Boolean = Application.getProcessName() == packageName

    internal val keepAlive by lazy { AndroidKeepAlive(this) }
    internal val storage by lazy { NativeStorage(this) }
    internal val authManager by lazy {
        BiliAuthManager(
            context = this,
            credentialStore = BiliCredentialStore(storage),
            requests = appBiliRequests
        )
    }
    internal val reader by lazy {
        val http = if (isMainProcess()) {
            NativeHttp(
                authCookies = authManager::currentAuthCookies,
                beforeBiliRequest = { authManager.ensureSessionFresh() },
                requests = authManager.requests
            )
        } else {
            NativeHttp()
        }
        ReaderHost(this, storage = storage, http = http, keepAlive = keepAlive)
    }
    internal val bootstrapPrefs by lazy { UiBootstrapPrefs(this) }
    internal val readingFont by lazy { ReadingFontStore(this) }
    private val storeLock = Any()
    private var cachedStoreHost: ReaderHost? = null
    private var cachedStore: ReaderStore? = null
    internal val store: ReaderStore
        get() = synchronized(storeLock) {
            val currentHost = reader
            val existing = cachedStore
            if (existing != null && cachedStoreHost === currentHost) {
                existing
            } else {
                existing?.close()
                ReaderStore(this, currentHost, bootstrapPrefs, authManager).also {
                    cachedStoreHost = currentHost
                    cachedStore = it
                }
            }
        }
    internal val windowCoordinator by lazy { WindowCoordinator() }
    internal val navigation = Mutex()
}

@Composable
internal fun BiliRiskDialog(requests: BiliRequests) {
    val visible by requests.notice.collectAsState()
    if (visible) BiliConfirmDialog(
        title = "已暂停 B 站请求",
        message = "B 站触发风控或限制了请求频率。请稍后或完成官方验证后再恢复，并重新执行刚才的操作。",
        confirmLabel = "恢复请求",
        dismissLabel = "保持暂停",
        onConfirm = requests::resume,
        onDismiss = requests::dismiss
    )
}

open class MainActivity : ComponentActivity() {
    private val shortcuts = KeyboardShortcuts()

    override fun onKeyShortcut(keyCode: Int, event: KeyEvent): Boolean =
        shortcuts.handle(event) || super.onKeyShortcut(keyCode, event)

    override fun onProvideKeyboardShortcuts(data: MutableList<KeyboardShortcutGroup>?, menu: Menu?, deviceId: Int) {
        super.onProvideKeyboardShortcuts(data, menu, deviceId)
        shortcuts.addTo(data)
    }

    private val nextLaunchId = AtomicLong(0L)
    private val pendingLaunchRequest = MutableStateFlow<MainLaunchRequest?>(null)
    private val activeReaderState = MutableStateFlow(ActiveReaderObserverState())
    private val renderedTitle = MutableStateFlow("")
    private val renderedConversationText = MutableStateFlow("")

    private lateinit var notificationPermissionLauncher: ActivityResultLauncher<String>
    private var requestedNotifications = false
    private var visible = false
    private var lastSavedSession: ReaderSessionState? = null

    internal val activeTitle = renderedTitle.asStateFlow()
    internal val activeConversationText = renderedConversationText.asStateFlow()
    internal val activeReaderRoute = MutableStateFlow<ReaderRoute?>(null)

    override fun onResume() {
        super.onResume()
        clearLoginReturnNotification(this)
    }

    override fun onStart() {
        super.onStart()
        visible = true
        QuickCompanion.readerStarted()
        (application as ReaderApplication).keepAlive.started()
    }

    override fun onStop() {
        visible = false
        QuickCompanion.readerStopped(this)
        (application as ReaderApplication).keepAlive.stopped()
        super.onStop()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        applyResponsiveOrientation()
        WindowCompat.enableEdgeToEdge(window)
        val app = application as ReaderApplication
        notificationPermissionLauncher = registerForActivityResult(
            ActivityResultContracts.RequestPermission()
        ) { granted ->
            if (granted) app.keepAlive.refreshNotifications()
        }
        handleLaunchIntent(intent)
        if (savedInstanceState != null && pendingLaunchRequest.value == null) {
            val saved = ReaderSessionState.fromBundle(savedInstanceState)
            if (saved != null && saved.hasTarget()) {
                val resolved = if (saved.clipKey.isNotBlank()) {
                    saved.resolveWithActiveTask(app.reader.activeTask(saved.clipKey))
                } else {
                    saved
                }
                lastSavedSession = resolved
                pendingLaunchRequest.value = MainLaunchRequest(
                    requestId = nextLaunchId.incrementAndGet(),
                    input = resolved.input,
                    clipKey = resolved.clipKey,
                    initialTab = resolved.activeTab,
                    conversationId = if (resolved.isNewConversation) "" else resolved.conversationId,
                    isNewConversation = resolved.isNewConversation,
                    skipAutoOverview = resolved.skipAutoOverview
                )
            }
        }

        setContent {
            val bootstrap = remember { app.bootstrapPrefs.read() }
            val store = remember(app.reader) { app.store }
            val settings by store.settings.collectAsState()
            val launchRequest by pendingLaunchRequest.collectAsState()

            LaunchedEffect(store) {
                store.refreshSettings()
                launch(Dispatchers.IO) {
                    app.authManager.initialize()
                    if (app.authManager.hasStoredSession() && !app.authManager.requests.paused) {
                        app.authManager.ensureSessionFresh()
                    }
                }
            }

            BiliScriptTheme(
                mode = settings.readerTheme,
                palette = settings.readerPalette,
                fontSizeScale = settings.readerFontSizeScale
            ) {
                SyncSystemBars(isDark = BiliScriptTheme.isDark)
                BiliRiskDialog(app.authManager.requests)
                CompositionLocalProvider(
                    LocalKeyboardShortcuts provides shortcuts,
                    LocalRequestNotificationPermission provides ::requestNotificationPermissionIfNeeded,
                    LocalReaderSessionObserver provides { session ->
                        lastSavedSession = session.takeIf { it.hasTarget() }
                    }
                ) {
                    AppNavHost(
                        store = store,
                        initialOnboarded = bootstrap.onboarded,
                        launchRequest = launchRequest,
                        onLaunchRequestConsumed = { consumedId ->
                            if (pendingLaunchRequest.value?.requestId == consumedId) {
                                pendingLaunchRequest.value = null
                            }
                        },
                        modifier = Modifier.fillMaxSize(),
                        navigationMutex = app.navigation,
                        keepAlive = app.keepAlive,
                        onActiveReaderChange = { state ->
                            activeReaderState.value = state
                            activeReaderRoute.value = state.route
                            renderedTitle.value = state.title
                            renderedConversationText.value = state.conversationText
                            val currentRoute = state.route
                            if (currentRoute == null) {
                                lastSavedSession = null
                            } else if (lastSavedSession == null) {
                                lastSavedSession = ReaderSessionState.fromRoute(currentRoute)
                            }
                        }
                    )
                }
            }
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        if (activeReaderRoute.value != null) {
            lastSavedSession?.takeIf { it.hasTarget() }?.writeToBundle(outState)
        }
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        applyResponsiveOrientation(newConfig)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleLaunchIntent(intent)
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

    private fun handleLaunchIntent(intent: Intent?) {
        val request = parseMainLaunchIntent(intent, nextLaunchId.incrementAndGet()) ?: return

        setIntent(Intent(this, MainActivity::class.java).setAction(Intent.ACTION_MAIN))
        (application as ReaderApplication).windowCoordinator.closeActiveShareWindow()
        pendingLaunchRequest.value = request
    }
}
