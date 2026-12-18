package com.biliscript.android.ui.navigation

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalView
import androidx.core.view.WindowCompat
import androidx.navigation.NavDestination.Companion.hasRoute
import androidx.navigation.NavHostController
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.toRoute
import com.biliscript.android.AndroidKeepAlive
import com.biliscript.android.model.GENERAL_CHAT_CONTEXT_KEY
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.auth.BiliAuthLoginScreen
import com.biliscript.android.ui.chat.UnifiedChatController
import com.biliscript.android.ui.me.FavoritesScreen
import com.biliscript.android.ui.me.WatchHistoryScreen
import com.biliscript.android.ui.me.WatchLaterScreen
import com.biliscript.android.ui.onboarding.OnboardingScreen
import com.biliscript.android.ui.reader.READER_TAB_CHAT
import com.biliscript.android.ui.settings.PRESET_ROUTE_PREFIX
import com.biliscript.android.ui.settings.ProviderEditorScreen
import com.biliscript.android.ui.settings.SettingsScreen
import kotlinx.coroutines.sync.Mutex

internal val LocalRequestNotificationPermission = staticCompositionLocalOf<() -> Unit> { {} }

internal tailrec fun Context.findActivity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.findActivity()
    else -> null
}

@Composable
internal fun SyncSystemBars(isDark: Boolean) {
    val view = LocalView.current
    if (!view.isInEditMode) {
        SideEffect {
            val window = view.context.findActivity()?.window ?: return@SideEffect
            val controller = WindowCompat.getInsetsController(window, view)
            controller.isAppearanceLightStatusBars = !isDark
            controller.isAppearanceLightNavigationBars = !isDark
        }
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
    val unifiedChatController = remember(store) {
        UnifiedChatController(
            store = store,
            parentScope = scope,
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
        initialTab: String = READER_TAB_CHAT
    ) {
        unifiedChatController.openVideoForChat(
            ReaderRoute(input, clipKey, initialTab, conversationId, isNewConversation)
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
        when (request.target) {
            MainLaunchTarget.READER -> navigateBackToHomeAndChat(
                input = request.input,
                clipKey = request.clipKey,
                conversationId = if (request.isNewConversation) "" else request.conversationId,
                isNewConversation = request.isNewConversation,
                initialTab = request.initialTab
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

    NavHost(
        navController = navController,
        startDestination = startDestination,
        modifier = modifier,
        enterTransition = { enterTransition },
        exitTransition = { exitTransition },
        popEnterTransition = { popEnterTransition },
        popExitTransition = { popExitTransition }
    ) {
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
                onOpenVideoInChat = { input, clipKey ->
                    navigateBackToHomeAndChat(input = input, clipKey = clipKey)
                },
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
                onOpenVideo = { input ->
                    navigateBackToHomeAndChat(input = input)
                },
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
                onOpenVideo = { input ->
                    navController.popBackStack<FavoritesRoute>(inclusive = true, saveState = true)
                    navigateBackToHomeAndChat(input = input)
                },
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
                onOpenVideo = { input ->
                    navigateBackToHomeAndChat(input = input)
                },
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
}
