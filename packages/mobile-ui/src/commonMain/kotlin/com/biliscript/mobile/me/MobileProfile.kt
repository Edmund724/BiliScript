package com.biliscript.mobile.me

import com.biliscript.mobile.theme.ReaderIcons
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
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
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.navigation.LocalBottomOverlayPadding
import com.biliscript.mobile.theme.biliVerticalScroll
import com.biliscript.mobile.theme.BiliMenuIconSize
import com.biliscript.mobile.theme.BiliMenuTextIndent
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliSeamlessTopBar
import com.biliscript.mobile.theme.BiliSurfaceCard

@Composable
internal fun MobileProfile(
    onOpenSettings: () -> Unit,
    modifier: Modifier = Modifier,
    onOpenWatchHistory: (() -> Unit)? = null,
    onOpenFavorites: (() -> Unit)? = null,
    onOpenWatchLater: (() -> Unit)? = null,
    onOpenModels: (() -> Unit)? = null,
    onRequestLogout: (() -> Unit)? = null,
    account: (@Composable () -> Unit)? = null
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
                    .biliVerticalScroll()
                    .padding(
                        start = BiliScriptTheme.pageGutter,
                        end = BiliScriptTheme.pageGutter,
                        top = BiliScriptSpacing.item,
                        bottom = bottomOverlayPadding + BiliScriptSpacing.section
                    )
            ) {
                if (account != null) {
                    account()
                    Spacer(modifier = Modifier.height(BiliScriptSpacing.group))
                }
                BiliSurfaceCard(
                    modifier = Modifier.fillMaxWidth(),
                    contentPadding = PaddingValues(0.dp)
                ) {
                    if (onOpenWatchHistory != null) {
                        MeMenuRow(
                            icon = ReaderIcons.history,
                            title = "历史记录",
                            onClick = onOpenWatchHistory,
                            modifier = Modifier.testTag("me_item_history")
                        )
                        MeMenuDivider()
                    }
                    if (onOpenFavorites != null) {
                        MeMenuRow(
                            icon = ReaderIcons.bookmark,
                            title = "我的收藏",
                            onClick = onOpenFavorites,
                            modifier = Modifier.testTag("me_item_favorites")
                        )
                        MeMenuDivider()
                    }
                    if (onOpenWatchLater != null) {
                        MeMenuRow(
                            icon = ReaderIcons.schedule,
                            title = "稍后再看",
                            onClick = onOpenWatchLater,
                            modifier = Modifier.testTag("me_item_watchlater")
                        )
                        MeMenuDivider()
                    }
                    if (onOpenModels != null) {
                        MeMenuRow(
                            icon = ReaderIcons.autoAwesome,
                            title = "模型管理",
                            onClick = onOpenModels,
                            modifier = Modifier.testTag("me_item_models")
                        )
                        MeMenuDivider()
                    }
                    MeMenuRow(
                        icon = ReaderIcons.settings,
                        title = "设置",
                        onClick = onOpenSettings,
                        modifier = Modifier.testTag("me_item_settings")
                    )
                    if (onRequestLogout != null) {
                        MeMenuDivider()
                        MeMenuRow(
                            icon = ReaderIcons.logout,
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
            style = BiliScriptTheme.typography.emphasizedBody,
            color = titleColor,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f)
        )
        if (showChevron) {
            Spacer(modifier = Modifier.size(BiliScriptSpacing.detail))
            Icon(
                imageVector = ReaderIcons.keyboardArrowRight,
                contentDescription = null,
                tint = colors.textFaint,
                modifier = Modifier.size(20.dp)
            )
        }
    }
}
