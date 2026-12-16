package com.biliscript.android.ui.me

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.outlined.Logout
import androidx.compose.material.icons.outlined.BookmarkBorder
import androidx.compose.material.icons.outlined.History
import androidx.compose.material.icons.outlined.PersonOutline
import androidx.compose.material.icons.outlined.Schedule
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.biliscript.android.auth.BiliAuthManager
import com.biliscript.android.clearAuthWebDataIntent
import com.biliscript.android.model.AuthAccountState
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.navigation.LocalBottomOverlayPadding
import com.biliscript.android.ui.theme.BiliConfirmDialog
import com.biliscript.android.ui.theme.BiliMenuIconSize
import com.biliscript.android.ui.theme.BiliMenuTextIndent
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliSeamlessTopBar
import com.biliscript.android.ui.theme.BiliStatusDot
import com.biliscript.android.ui.theme.BiliStatusTone
import com.biliscript.android.ui.theme.BiliSurfaceCard
import com.biliscript.android.ui.theme.tabularNumberStyle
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
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val accountState by store.accountState.collectAsState()
    var showLogoutConfirm by remember { mutableStateOf(false) }
    var refreshingAccount by remember { mutableStateOf(false) }

    LaunchedEffect(authManager) {
        authManager.initialize()
    }

    val clearWebLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.StartActivityForResult()
    ) {}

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

    if (showLogoutConfirm) {
        BiliConfirmDialog(
            title = "退出 B 站账号？",
            message = "将清除本机加密存储中的 B 站登录凭据及隔离网页缓存，不影响伴读记录与设置。",
            confirmLabel = "退出登录",
            onConfirm = {
                showLogoutConfirm = false
                authManager.logout {
                    runCatching { clearWebLauncher.launch(clearAuthWebDataIntent(context)) }
                }
            },
            onDismiss = { showLogoutConfirm = false },
            destructive = true
        )
    }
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
    val colors = BiliScriptTheme.colors
    val bottomOverlayPadding = LocalBottomOverlayPadding.current

    Surface(
        modifier = modifier
            .fillMaxSize()
            .testTag("me_tab_screen"),
        color = colors.canvas
    ) {
        Column(modifier = Modifier.fillMaxSize()) {
            BiliSeamlessTopBar(
                title = "我",
                titleStyle = MaterialTheme.typography.headlineMedium
            )

            Column(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(
                        start = BiliScriptTheme.pageGutter,
                        end = BiliScriptTheme.pageGutter,
                        top = BiliScriptSpacing.item,
                        bottom = bottomOverlayPadding + BiliScriptSpacing.section
                    )
            ) {
                MeAccountHeader(
                    accountState = accountState,
                    onRefreshAccount = onRefreshAccount,
                    onOpenAuthLogin = onOpenAuthLogin
                )

                Spacer(modifier = Modifier.height(BiliScriptSpacing.group))

                BiliSurfaceCard(
                modifier = Modifier.fillMaxWidth(),
                contentPadding = PaddingValues(0.dp)
            ) {
                MeMenuRow(
                    icon = Icons.Outlined.History,
                    title = "历史记录",
                    onClick = onOpenWatchHistory,
                    modifier = Modifier.testTag("me_item_history")
                )
                MeMenuDivider()
                MeMenuRow(
                    icon = Icons.Outlined.BookmarkBorder,
                    title = "我的收藏",
                    onClick = onOpenFavorites,
                    modifier = Modifier.testTag("me_item_favorites")
                )
                MeMenuDivider()
                MeMenuRow(
                    icon = Icons.Outlined.Schedule,
                    title = "稍后再看",
                    onClick = onOpenWatchLater,
                    modifier = Modifier.testTag("me_item_watchlater")
                )
                MeMenuDivider()
                MeMenuRow(
                    icon = Icons.Outlined.Settings,
                    title = "设置",
                    onClick = onOpenSettings,
                    modifier = Modifier.testTag("me_item_settings")
                )
                if (accountState is AuthAccountState.Authenticated) {
                    MeMenuDivider()
                    MeMenuRow(
                        icon = Icons.AutoMirrored.Outlined.Logout,
                        title = "退出登录",
                        onClick = onRequestLogout,
                        iconTint = colors.danger,
                        titleColor = colors.danger,
                        showChevron = false,
                        modifier = Modifier.testTag("me_item_logout")
                    )
                }
            }
            }
        }
    }
}

@Composable
private fun MeMenuDivider() {
    HorizontalDivider(
        color = BiliScriptTheme.colors.divider,
        thickness = 0.5.dp,
        modifier = Modifier.padding(start = BiliMenuTextIndent, end = BiliScriptSpacing.group)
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
                val badgeText = accountState.uname.trim().firstOrNull()?.uppercaseChar()?.toString() ?: "B"
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 72.dp)
                        .padding(horizontal = BiliScriptSpacing.detail, vertical = BiliScriptSpacing.related),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
                ) {
                    Box(
                        modifier = Modifier
                            .size(56.dp)
                            .clip(CircleShape)
                            .background(colors.accentSoft),
                        contentAlignment = Alignment.Center
                    ) {
                        Text(
                            text = badgeText,
                            style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.SemiBold),
                            color = colors.tintedAccentText
                        )
                    }
                    Column(
                        modifier = Modifier.weight(1f),
                        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                    ) {
                        Text(
                            text = accountState.uname,
                            style = MaterialTheme.typography.titleMedium.copy(
                                fontSize = 16.sp,
                                fontWeight = FontWeight.SemiBold
                            ),
                            color = colors.textPrimary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier
                                .semantics(mergeDescendants = true) {}
                                .testTag("account_uname")
                        )
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
                        ) {
                            BiliStatusDot(label = "已登录", tone = BiliStatusTone.SUCCESS)
                            Text(
                                text = "UID ${accountState.mid}",
                                style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                                color = colors.textFaint,
                                modifier = Modifier
                                    .semantics(mergeDescendants = true) {}
                                    .testTag("account_mid")
                            )
                        }
                    }
                }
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
                            imageVector = Icons.Outlined.PersonOutline,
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
                            style = MaterialTheme.typography.titleMedium.copy(
                                fontSize = 16.sp,
                                fontWeight = FontWeight.SemiBold
                            ),
                            color = colors.textPrimary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                        Text(
                            text = "登录后同步历史、收藏与稍后再看",
                            style = MaterialTheme.typography.bodySmall.copy(fontSize = 13.sp),
                            color = colors.textSecondary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                    Icon(
                        imageVector = Icons.AutoMirrored.Outlined.KeyboardArrowRight,
                        contentDescription = null,
                        tint = colors.textFaint,
                        modifier = Modifier.size(20.dp)
                    )
                }
            }
        }
    }
}

@Composable
private fun MeMenuRow(
    icon: ImageVector,
    title: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    iconTint: Color = BiliScriptTheme.colors.textSecondary,
    titleColor: Color = BiliScriptTheme.colors.textPrimary,
    showChevron: Boolean = true
) {
    val colors = BiliScriptTheme.colors
    Row(
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = 54.dp)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = BiliScriptSpacing.group, vertical = BiliScriptSpacing.item),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = iconTint,
            modifier = Modifier.size(BiliMenuIconSize)
        )
        Text(
            text = title,
            style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.Medium),
            color = titleColor,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f)
        )
        if (showChevron) {
            Spacer(modifier = Modifier.size(BiliScriptSpacing.detail))
            Icon(
                imageVector = Icons.AutoMirrored.Outlined.KeyboardArrowRight,
                contentDescription = null,
                tint = colors.textFaint,
                modifier = Modifier.size(20.dp)
            )
        }
    }
}
