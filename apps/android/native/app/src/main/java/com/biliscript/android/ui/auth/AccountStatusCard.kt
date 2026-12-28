package com.biliscript.android.ui.auth

import android.app.Activity
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.platform.LocalContext
import com.biliscript.android.auth.BiliAuthManager
import com.biliscript.android.clearAuthWebDataIntent
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.home.rememberBiliCoverBitmap
import com.biliscript.mobile.me.AccountLogoutRequest
import com.biliscript.mobile.me.AuthAccountState
import com.biliscript.mobile.me.rememberAccountLogout

@Composable
internal fun AccountStatusCard(
    store: ReaderStore,
    onOpenAuthLogin: () -> Unit,
    compact: Boolean = false,
    authManager: BiliAuthManager = store.authManager
) {
    val accountState by store.accountState.collectAsState()
    val logout = rememberAccountLogout(accountState)

    LaunchedEffect(authManager) {
        authManager.initialize()
    }

    AccountStatusCardContent(
        accountState = accountState,
        compact = compact,
        onOpenAuthLogin = onOpenAuthLogin,
        onRequestLogout = logout::request
    )

    LogoutConfirmation(authManager, logout)
}

@Composable
internal fun LogoutConfirmation(authManager: BiliAuthManager, logout: AccountLogoutRequest) {
    val context = LocalContext.current
    fun reportIncompleteCleanup() {
        Toast.makeText(context, "已退出账号，网页数据未确认清除。请在官方网页登录页选择“退出并清除”。", Toast.LENGTH_LONG).show()
    }
    val clearWebLauncher = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        if (it.resultCode != Activity.RESULT_OK) reportIncompleteCleanup()
    }
    logout.Dialog(current = { authManager.accountState.value }) { mid ->
        authManager.logout(expectedMid = mid) { clearWebLauncher.launch(clearAuthWebDataIntent(context)) }
            .onFailure { reportIncompleteCleanup() }
    }
}

@Composable
internal fun AccountStatusCardContent(
    accountState: AuthAccountState,
    compact: Boolean,
    onOpenAuthLogin: () -> Unit,
    onRequestLogout: () -> Unit
) {
    com.biliscript.mobile.me.AccountStatusCardContent(
        accountState = accountState,
        compact = compact,
        onOpenAuthLogin = onOpenAuthLogin,
        onRequestLogout = onRequestLogout,
        avatar = (accountState as? AuthAccountState.Authenticated)?.let { rememberBiliCoverBitmap(it.faceUrl.orEmpty()) }
    )
}
