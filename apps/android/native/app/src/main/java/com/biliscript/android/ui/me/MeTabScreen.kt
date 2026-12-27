package com.biliscript.android.ui.me

import com.biliscript.mobile.me.MobileProfile
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.android.R
import com.biliscript.android.auth.BiliAuthManager
import com.biliscript.android.model.AuthAccountState
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.auth.AccountIdentity
import com.biliscript.android.ui.auth.LogoutConfirmation
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliStatusDot
import com.biliscript.mobile.theme.BiliStatusTone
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

@Composable
internal fun MeTabContent(
    accountState: AuthAccountState,
    onRefreshAccount: () -> Unit,
    onOpenAuthLogin: () -> Unit,
    onOpenWatchHistory: () -> Unit,
    onOpenFavorites: () -> Unit,
    onOpenWatchLater: () -> Unit,
    onOpenSettings: () -> Unit,
    onRequestLogout: () -> Unit,
    modifier: Modifier = Modifier
) {
    MobileProfile(
        onOpenSettings = onOpenSettings,
        modifier = modifier,
        onOpenWatchHistory = onOpenWatchHistory,
        onOpenFavorites = onOpenFavorites,
        onOpenWatchLater = onOpenWatchLater,
        onRequestLogout = onRequestLogout.takeIf { accountState is AuthAccountState.Authenticated },
        account = { MeAccountHeader(accountState, onRefreshAccount, onOpenAuthLogin) }
    )
}

@Composable
private fun MeAccountHeader(
    accountState: AuthAccountState,
    onRefreshAccount: () -> Unit,
    onOpenAuthLogin: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    val avatarBg = if (colors.isDark) colors.surface3 else colors.surface2

    Box(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(18.dp))
            .then(
                if (accountState is AuthAccountState.Authenticated) {
                    Modifier.clickable(role = Role.Button, onClick = onRefreshAccount)
                } else {
                    Modifier
                }
            )
            .testTag("me_account_card")
    ) {
        when (accountState) {
            is AuthAccountState.Authenticated -> {
                AccountIdentity(
                    account = accountState,
                    modifier = Modifier
                        .heightIn(min = 72.dp)
                        .padding(horizontal = BiliScriptSpacing.detail, vertical = BiliScriptSpacing.related),
                    avatarSize = 56.dp
                )
            }

            AuthAccountState.Refreshing -> {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 72.dp)
                        .padding(horizontal = BiliScriptSpacing.detail, vertical = BiliScriptSpacing.related),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    BiliStatusDot(label = "正在同步账号状态", tone = BiliStatusTone.ACCENT)
                }
            }

            AuthAccountState.Anonymous -> {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 72.dp)
                        .clip(RoundedCornerShape(18.dp))
                        .clickable(role = Role.Button, onClick = onOpenAuthLogin)
                        .padding(horizontal = BiliScriptSpacing.detail, vertical = BiliScriptSpacing.related)
                        .testTag("me_account_login_row"),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
                ) {
                    Box(
                        modifier = Modifier
                            .size(56.dp)
                            .clip(CircleShape)
                            .background(avatarBg),
                        contentAlignment = Alignment.Center
                    ) {
                        Icon(
                            painter = painterResource(R.drawable.ms_person),
                            contentDescription = null,
                            tint = colors.textSecondary,
                            modifier = Modifier.size(26.dp)
                        )
                    }
                    Column(
                        modifier = Modifier.weight(1f),
                        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                    ) {
                        Text(
                            text = "未登录 B 站",
                            style = BiliScriptTheme.typography.accountTitle,
                            color = colors.textPrimary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                        Text(
                            text = "登录后同步历史、收藏与稍后再看",
                            style = BiliScriptTheme.typography.listMetadata,
                            color = colors.textSecondary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                    Icon(
                        painter = painterResource(R.drawable.ms_keyboard_arrow_right),
                        contentDescription = null,
                        tint = colors.textFaint,
                        modifier = Modifier.size(20.dp)
                    )
                }
            }
        }
    }
}
