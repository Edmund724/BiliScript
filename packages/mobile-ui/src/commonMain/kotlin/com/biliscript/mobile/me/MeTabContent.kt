package com.biliscript.mobile.me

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
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliStatusDot
import com.biliscript.mobile.theme.BiliStatusTone
import com.biliscript.mobile.theme.ReaderIcons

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
    modifier: Modifier = Modifier,
    onOpenModels: (() -> Unit)? = null,
    avatar: ImageBitmap? = null
) {
    MobileProfile(
        onOpenSettings = onOpenSettings,
        onOpenModels = onOpenModels,
        modifier = modifier,
        onOpenWatchHistory = onOpenWatchHistory,
        onOpenFavorites = onOpenFavorites,
        onOpenWatchLater = onOpenWatchLater,
        onRequestLogout = onRequestLogout.takeIf { accountState is AuthAccountState.Authenticated },
        account = { MeAccountHeader(accountState, onRefreshAccount, onOpenAuthLogin, avatar) }
    )
}

@Composable
private fun MeAccountHeader(
    accountState: AuthAccountState,
    onRefreshAccount: () -> Unit,
    onOpenAuthLogin: () -> Unit,
    avatar: ImageBitmap?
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
                    avatar = avatar,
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
                            imageVector = ReaderIcons.person,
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
                        imageVector = ReaderIcons.keyboardArrowRight,
                        contentDescription = null,
                        tint = colors.textFaint,
                        modifier = Modifier.size(20.dp)
                    )
                }
            }
        }
    }
}
