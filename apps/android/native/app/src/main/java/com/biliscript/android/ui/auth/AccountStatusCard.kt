package com.biliscript.android.ui.auth

import android.app.Activity
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import com.biliscript.android.auth.BiliAuthManager
import com.biliscript.android.clearAuthWebDataIntent
import com.biliscript.mobile.me.AuthAccountState
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.home.rememberBiliCoverBitmap
import com.biliscript.mobile.me.AccountLogoutDialog

@Composable
internal fun AccountStatusCard(
    store: ReaderStore,
    onOpenAuthLogin: () -> Unit,
    compact: Boolean = false,
    authManager: BiliAuthManager = store.authManager
) {
    val accountState by store.accountState.collectAsState()
    var showLogoutConfirm by remember { mutableStateOf(false) }

    LaunchedEffect(authManager) {
        authManager.initialize()
    }

    AccountStatusCardContent(
        accountState = accountState,
        compact = compact,
        onOpenAuthLogin = onOpenAuthLogin,
        onRequestLogout = { showLogoutConfirm = true }
    )

    LogoutConfirmation(authManager, showLogoutConfirm) { showLogoutConfirm = false }
}

@Composable
internal fun LogoutConfirmation(authManager: BiliAuthManager, visible: Boolean, onDismiss: () -> Unit) {
    val context = LocalContext.current
    fun reportIncompleteCleanup() {
        Toast.makeText(context, "已退出账号，网页数据未确认清除。请在官方网页登录页选择“退出并清除”。", Toast.LENGTH_LONG).show()
    }
    val clearWebLauncher = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        if (it.resultCode != Activity.RESULT_OK) reportIncompleteCleanup()
    }
    if (visible) {
        AccountLogoutDialog(
            onConfirm = {
                onDismiss()
                authManager.logout { clearWebLauncher.launch(clearAuthWebDataIntent(context)) }
                    .onFailure { reportIncompleteCleanup() }
            },
            onDismiss = onDismiss
        )
    }
}

@Composable
internal fun AccountIdentity(account: AuthAccountState.Authenticated) {
    com.biliscript.mobile.me.AccountIdentity(account, avatar = rememberBiliCoverBitmap(account.faceUrl.orEmpty()))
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
