package com.biliscript.android.ui.me

import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import com.biliscript.android.auth.BiliAuthManager
import com.biliscript.android.store.ReaderStore
import com.biliscript.mobile.me.WatchLaterList

@Composable
internal fun WatchLaterScreen(
    store: ReaderStore,
    onBack: () -> Unit,
    onOpenVideo: (input: String) -> Unit,
    onOpenAuthLogin: () -> Unit,
    modifier: Modifier = Modifier,
    authManager: BiliAuthManager = store.authManager
) {
    AndroidLibrary(store, authManager, "watchlater", onOpenVideo) { accountState, officialError, openOfficial ->
        WatchLaterList(
            accountState = accountState,
            loadPage = { page, size, keyword ->
                store.queryPersonalLibraryPage("watchlater", page = page, pageSize = size, keyword = keyword)
            },
            officialError = officialError,
            onBack = onBack,
            onOpenVideo = onOpenVideo,
            onOpenAuthLogin = onOpenAuthLogin,
            onOpenOfficialWeb = openOfficial,
            modifier = modifier
        )
    }
}
