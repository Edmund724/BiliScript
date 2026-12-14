package com.biliscript.android

import android.Manifest
import android.app.Application
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import com.biliscript.android.auth.BiliAuthManager
import com.biliscript.android.auth.BiliCredentialStore
import com.biliscript.android.auth.registerAuthCommands
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.store.WindowCoordinator
import com.biliscript.android.ui.auth.registerAuthFeature
import com.biliscript.android.ui.navigation.ActiveReaderObserverState
import com.biliscript.android.ui.navigation.AppNavHost
import com.biliscript.android.ui.navigation.LocalRequestNotificationPermission
import com.biliscript.android.ui.navigation.MainLaunchRequest
import com.biliscript.android.ui.navigation.OPEN_MAIN_READER
import com.biliscript.android.ui.navigation.ReaderRoute
import com.biliscript.android.ui.navigation.SyncSystemBars
import com.biliscript.android.ui.navigation.taskKindToInitialTab
import com.biliscript.android.ui.reader.LocalReaderSessionObserver
import com.biliscript.android.ui.reader.ReaderSessionState
import com.biliscript.android.ui.reader.applyResponsiveOrientation
import com.biliscript.android.ui.reader.registerReaderFeature
import com.biliscript.android.ui.settings.registerSettingsFeature
import com.biliscript.android.ui.theme.BiliScriptTheme
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import java.util.concurrent.atomic.AtomicLong

class ReaderApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        ensureFeaturesRegistered()
    }

    internal fun isMainProcess(): Boolean = Application.getProcessName() == packageName

    internal fun ensureFeaturesRegistered() {
        if (!isMainProcess()) return
        registerReaderFeature()
        registerSettingsFeature()
        registerAuthFeature(authManager)
    }

    internal val keepAlive by lazy { AndroidKeepAlive(this) }
    internal val storage by lazy { NativeStorage(this) }
    internal val authManager by lazy {
        BiliAuthManager(
            context = this,
            credentialStore = BiliCredentialStore(storage),
            onAccountStateChanged = { state ->
                synchronized(storeLock) {
                    cachedStore?.updateAccountState(state)
                }
            }
        )
    }
    internal val reader by lazy { ReaderHost(this, storage = storage, keepAlive = keepAlive) }
    internal val bootstrapPrefs by lazy { UiBootstrapPrefs(this) }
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
                if (isMainProcess()) {
                    currentHost.registerAuthCommands()
                }
                ReaderStore(this, currentHost, bootstrapPrefs).also {
                    if (isMainProcess()) {
                        authManager.syncCachedStateToStore(it)
                    }
                    cachedStoreHost = currentHost
                    cachedStore = it
                }
            }
        }
    internal val windowCoordinator by lazy { WindowCoordinator() }
    internal val navigation = Mutex()
}

open class MainActivity : ComponentActivity() {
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
        val app = application as ReaderApplication
        app.ensureFeaturesRegistered()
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
                    conversationId = resolved.conversationId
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
                    app.authManager.initialize(store)
                    if (app.authManager.hasStoredSession()) {
                        runCatching { app.authManager.ensureSessionFresh(store = store) }
                    }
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
        if (intent == null) return
        if (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return

        val request = when {
            intent.action == OPEN_READER_TASK &&
                intent.component?.className == READER_TASK_ACTIVITY -> {
                val input = intent.getStringExtra("input")?.takeIf { it.isNotBlank() } ?: return
                MainLaunchRequest(
                    requestId = nextLaunchId.incrementAndGet(),
                    input = input,
                    clipKey = intent.getStringExtra("clipKey").orEmpty(),
                    initialTab = taskKindToInitialTab(intent.getStringExtra("kind")),
                    conversationId = intent.getStringExtra("conversationId").orEmpty()
                )
            }
            intent.action == OPEN_MAIN_READER -> {
                val input = intent.getStringExtra("input").orEmpty().trim()
                val clipKey = intent.getStringExtra("clipKey").orEmpty().trim()
                if (input.isEmpty() && clipKey.isEmpty()) return
                val explicitTab = intent.getStringExtra("initialTab")?.takeIf { it.isNotBlank() }
                MainLaunchRequest(
                    requestId = nextLaunchId.incrementAndGet(),
                    input = input,
                    clipKey = clipKey,
                    initialTab = explicitTab ?: taskKindToInitialTab(intent.getStringExtra("kind")),
                    conversationId = intent.getStringExtra("conversationId").orEmpty()
                )
            }
            else -> return
        }

        setIntent(Intent(this, MainActivity::class.java).setAction(Intent.ACTION_MAIN))
        (application as ReaderApplication).windowCoordinator.closeActiveShareWindow()
        pendingLaunchRequest.value = request
    }
}
