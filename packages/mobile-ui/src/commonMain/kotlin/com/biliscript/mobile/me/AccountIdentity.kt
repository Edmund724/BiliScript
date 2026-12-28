package com.biliscript.mobile.me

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
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.theme.BiliConfirmDialog
import com.biliscript.mobile.theme.BiliDangerButton
import com.biliscript.mobile.theme.BiliPrimaryButton
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliSecondaryButton
import com.biliscript.mobile.theme.BiliSectionHeader
import com.biliscript.mobile.theme.BiliStatusDot
import com.biliscript.mobile.theme.BiliStatusTone
import com.biliscript.mobile.theme.BiliSurfaceCard
import com.biliscript.mobile.theme.tabularNumberStyle

@Composable
internal fun AccountIdentity(
    account: AuthAccountState.Authenticated,
    modifier: Modifier = Modifier,
    avatar: ImageBitmap?,
    avatarSize: Dp = 40.dp
) {
    val colors = BiliScriptTheme.colors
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
    onRequestLogout: () -> Unit,
    avatar: ImageBitmap?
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
                AccountIdentity(accountState, avatar = avatar)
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

@Composable
internal fun rememberAccountLogout(account: AuthAccountState): AccountLogoutRequest {
    val mid = (account as? AuthAccountState.Authenticated)?.mid
    return remember(mid) { AccountLogoutRequest(mid) }
}

internal class AccountLogoutRequest(private val mid: Long?) {
    var visible by mutableStateOf(false)
        private set

    fun request() {
        if (mid != null) visible = true
    }

    @Composable
    fun Dialog(current: () -> AuthAccountState, onConfirm: (Long) -> Unit) {
        if (!visible || mid == null) return
        BiliConfirmDialog(
            title = "退出 B 站账号？",
            message = "将清除本机加密存储中的 B 站登录凭据及隔离网页缓存，不影响伴读记录与设置。",
            confirmLabel = "退出登录",
            onConfirm = {
                val confirmed = visible && (current() as? AuthAccountState.Authenticated)?.mid == mid
                visible = false
                if (confirmed) onConfirm(mid)
            },
            onDismiss = { visible = false },
            destructive = true
        )
    }
}
