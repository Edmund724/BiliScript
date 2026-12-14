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
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalView
import androidx.core.view.WindowCompat
import androidx.navigation.NavDestination.Companion.hasRoute
import androidx.navigation.NavHostController
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import androidx.navigation.toRoute
import com.biliscript.android.AndroidKeepAlive
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.auth.BiliAuthLoginScreen
import com.biliscript.android.ui.home.HomeScreen
import com.biliscript.android.ui.onboarding.OnboardingScreen
import com.biliscript.android.ui.reader.LocalReaderConversationTextObserver
import com.biliscript.android.ui.reader.LocalReaderNavigationMutex
import com.biliscript.android.ui.reader.ReaderWorkspaceScreen
import com.biliscript.android.ui.reader.snapshotMatchesTarget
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
    onActiveReaderChange: (ActiveReaderObserverState) -> Unit = {}
) {
    val settings by store.settings.collectAsState()
    val settingsLoaded by store.settingsLoaded.collectAsState()

    // Upgrade path: if persisted settings indicate onboarding was already completed before UiBootstrapPrefs existed.
    LaunchedEffect(settingsLoaded, settings.onboarded) {
        if (settingsLoaded && settings.onboarded &&
            navController.currentBackStackEntry?.destination?.hasRoute<OnboardingRoute>() == true
        ) {
            navController.navigate(HomeRoute) {
                popUpTo<OnboardingRoute> { inclusive = true }
                launchSingleTop = true
            }
        }
    }

    LaunchedEffect(launchRequest) {
        val request = launchRequest ?: return@LaunchedEffect
        when (request.target) {
            MainLaunchTarget.READER -> {
                val target = ReaderRoute(
                    input = request.input,
                    clipKey = request.clipKey,
                    initialTab = request.initialTab,
                    conversationId = if (request.isNewConversation) "" else request.conversationId,
                    isNewConversation = request.isNewConversation
                )
                val currentIsReader = navController.currentBackStackEntry?.destination?.hasRoute<ReaderRoute>() == true
                navController.navigate(target) {
                    if (currentIsReader) {
                        popUpTo<ReaderRoute> { inclusive = true }
                    }
                    launchSingleTop = true
                }
            }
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
                    navController.navigate(HomeRoute) {
                        popUpTo<OnboardingRoute> { inclusive = true }
                        launchSingleTop = true
                    }
                },
                onOpenSettings = { group ->
                    navController.navigate(SettingsRoute(initialGroup = group)) {
                        launchSingleTop = true
                    }
                },
                onOpenAuthLogin = {
                    navController.navigate(BiliAuthLoginRoute) {
                        launchSingleTop = true
                    }
                }
            )
        }

        composable<HomeRoute> {
            HomeScreen(
                store = store,
                onOpenReader = { input, clipKey ->
                    navController.navigate(
                        ReaderRoute(input = input, clipKey = clipKey)
                    ) {
                        launchSingleTop = true
                    }
                },
                onOpenSettings = { group ->
                    navController.navigate(SettingsRoute(initialGroup = group)) {
                        launchSingleTop = true
                    }
                },
                onOpenAuthLogin = {
                    navController.navigate(BiliAuthLoginRoute) {
                        launchSingleTop = true
                    }
                }
            )
        }

        composable<ReaderRoute> { backStackEntry ->
            val route = backStackEntry.toRoute<ReaderRoute>()
            val snapshot by store.snapshot.collectAsState()
            val watchOwner = remember { Any() }
            var observedConversationText by remember(route.input, route.clipKey, route.conversationId) {
                mutableStateOf("")
            }
            var hasMatchedRouteTarget by remember(route.input, route.clipKey) {
                mutableStateOf(false)
            }

            // ReaderWorkspaceScreen owns openVideo & loadConversation; AppNavHost observes live snapshot
            // once the route target matches, and keeps tracking across in-place multi-P clip switches.
            LaunchedEffect(snapshot?.clipKey, snapshot?.clip?.title, observedConversationText) {
                val current = snapshot ?: return@LaunchedEffect
                if (!hasMatchedRouteTarget) {
                    if (!snapshotMatchesTarget(current, route.input, route.clipKey)) return@LaunchedEffect
                    hasMatchedRouteTarget = true
                }
                keepAlive?.watch(watchOwner, current.clipKey)
                onActiveReaderChange(
                    ActiveReaderObserverState(
                        route = route.copy(
                            input = current.clip.url.ifBlank { route.input },
                            clipKey = current.clipKey
                        ),
                        title = current.clip.title,
                        conversationText = observedConversationText
                    )
                )
            }

            DisposableEffect(watchOwner) {
                onDispose {
                    keepAlive?.watch(watchOwner, null)
                    onActiveReaderChange(ActiveReaderObserverState())
                }
            }

            CompositionLocalProvider(
                LocalReaderNavigationMutex provides navigationMutex,
                LocalReaderConversationTextObserver provides { text -> observedConversationText = text }
            ) {
                ReaderWorkspaceScreen(
                    route = route,
                    store = store,
                    onBack = {
                        if (!navController.popBackStack()) {
                            navController.navigate(HomeRoute) {
                                popUpTo(navController.graph.id) { inclusive = true }
                                launchSingleTop = true
                            }
                        }
                    },
                    onOpenSettings = { group ->
                        navController.navigate(SettingsRoute(initialGroup = group)) {
                            launchSingleTop = true
                        }
                    },
                    onOpenAuthLogin = {
                        navController.navigate(BiliAuthLoginRoute) {
                            launchSingleTop = true
                        }
                    }
                )
            }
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
