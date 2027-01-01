package com.biliscript.android.ui.navigation

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import androidx.activity.ComponentActivity
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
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
import androidx.core.view.WindowCompat
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation3.ui.NavDisplay
import com.biliscript.android.AndroidKeepAlive
import com.biliscript.android.VideoOpenMode
import com.biliscript.android.model.GENERAL_CHAT_CONTEXT_KEY
import com.biliscript.android.model.ProviderFamily
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.auth.BiliAuthLoginScreen
import com.biliscript.android.ui.chat.ChatDrafts
import com.biliscript.android.ui.chat.UnifiedChatController
import com.biliscript.android.ui.home.LibraryScreen
import com.biliscript.android.ui.home.TasksScreen
import com.biliscript.android.ui.me.FavoritesScreen
import com.biliscript.android.ui.me.WatchHistoryScreen
import com.biliscript.android.ui.me.WatchLaterScreen
import com.biliscript.android.ui.onboarding.OnboardingScreen
import com.biliscript.mobile.reader.READER_TAB_CHAT
import com.biliscript.mobile.reader.READER_TAB_SUBTITLES
import com.biliscript.android.ui.share.VideoHandoff
import com.biliscript.android.ui.theme.avoidWindowFold
import kotlinx.coroutines.launch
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
internal fun ComponentActivity.SyncSystemBars(isDark: Boolean) {
    LaunchedEffect(isDark) {
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        controller.isAppearanceLightStatusBars = !isDark
        controller.isAppearanceLightNavigationBars = !isDark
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
    navigationMutex: Mutex = remember { Mutex() },
    keepAlive: AndroidKeepAlive? = null,
    onActiveReaderChange: (ActiveReaderObserverState) -> Unit = {},
    imeVisibleOverride: Boolean? = null
) {
    val scope = rememberCoroutineScope()
    val requestNotificationPermission by rememberUpdatedState(LocalRequestNotificationPermission.current)
    val settings by store.settings.collectAsState()
    val settingsLoaded by store.settingsLoaded.collectAsState()

    val navigator = rememberMainNavigator(initialOnboarded)
    var selectedTab by rememberSaveable { mutableStateOf(MainTab.CHAT) }

    // 子页遮住首页时仍需保留对话草稿并接收流式回答。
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
    val chatVisible = navigator.current == HomeRoute && selectedTab == MainTab.CHAT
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

    fun navigateBackToHomeAndChat(route: ReaderRoute, saveFavorites: Boolean) {
        unifiedChatController.openVideoForChat(route)
        selectedTab = MainTab.CHAT
        navigator.returnToHome(saveFavorites)
    }

    var pendingInput by remember { mutableStateOf<String?>(null) }
    val opening by store.videoOpening.collectAsState()
    fun openInReader(input: String, clipKey: String = "", fallback: Boolean = false) {
        navigateBackToHomeAndChat(
            ReaderRoute(
                input = input,
                clipKey = clipKey,
                initialTab = if (fallback) READER_TAB_SUBTITLES else READER_TAB_CHAT,
                skipAutoOverview = fallback
            ),
            saveFavorites = true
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
                    onRead = { video, pending ->
                        drafts.reader.pendingTranscription = pending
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

    // 已完成引导的旧配置可能还没有写入 UiBootstrapPrefs。
    LaunchedEffect(settingsLoaded, settings.onboarded, navigator.current) {
        if (navigator.current == OnboardingRoute && settingsLoaded && settings.onboarded) {
            selectedTab = MainTab.CHAT
            navigator.completeOnboarding()
        }
    }

    LaunchedEffect(launchRequest) {
        val request = launchRequest ?: return@LaunchedEffect
        pendingInput = null
        when (request.target) {
            MainLaunchTarget.READER -> navigateBackToHomeAndChat(
                ReaderRoute(
                    input = request.input,
                    clipKey = request.clipKey,
                    conversationId = if (request.isNewConversation) "" else request.conversationId,
                    isNewConversation = request.isNewConversation,
                    initialTab = request.initialTab,
                    skipAutoOverview = request.skipAutoOverview
                ),
                saveFavorites = false
            )
            MainLaunchTarget.SETTINGS -> navigator.navigateSingleTop(SettingsRoute(request.settingsGroup))
            MainLaunchTarget.AUTH_LOGIN -> navigator.navigateSingleTop(BiliAuthLoginRoute)
        }
        onLaunchRequestConsumed(request.requestId)
    }

    val enterTransition: EnterTransition = fadeIn(tween(180)) + slideInHorizontally(tween(220)) { it / 12 }
    val exitTransition: ExitTransition = fadeOut(tween(150))
    val popEnterTransition: EnterTransition = fadeIn(tween(180))
    val popExitTransition: ExitTransition = fadeOut(tween(150)) + slideOutHorizontally(tween(200)) { it / 12 }

    val entries = navigator.entries { route ->
        when (route) {
            OnboardingRoute -> OnboardingScreen(
                store = store,
                onOpenAiProvider = { id ->
                    navigator.navigateSingleTop(ProviderEditorRoute(ProviderFamily.AI.wireValue, id))
                },
                onOpenAuthLogin = { navigator.navigateSingleTop(BiliAuthLoginRoute) }
            )
            HomeRoute -> MainTabShell(
                selectedTab = selectedTab,
                onSelectTab = { nextTab -> selectedTab = nextTab },
                store = store,
                chatController = unifiedChatController,
                onOpenVideoInChat = ::openVideo,
                onOpenLibrary = { navigator.navigateSingleTop(LibraryRoute) },
                onOpenTasks = { navigator.navigateSingleTop(TasksRoute) },
                onOpenAuthLogin = { navigator.navigateSingleTop(BiliAuthLoginRoute) },
                onOpenWatchHistory = { navigator.navigateSingleTop(WatchHistoryRoute) },
                onOpenFavorites = navigator::openFavorites,
                onOpenWatchLater = { navigator.navigateSingleTop(WatchLaterRoute) },
                onOpenSettings = { group -> navigator.navigateSingleTop(SettingsRoute(group)) },
                imeVisibleOverride = imeVisibleOverride
            )
            LibraryRoute -> LibraryScreen(
                store = store,
                onBack = navigator::back,
                onOpenVideo = { item ->
                    navigateBackToHomeAndChat(
                        ReaderRoute(input = item.input, clipKey = item.clipKey, skipAutoOverview = true),
                        saveFavorites = true
                    )
                },
                onQuote = { text, count ->
                    unifiedChatController.attachSources(text, count)
                    selectedTab = MainTab.CHAT
                    navigator.returnToHome(saveFavorites = false)
                }
            )
            TasksRoute -> TasksScreen(store, navigator::back) { item ->
                if (item.clipKey == GENERAL_CHAT_CONTEXT_KEY) {
                    item.segmentId?.let(unifiedChatController::selectGeneralSegment)
                        ?: unifiedChatController.returnToGeneralChat()
                    selectedTab = MainTab.CHAT
                    navigator.returnToHome(saveFavorites = false)
                } else {
                    navigateBackToHomeAndChat(
                        ReaderRoute(
                            input = item.input,
                            clipKey = item.clipKey,
                            initialTab = taskKindToInitialTab(item.kind),
                            conversationId = item.conversationId.orEmpty(),
                            skipAutoOverview = true
                        ),
                        saveFavorites = false
                    )
                }
            }
            WatchHistoryRoute -> WatchHistoryScreen(
                store = store,
                onBack = navigator::back,
                onOpenVideo = { openVideo(it) },
                onOpenAuthLogin = { navigator.navigateSingleTop(BiliAuthLoginRoute) }
            )
            FavoritesRoute -> FavoritesScreen(
                store = store,
                onBack = navigator::back,
                onOpenVideo = { openVideo(it) },
                onOpenAuthLogin = { navigator.navigateSingleTop(BiliAuthLoginRoute) }
            )
            WatchLaterRoute -> WatchLaterScreen(
                store = store,
                onBack = navigator::back,
                onOpenVideo = { openVideo(it) },
                onOpenAuthLogin = { navigator.navigateSingleTop(BiliAuthLoginRoute) }
            )
            is SettingsRoute -> SettingsScreen(
                route = route,
                store = store,
                onBack = navigator::back,
                onOpenProviderEditor = { family, providerId ->
                    navigator.navigate(ProviderEditorRoute(family = family, providerId = providerId))
                },
                onOpenAuthLogin = { navigator.navigateSingleTop(BiliAuthLoginRoute) }
            )
            is ProviderEditorRoute -> ProviderEditorScreen(
                route = route,
                store = store,
                onBack = navigator::back
            )
            BiliAuthLoginRoute -> BiliAuthLoginScreen(
                store = store,
                onBack = navigator::back
            )
        }
    }
    val openInReaderAction: ((String) -> Unit)? = if (opening?.mode == VideoOpenMode.READER) null
        else { input -> openInReader(input) }
    CompositionLocalProvider(LocalOpenInReader provides openInReaderAction) {
        EdgeToEdgeContent(modifier) {
            NavDisplay(
                entries = entries,
                onBack = navigator::back,
                modifier = Modifier.handleKeyboardShortcuts().avoidWindowFold(spanVertical = chatVisible && workspace != null),
                transitionSpec = { enterTransition togetherWith exitTransition },
                popTransitionSpec = { popEnterTransition togetherWith popExitTransition },
                predictivePopTransitionSpec = { popEnterTransition togetherWith popExitTransition }
            )
        }
    }
}
