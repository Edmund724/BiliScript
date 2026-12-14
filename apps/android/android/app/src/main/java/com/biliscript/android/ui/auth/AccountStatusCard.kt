package com.biliscript.android.ui.auth

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.android.auth.BiliAuthManager
import com.biliscript.android.clearAuthWebDataIntent
import com.biliscript.android.model.AuthAccountState
import com.biliscript.android.store.ReaderStore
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
    authManager: BiliAuthManager,
    onOpenAuthLogin: () -> Unit,
    compact: Boolean = false
) {
    val context = LocalContext.current
    val accountState by store.accountState.collectAsState()
    var showLogoutConfirm by remember { mutableStateOf(false) }

    LaunchedEffect(authManager, store) {
        authManager.syncCachedStateToStore(store)
        if (authManager.hasStoredSession()) {
            authManager.probeLiveAccount(store)
        }
    }

    val clearWebLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.StartActivityForResult()
    ) {}

    AccountStatusCardContent(
        accountState = accountState,
        compact = compact,
        onOpenAuthLogin = onOpenAuthLogin,
        onRequestLogout = { showLogoutConfirm = true }
    )

    if (showLogoutConfirm) {
        BiliConfirmDialog(
            title = "退出 B 站账号？",
            message = "将清除本机加密存储中的 B 站登录凭据及隔离网页缓存，不影响伴读记录与设置。",
            confirmLabel = "退出登录",
            onConfirm = {
                showLogoutConfirm = false
                authManager.logout(store) {
                    runCatching { clearWebLauncher.launch(clearAuthWebDataIntent(context)) }
                }
            },
            onDismiss = { showLogoutConfirm = false },
            destructive = true
        )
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
        Spacer(modifier = Modifier.height(BiliScriptSpacing.sm))

        when (accountState) {
            is AuthAccountState.Authenticated -> {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.md)
                ) {
                    val badgeText = accountState.uname.trim().firstOrNull()?.uppercaseChar()?.toString() ?: "B"
                    Box(
                        modifier = Modifier
                            .size(40.dp)
                            .clip(CircleShape)
                            .background(colors.accentSoft),
                        contentAlignment = Alignment.Center
                    ) {
                        Text(
                            text = badgeText,
                            style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                            color = colors.accent
                        )
                    }
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = accountState.uname,
                            style = MaterialTheme.typography.titleMedium,
                            color = colors.textPrimary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.testTag("account_uname")
                        )
                        Spacer(modifier = Modifier.height(2.dp))
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.md)
                        ) {
                            BiliStatusDot(label = "已登录", tone = BiliStatusTone.SUCCESS)
                            Text(
                                text = "UID ${accountState.mid}",
                                style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                                color = colors.textFaint,
                                modifier = Modifier.testTag("account_mid")
                            )
                        }
                    }
                }
                Spacer(modifier = Modifier.height(BiliScriptSpacing.md))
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
                Spacer(modifier = Modifier.height(BiliScriptSpacing.sm))
                Text(
                    text = "登录后可自动获取 AI 字幕并在主页浏览个人片单，凭据仅存于系统密钥库。",
                    style = MaterialTheme.typography.bodyMedium,
                    color = colors.textSecondary
                )
                Spacer(modifier = Modifier.height(BiliScriptSpacing.md))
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
