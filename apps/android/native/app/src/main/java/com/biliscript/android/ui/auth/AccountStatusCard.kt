package com.biliscript.android.ui.auth

import android.app.Activity
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.biliscript.android.auth.BiliAuthManager
import com.biliscript.android.clearAuthWebDataIntent
import com.biliscript.android.model.AuthAccountState
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.home.rememberBiliCoverBitmap
import com.biliscript.android.ui.theme.BiliConfirmDialog
import com.biliscript.android.ui.theme.BiliDangerButton
import com.biliscript.android.ui.theme.BiliPrimaryButton
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliSecondaryButton
import com.biliscript.android.ui.theme.BiliSectionHeader
import com.biliscript.android.ui.theme.BiliStatusDot
import com.biliscript.android.ui.theme.BiliStatusTone
import com.biliscript.android.ui.theme.BiliSurfaceCard
import com.biliscript.android.ui.theme.tabularNumberStyle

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
        BiliConfirmDialog(
            title = "退出 B 站账号？",
            message = "将清除本机加密存储中的 B 站登录凭据及隔离网页缓存，不影响伴读记录与设置。",
            confirmLabel = "退出登录",
            onConfirm = {
                onDismiss()
                authManager.logout { clearWebLauncher.launch(clearAuthWebDataIntent(context)) }
                    .onFailure { reportIncompleteCleanup() }
            },
            onDismiss = onDismiss,
            destructive = true
        )
    }
}

@Composable
internal fun AccountIdentity(
    account: AuthAccountState.Authenticated,
    modifier: Modifier = Modifier,
    avatarSize: Dp = 40.dp
) {
    val colors = BiliScriptTheme.colors
    val avatar = rememberBiliCoverBitmap(account.faceUrl.orEmpty())
    Row(
        modifier = modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
    ) {
        Box(
            modifier = Modifier.size(avatarSize).clip(CircleShape).background(colors.accentSoft),
            contentAlignment = Alignment.Center
        ) {
            if (avatar != null) {
                Image(
                    bitmap = avatar,
                    contentDescription = null,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.matchParentSize().testTag("account_avatar")
                )
            } else {
                Text(
                    text = account.uname.trim().firstOrNull()?.uppercaseChar()?.toString() ?: "B",
                    style = BiliScriptTheme.typography.strongTitle,
                    color = colors.tintedAccentText
                )
            }
        }
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
        ) {
            Text(
                text = account.uname,
                style = BiliScriptTheme.typography.strongTitle,
                color = colors.textPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.semantics(mergeDescendants = true) {}.testTag("account_uname")
            )
            Text(
                text = "UID ${account.mid}",
                style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                color = colors.textFaint,
                modifier = Modifier.semantics(mergeDescendants = true) {}.testTag("account_mid")
            )
        }
    }
}

@Composable
internal fun AccountStatusCardContent(
    accountState: AuthAccountState,
    compact: Boolean,
    onOpenAuthLogin: () -> Unit,
    onRequestLogout: () -> Unit
) {
    val colors = BiliScriptTheme.colors

    BiliSurfaceCard(
        modifier = Modifier
            .fillMaxWidth()
            .testTag(if (compact) "onboarding_account_card" else "settings_account_card")
    ) {
        BiliSectionHeader(title = "B 站账号")
        Spacer(modifier = Modifier.height(BiliScriptSpacing.related))

        when (accountState) {
            is AuthAccountState.Authenticated -> {
                AccountIdentity(accountState)
                Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
                BiliDangerButton(
                    text = "退出登录",
                    onClick = onRequestLogout,
                    modifier = Modifier.testTag("account_logout_button")
                )
            }

            AuthAccountState.Refreshing -> {
                BiliStatusDot(label = "正在同步账号状态", tone = BiliStatusTone.ACCENT)
            }

            AuthAccountState.Anonymous -> {
                BiliStatusDot(label = "未登录", tone = BiliStatusTone.NEUTRAL)
                Spacer(modifier = Modifier.height(BiliScriptSpacing.related))
                Text(
                    text = "登录后可自动获取 AI 字幕并在主页浏览个人片单，凭据仅存于系统密钥库。",
                    style = MaterialTheme.typography.bodyMedium,
                    color = colors.textSecondary
                )
                Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
                if (compact) {
                    BiliSecondaryButton(
                        text = "登录 B 站账号",
                        onClick = onOpenAuthLogin,
                        modifier = Modifier.testTag("account_login_button")
                    )
                } else {
                    BiliPrimaryButton(
                        text = "登录 B 站账号",
                        onClick = onOpenAuthLogin,
                        modifier = Modifier.testTag("account_login_button")
                    )
                }
            }
        }
    }
}
