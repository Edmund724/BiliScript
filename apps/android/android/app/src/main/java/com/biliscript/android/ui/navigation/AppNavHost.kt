package com.biliscript.android.ui.navigation

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.graphics.Color
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavDestination.Companion.hasRoute
import androidx.navigation.NavHostController
import androidx.navigation.NavGraphBuilder
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.toRoute
import com.biliscript.android.AndroidKeepAlive
import com.biliscript.android.VideoOpenMode
import com.biliscript.android.model.GENERAL_CHAT_CONTEXT_KEY
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.auth.BiliAuthLoginScreen
import com.biliscript.android.ui.chat.ChatDrafts
import com.biliscript.android.ui.chat.UnifiedChatController
import com.biliscript.android.ui.me.FavoritesScreen
import com.biliscript.android.ui.me.WatchHistoryScreen
import com.biliscript.android.ui.me.WatchLaterScreen
import com.biliscript.android.ui.onboarding.OnboardingScreen
import com.biliscript.android.ui.reader.READER_TAB_CHAT
import com.biliscript.android.ui.reader.READER_TAB_SUBTITLES
import com.biliscript.android.ui.share.VideoHandoff
import com.biliscript.android.ui.theme.avoidWindowFold
import kotlinx.coroutines.launch
import com.biliscript.android.ui.settings.PRESET_ROUTE_PREFIX
import com.biliscript.android.ui.settings.ProviderEditorScreen
import com.biliscript.android.ui.settings.SettingsScreen
import kotlinx.coroutines.sync.Mutex

internal val LocalRequestNotificationPermission = staticCompositionLocalOf<() -> Unit> { {} }
internal val LocalOpenInReader = staticCompositionLocalOf<((String) -> Unit)?> { null }

internal tailrec fun Context.findActivity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.findActivity()
    else -> null
}

@Composable
internal fun ComponentActivity.SyncSystemBars(isDark: Boolean, protectsNavigationBar: Boolean = false) {
    LaunchedEffect(isDark, protectsNavigationBar) {
        val style = SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT) { isDark }
        enableEdgeToEdge(statusBarStyle = style, navigationBarStyle = style)
        if (protectsNavigationBar) window.isNavigationBarContrastEnforced = false
    }
}

internal data class ActiveReaderObserverState(
    val route: ReaderRoute? = null,
    val title: String = "",
    val conversationText: String = ""
)

@Composable
internal fun AppNavHost(
    store: ReaderStore,
    initialOnboarded: Boolean,
    launchRequest: MainLaunchRequest?,
    onLaunchRequestConsumed: (Long) -> Unit,
    modifier: Modifier = Modifier,
    navController: NavHostController = rememberNavController(),
    navigationMutex: Mutex = remember { Mutex() },
    keepAlive: AndroidKeepAlive? = null,
    onActiveReaderChange: (ActiveReaderObserverState) -> Unit = {},
    imeVisibleOverride: Boolean? = null
) {
    val scope = rememberCoroutineScope()
    val requestNotificationPermission by rememberUpdatedState(LocalRequestNotificationPermission.current)
    val settings by store.settings.collectAsState()
    val settingsLoaded by store.settingsLoaded.collectAsState()

    var selectedTab by rememberSaveable { mutableStateOf(MainTab.COMPANION) }

    // Hoisted across NavHost destinations so switching to subpages (video details, Me lists, Settings)
    // preserves active chat drafts, streaming responses, and conversation history state.
    val drafts = viewModel<ChatDrafts>()
    val unifiedChatController = remember(store, drafts) {
        UnifiedChatController(
            store = store,
            parentScope = scope,
            drafts = drafts,
            navigationMutex = navigationMutex,
            onRequestNotificationPermission = { requestNotificationPermission() }
        )
    }
    DisposableEffect(unifiedChatController) {
        onDispose { unifiedChatController.close() }
    }

    val workspace by unifiedChatController.videoWorkspace.collectAsState()
    val video = workspace?.state?.collectAsState()?.value
    val currentBackStackEntry by navController.currentBackStackEntryAsState()
    val chatVisible = currentBackStackEntry?.destination?.hasRoute<HomeRoute>() == true && selectedTab == MainTab.CHAT
    LaunchedEffect(chatVisible, launchRequest) {
        if (chatVisible && launchRequest == null && workspace == null) {
            drafts.reader.session?.let { unifiedChatController.openVideoForChat(it.toRoute()) }
        }
    }
    val chatWatchOwner = remember { Any() }
    val snapshot = video?.matchedSnapshot
    LaunchedEffect(chatVisible, video?.session, snapshot?.clipKey, snapshot?.clip?.title, video?.activeConversationJson) {
        val key = if (workspace == null) GENERAL_CHAT_CONTEXT_KEY else snapshot?.clipKey
        keepAlive?.watch(chatWatchOwner, key.takeIf { chatVisible })
        onActiveReaderChange(
            if (chatVisible && video != null && snapshot != null) {
                ActiveReaderObserverState(
                    route = video.session.toRoute(),
                    title = snapshot.clip.title,
                    conversationText = video.activeConversationJson
                )
            } else ActiveReaderObserverState()
        )
    }

    DisposableEffect(chatWatchOwner) {
        onDispose { keepAlive?.watch(chatWatchOwner, null) }
    }

    fun navigateBackToHomeAndChat(
        input: String,
        clipKey: String = "",
        conversationId: String = "",
        isNewConversation: Boolean = false,
        initialTab: String = READER_TAB_CHAT,
        skipAutoOverview: Boolean = false
    ) {
        unifiedChatController.openVideoForChat(
            ReaderRoute(input, clipKey, initialTab, conversationId, isNewConversation, skipAutoOverview)
        )
        selectedTab = MainTab.CHAT
        if (navController.currentBackStackEntry?.destination?.hasRoute<HomeRoute>() != true) {
            if (!navController.popBackStack<HomeRoute>(inclusive = false)) {
                navController.navigate(HomeRoute) {
                    popUpTo(navController.graph.id) { inclusive = true }
                    launchSingleTop = true
                }
            }
        }
    }

    var pendingInput by remember { mutableStateOf<String?>(null) }
    val opening by store.videoOpening.collectAsState()
    fun openInReader(input: String, clipKey: String = "", fallback: Boolean = false) {
        if (navController.currentBackStackEntry?.destination?.hasRoute<FavoritesRoute>() == true) {
            navController.popBackStack<FavoritesRoute>(inclusive = true, saveState = true)
        }
        navigateBackToHomeAndChat(
            input, clipKey,
            initialTab = if (fallback) READER_TAB_SUBTITLES else READER_TAB_CHAT,
            skipAutoOverview = fallback
        )
    }

    fun openVideo(input: String, clipKey: String = "") {
        if (store.videoOpening.value?.mode == VideoOpenMode.READER) openInReader(input, clipKey)
        else pendingInput = input
    }

    pendingInput?.let { input ->
        val current = opening
        val preference = if (current != null) remember(input) { current } else null
        when {
            preference == null -> LaunchedEffect(input) {
                store.refreshSettings().onFailure {
                    pendingInput = null
                    openInReader(input, fallback = true)
                }
            }
            preference != current -> LaunchedEffect(input) { pendingInput = null }
            preference.mode == VideoOpenMode.READER -> LaunchedEffect(input) {
                pendingInput = null
                openInReader(input)
            }
            else -> key(input) {
                VideoHandoff(
                    store = store,
                    input = input,
                    opening = preference,
                    isCurrent = { pendingInput == input && store.videoOpening.value == preference },
                    onRead = { video ->
                        pendingInput = null
                        openInReader(video?.url ?: input, video?.clipKey.orEmpty(), fallback = true)
                    },
                    onCancel = { pendingInput = null },
                    onDelivered = {
                        pendingInput = null
                        scope.launch { store.refreshHistory() }
                    }
                )
            }
        }
    }

    // Upgrade path: if persisted settings indicate onboarding was already completed before UiBootstrapPrefs existed.
    LaunchedEffect(settingsLoaded, settings.onboarded) {
        if (settingsLoaded && settings.onboarded &&
            navController.currentBackStackEntry?.destination?.hasRoute<OnboardingRoute>() == true
        ) {
            selectedTab = MainTab.COMPANION
            navController.navigate(HomeRoute) {
                popUpTo<OnboardingRoute> { inclusive = true }
                launchSingleTop = true
            }
        }
    }

    LaunchedEffect(launchRequest) {
        val request = launchRequest ?: return@LaunchedEffect
        pendingInput = null
        when (request.target) {
            MainLaunchTarget.READER -> navigateBackToHomeAndChat(
                input = request.input,
                clipKey = request.clipKey,
                conversationId = if (request.isNewConversation) "" else request.conversationId,
                isNewConversation = request.isNewConversation,
                initialTab = request.initialTab,
                skipAutoOverview = request.skipAutoOverview
            )
            MainLaunchTarget.SETTINGS -> {
                navController.navigate(SettingsRoute(initialGroup = request.settingsGroup)) {
                    launchSingleTop = true
                }
            }
            MainLaunchTarget.AUTH_LOGIN -> {
                navController.navigate(BiliAuthLoginRoute) {
                    launchSingleTop = true
                }
            }
        }
        onLaunchRequestConsumed(request.requestId)
    }

    val startDestination: Any = remember(initialOnboarded) {
        if (initialOnboarded) HomeRoute else OnboardingRoute
    }

    val enterTransition: EnterTransition = fadeIn(tween(180)) + slideInHorizontally(tween(220)) { it / 12 }
    val exitTransition: ExitTransition = fadeOut(tween(150))
    val popEnterTransition: EnterTransition = fadeIn(tween(180))
    val popExitTransition: ExitTransition = fadeOut(tween(150)) + slideOutHorizontally(tween(200)) { it / 12 }

    val screens: NavGraphBuilder.() -> Unit = {
        composable<OnboardingRoute> {
            OnboardingScreen(
                store = store,
                onCompleted = {
                    selectedTab = MainTab.COMPANION
                    navController.navigate(HomeRoute) {
                        popUpTo<OnboardingRoute> { inclusive = true }
                        launchSingleTop = true
                    }
                },
                onOpenSettings = { group ->
                    if (group.startsWith(PRESET_ROUTE_PREFIX)) {
                        navController.navigate(ProviderEditorRoute(family = "ai", providerId = group))
                    } else {
                        navController.navigate(SettingsRoute(initialGroup = group, fromOnboarding = true)) {
                            launchSingleTop = true
                        }
                    }
                }
            )
        }

        composable<HomeRoute> {
            MainTabShell(
                selectedTab = selectedTab,
                onSelectTab = { nextTab -> selectedTab = nextTab },
                store = store,
                chatController = unifiedChatController,
                onOpenVideoInChat = ::openVideo,
                onOpenAuthLogin = {
                    navController.navigate(BiliAuthLoginRoute) {
                        launchSingleTop = true
                    }
                },
                onOpenWatchHistory = {
                    navController.navigate(WatchHistoryRoute) {
                        launchSingleTop = true
                    }
                },
                onOpenFavorites = {
                    navController.navigate(FavoritesRoute) {
                        launchSingleTop = true
                        restoreState = true
                    }
                },
                onOpenWatchLater = {
                    navController.navigate(WatchLaterRoute) {
                        launchSingleTop = true
                    }
                },
                onOpenSettings = { group ->
                    navController.navigate(SettingsRoute(initialGroup = group)) {
                        launchSingleTop = true
                    }
                },
                imeVisibleOverride = imeVisibleOverride
            )
        }

        composable<WatchHistoryRoute> {
            WatchHistoryScreen(
                store = store,
                onBack = { navController.popBackStack() },
                onOpenVideo = { openVideo(it) },
                onOpenAuthLogin = {
                    navController.navigate(BiliAuthLoginRoute) {
                        launchSingleTop = true
                    }
                }
            )
        }

        composable<FavoritesRoute> {
            FavoritesScreen(
                store = store,
                onBack = { navController.popBackStack() },
                onOpenVideo = { openVideo(it) },
                onOpenAuthLogin = {
                    navController.navigate(BiliAuthLoginRoute) {
                        launchSingleTop = true
                    }
                }
            )
        }

        composable<WatchLaterRoute> {
            WatchLaterScreen(
                store = store,
                onBack = { navController.popBackStack() },
                onOpenVideo = { openVideo(it) },
                onOpenAuthLogin = {
                    navController.navigate(BiliAuthLoginRoute) {
                        launchSingleTop = true
                    }
                }
            )
        }

        composable<SettingsRoute> { backStackEntry ->
            val route = backStackEntry.toRoute<SettingsRoute>()
            SettingsScreen(
                route = route,
                store = store,
                onBack = { navController.popBackStack() },
                onOpenProviderEditor = { family, providerId ->
                    navController.navigate(ProviderEditorRoute(family = family, providerId = providerId))
                },
                onOpenAuthLogin = {
                    navController.navigate(BiliAuthLoginRoute) {
                        launchSingleTop = true
                    }
                }
            )
        }

        composable<ProviderEditorRoute> { backStackEntry ->
            val route = backStackEntry.toRoute<ProviderEditorRoute>()
            ProviderEditorScreen(
                route = route,
                store = store,
                onBack = { navController.popBackStack() }
            )
        }

        composable<BiliAuthLoginRoute> {
            BiliAuthLoginScreen(
                store = store,
                onBack = { navController.popBackStack() }
            )
        }
    }
    val openInReaderAction: ((String) -> Unit)? = if (opening?.mode == VideoOpenMode.READER) null
        else { input -> openInReader(input) }
    CompositionLocalProvider(LocalOpenInReader provides openInReaderAction) {
        EdgeToEdgeContent(modifier) {
            NavHost(
                navController = navController,
                startDestination = startDestination,
                modifier = Modifier.handleKeyboardShortcuts().avoidWindowFold(spanVertical = chatVisible && workspace != null),
                enterTransition = { enterTransition },
                exitTransition = { exitTransition },
                popEnterTransition = { popEnterTransition },
                popExitTransition = { popExitTransition },
                builder = screens
            )
        }
    }
}
