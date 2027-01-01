package com.biliscript.android.ui.navigation

import com.biliscript.mobile.navigation.MobileTabShell
import com.biliscript.mobile.navigation.MainDestination
import com.biliscript.mobile.theme.ReaderIcons
import android.os.Build
import androidx.activity.compose.BackHandler
import android.view.KeyEvent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.exclude
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsBottomHeight
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.chat.UnifiedChatController
import com.biliscript.android.ui.chat.UnifiedChatTab
import com.biliscript.android.ui.home.CompanionTabScreen
import com.biliscript.android.ui.me.MeTabScreen
import com.biliscript.android.ui.theme.BiliScriptTheme

internal val LocalBottomOverlayPadding = com.biliscript.mobile.navigation.LocalBottomOverlayPadding

private val destinations = listOf(
    MainDestination(MainTab.CHAT),
    MainDestination(MainTab.COMPANION, "我的资料", ReaderIcons.bookmark),
    MainDestination(MainTab.ME)
)

@Composable
internal fun EdgeToEdgeContent(modifier: Modifier, content: @Composable BoxScope.() -> Unit) {
    val canvas = BiliScriptTheme.colors.canvas
    val safeDrawing = WindowInsets.safeDrawing
    val bottom = safeDrawing.exclude(WindowInsets.ime).asPaddingValues().calculateBottomPadding()
    Box(
        modifier.fillMaxSize()
            .background(canvas)
            .windowInsetsPadding(safeDrawing.only(WindowInsetsSides.Horizontal))
    ) {
        CompositionLocalProvider(LocalBottomOverlayPadding provides bottom) {
            content()
        }
        Spacer(
            Modifier.align(Alignment.BottomCenter)
                .fillMaxWidth()
                .windowInsetsBottomHeight(WindowInsets.navigationBars)
                .background(canvas.copy(alpha = 0.88f))
        )
    }
}

@Composable
internal fun MainTabShell(
    selectedTab: MainTab,
    onSelectTab: (MainTab) -> Unit,
    store: ReaderStore,
    chatController: UnifiedChatController,
    onOpenVideoInChat: (input: String, clipKey: String) -> Unit,
    onOpenLibrary: () -> Unit,
    onOpenTasks: () -> Unit,
    onOpenAuthLogin: () -> Unit,
    onOpenWatchHistory: () -> Unit,
    onOpenFavorites: () -> Unit,
    onOpenWatchLater: () -> Unit,
    onOpenSettings: (String) -> Unit,
    modifier: Modifier = Modifier,
    imeVisibleOverride: Boolean? = null
) {
    destinations.forEachIndexed { index, item ->
        CtrlShortcut(KeyEvent.KEYCODE_1 + index, item.label) { onSelectTab(item.tab) }
    }

    BackHandler(enabled = selectedTab != MainTab.CHAT) {
        onSelectTab(MainTab.CHAT)
    }

    MobileTabShell(
        destinations = destinations,
        selectedTab = selectedTab,
        onSelectTab = onSelectTab,
        modifier = modifier,
        imeVisibleOverride = imeVisibleOverride,
        liveBackdropSupported = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
    ) { tab ->
        when (tab) {
            MainTab.COMPANION -> CompanionTabScreen(
                store = store,
                onOpenLibrary = onOpenLibrary,
                onOpenTasks = onOpenTasks,
                onOpenVideo = onOpenVideoInChat,
                onOpenSettings = onOpenSettings,
                modifier = Modifier.fillMaxSize()
            )
            MainTab.CHAT -> UnifiedChatTab(
                controller = chatController,
                store = store,
                onOpenSettings = onOpenSettings,
                onOpenAuthLogin = onOpenAuthLogin,
                modifier = Modifier.fillMaxSize(),
                imeVisibleOverride = imeVisibleOverride
            )
            MainTab.ME -> MeTabScreen(
                store = store,
                onOpenAuthLogin = onOpenAuthLogin,
                onOpenWatchHistory = onOpenWatchHistory,
                onOpenFavorites = onOpenFavorites,
                onOpenWatchLater = onOpenWatchLater,
                onOpenSettings = { onOpenSettings("") },
                modifier = Modifier.fillMaxSize()
            )
        }
    }
}
