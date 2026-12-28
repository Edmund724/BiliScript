package com.biliscript.android.ui.me

import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import com.biliscript.android.auth.BiliAuthManager
import com.biliscript.android.store.ReaderStore
import com.biliscript.mobile.me.WatchHistoryList

@Composable
internal fun WatchHistoryScreen(
    store: ReaderStore,
    onBack: () -> Unit,
    onOpenVideo: (input: String) -> Unit,
    onOpenAuthLogin: () -> Unit,
    modifier: Modifier = Modifier,
    authManager: BiliAuthManager = store.authManager
) {
    AndroidLibrary(store, authManager, "history", onOpenVideo) { accountState, officialError, openOfficial ->
        WatchHistoryList(
            accountState = accountState,
            loadPage = { cursor, size -> store.queryWatchHistoryPage(cursor = cursor, pageSize = size) },
            officialError = officialError,
            onBack = onBack,
            onOpenVideo = onOpenVideo,
            onOpenAuthLogin = onOpenAuthLogin,
            onOpenOfficialWeb = openOfficial,
            modifier = modifier
        )
    }
}
