package com.biliscript.android.ui.me

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import com.biliscript.android.auth.BiliAuthManager
import com.biliscript.mobile.me.AuthAccountState
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.auth.LogoutConfirmation
import com.biliscript.android.ui.home.rememberBiliCoverBitmap
import com.biliscript.mobile.me.MeTabContent
import kotlinx.coroutines.launch

@Composable
internal fun MeTabScreen(
    store: ReaderStore,
    onOpenAuthLogin: () -> Unit,
    onOpenWatchHistory: () -> Unit,
    onOpenFavorites: () -> Unit,
    onOpenWatchLater: () -> Unit,
    onOpenSettings: () -> Unit,
    modifier: Modifier = Modifier,
    authManager: BiliAuthManager = store.authManager
) {
    val scope = rememberCoroutineScope()
    val accountState by store.accountState.collectAsState()
    var showLogoutConfirm by remember { mutableStateOf(false) }
    var refreshingAccount by remember { mutableStateOf(false) }

    LaunchedEffect(authManager) {
        authManager.initialize()
    }

    MeTabContent(
        accountState = accountState,
        avatar = (accountState as? AuthAccountState.Authenticated)?.let { rememberBiliCoverBitmap(it.faceUrl.orEmpty()) },
        onRefreshAccount = {
            if (!refreshingAccount) {
                refreshingAccount = true
                scope.launch {
                    try {
                        authManager.probeLiveAccount()
                    } finally {
                        refreshingAccount = false
                    }
                }
            }
        },
        onOpenAuthLogin = onOpenAuthLogin,
        onOpenWatchHistory = onOpenWatchHistory,
        onOpenFavorites = onOpenFavorites,
        onOpenWatchLater = onOpenWatchLater,
        onOpenSettings = onOpenSettings,
        onRequestLogout = { showLogoutConfirm = true },
        modifier = modifier
    )

    LogoutConfirmation(authManager, showLogoutConfirm) { showLogoutConfirm = false }
}
