package com.biliscript.android.ui.navigation

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Forum
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material.icons.outlined.SmartDisplay
import androidx.compose.material.icons.rounded.Forum
import androidx.compose.material.icons.rounded.Person
import androidx.compose.material.icons.rounded.SmartDisplay
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.chat.UnifiedChatController
import com.biliscript.android.ui.chat.UnifiedChatTab
import com.biliscript.android.ui.home.CompanionTabScreen
import com.biliscript.android.ui.me.MeTabScreen
import com.biliscript.android.ui.theme.BiliLiquidGlassPillTrack
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import org.json.JSONObject

private val WIDE_NAVIGATION_BREAKPOINT = 600.dp

@Composable
internal fun MainTabShell(
    selectedTab: MainTab,
    onSelectTab: (MainTab) -> Unit,
    store: ReaderStore,
    chatController: UnifiedChatController,
    onOpenVideoInChat: (input: String, clipKey: String) -> Unit,
    onOpenVideoDetails: (input: String, clipKey: String, initialTab: String) -> Unit,
    onJumpToBilibili: (clipRawJson: JSONObject, seconds: Double?) -> Unit,
    onOpenAuthLogin: () -> Unit,
    onOpenWatchHistory: () -> Unit,
    onOpenFavorites: () -> Unit,
    onOpenWatchLater: () -> Unit,
    onOpenSettings: () -> Unit,
    modifier: Modifier = Modifier,
    imeVisibleOverride: Boolean? = null
) {
    val colors = BiliScriptTheme.colors
    val density = LocalDensity.current
    val imeVisible = imeVisibleOverride ?: (WindowInsets.ime.getBottom(density) > 0)
    val tabSaveableStateHolder = rememberSaveableStateHolder()

    BackHandler(enabled = selectedTab != MainTab.COMPANION) {
        onSelectTab(MainTab.COMPANION)
    }

    Surface(
        modifier = modifier
            .fillMaxSize()
            .testTag("main_tab_shell"),
        color = colors.canvas
    ) {
        BoxWithConstraints(modifier = Modifier.fillMaxSize()) {
            val isWide = maxWidth >= WIDE_NAVIGATION_BREAKPOINT

            @Composable
            fun ActiveTabBody() {
                tabSaveableStateHolder.SaveableStateProvider(key = selectedTab) {
                    when (selectedTab) {
                        MainTab.COMPANION -> CompanionTabScreen(
                            store = store,
                            onOpenVideo = onOpenVideoInChat,
                            modifier = Modifier.fillMaxSize()
                        )
                        MainTab.CHAT -> UnifiedChatTab(
                            controller = chatController,
                            onOpenVideoDetails = onOpenVideoDetails,
                            onJumpToBilibili = onJumpToBilibili,
                            modifier = Modifier.fillMaxSize(),
                            imeVisibleOverride = imeVisibleOverride
                        )
                        MainTab.ME -> MeTabScreen(
                            store = store,
                            onOpenAuthLogin = onOpenAuthLogin,
                            onOpenWatchHistory = onOpenWatchHistory,
                            onOpenFavorites = onOpenFavorites,
                            onOpenWatchLater = onOpenWatchLater,
                            onOpenSettings = onOpenSettings,
                            modifier = Modifier.fillMaxSize()
                        )
                    }
                }
            }

            if (isWide) {
                Row(modifier = Modifier.fillMaxSize()) {
                    MainNavigationRail(
                        selectedTab = selectedTab,
                        onSelectTab = onSelectTab
                    )
                    VerticalDivider(color = colors.border, thickness = 1.dp)
                    Box(
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxHeight()
                            .navigationBarsPadding()
                    ) {
                        ActiveTabBody()
                    }
                }
            } else {
                Column(modifier = Modifier.fillMaxSize()) {
                    Box(
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxWidth()
                    ) {
                        ActiveTabBody()
                    }
                    if (!imeVisible) {
                        MainBottomNavigationBar(
                            selectedTab = selectedTab,
                            onSelectTab = onSelectTab
                        )
                    }
                }
            }
        }
    }
}

private fun MainTab.icon(selected: Boolean): ImageVector = when (this) {
    MainTab.COMPANION -> if (selected) Icons.Rounded.SmartDisplay else Icons.Outlined.SmartDisplay
    MainTab.CHAT -> if (selected) Icons.Rounded.Forum else Icons.Outlined.Forum
    MainTab.ME -> if (selected) Icons.Rounded.Person else Icons.Outlined.Person
}

private fun MainTab.testTagName(): String = when (this) {
    MainTab.COMPANION -> "main_tab_companion"
    MainTab.CHAT -> "main_tab_chat"
    MainTab.ME -> "main_tab_me"
}

@Composable
private fun MainBottomNavigationBar(
    selectedTab: MainTab,
    onSelectTab: (MainTab) -> Unit
) {
    val colors = BiliScriptTheme.colors
    val entries = MainTab.entries
    val selectedIndex = entries.indexOf(selectedTab).coerceAtLeast(0)

    BoxWithConstraints(
        modifier = Modifier
            .fillMaxWidth()
            .navigationBarsPadding()
            .padding(top = 6.dp, bottom = 10.dp)
            .testTag("main_bottom_nav"),
        contentAlignment = Alignment.Center
    ) {
        val compactBarWidth = (maxWidth - 84.dp).coerceIn(208.dp, 236.dp)
        BiliLiquidGlassPillTrack(
            count = entries.size,
            selectedIndex = selectedIndex,
            onSelectIndex = { idx ->
                entries.getOrNull(idx)?.let(onSelectTab)
            },
            modifier = Modifier
                .width(compactBarWidth)
                .testTag("main_bottom_nav_pill"),
            fillWidth = true,
            outerPadding = 4.dp,
            slotGap = 2.dp,
            elevatedFloatingBar = true,
            contentHalfHeight = 17.dp,
            backdropColor = colors.canvas
        ) { index, visuallyActive, onTap ->
            val tab = entries[index]
            val isSelected = tab == selectedTab
            FloatingBottomNavItem(
                tab = tab,
                selected = isSelected,
                visuallyActive = visuallyActive,
                onClick = onTap,
                modifier = Modifier.fillMaxWidth()
            )
        }
    }
}

@Composable
private fun FloatingBottomNavItem(
    tab: MainTab,
    selected: Boolean,
    visuallyActive: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    val iconTint = if (visuallyActive) colors.accent else colors.pillInactiveText
    val labelColor = if (visuallyActive) colors.pillActiveText else colors.pillInactiveText

    Column(
        modifier = modifier
            .heightIn(min = BiliScriptTouchMin + 6.dp)
            .clip(CircleShape)
            .semantics { this.selected = selected }
            .clickable(
                interactionSource = remember { MutableInteractionSource() },
                indication = null,
                role = Role.Tab,
                onClick = onClick
            )
            .padding(vertical = 5.dp, horizontal = 4.dp)
            .testTag(tab.testTagName()),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center
    ) {
        Icon(
            imageVector = tab.icon(visuallyActive),
            contentDescription = tab.label,
            tint = iconTint,
            modifier = Modifier.size(21.dp)
        )
        Spacer(modifier = Modifier.height(2.dp))
        Text(
            text = tab.label,
            style = MaterialTheme.typography.labelMedium.copy(
                fontWeight = if (visuallyActive) FontWeight.SemiBold else FontWeight.Medium
            ),
            color = labelColor,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}

@Composable
private fun MainNavigationRail(
    selectedTab: MainTab,
    onSelectTab: (MainTab) -> Unit
) {
    val colors = BiliScriptTheme.colors
    Surface(
        color = colors.card,
        tonalElevation = 0.dp,
        shadowElevation = 0.dp,
        modifier = Modifier
            .width(80.dp)
            .fillMaxHeight()
            .testTag("main_nav_rail")
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .statusBarsPadding()
                .navigationBarsPadding()
                .padding(horizontal = BiliScriptSpacing.xs, vertical = BiliScriptSpacing.lg),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.md)
        ) {
            MainTab.entries.forEach { tab ->
                val isSelected = tab == selectedTab
                MainTabNavItem(
                    tab = tab,
                    selected = isSelected,
                    onClick = { onSelectTab(tab) },
                    modifier = Modifier.fillMaxWidth()
                )
            }
        }
    }
}

@Composable
private fun MainTabNavItem(
    tab: MainTab,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    val contentColor = if (selected) colors.accent else colors.textSecondary
    val pillShape = RoundedCornerShape(BiliScriptRadius.pill)

    Column(
        modifier = modifier
            .heightIn(min = BiliScriptTouchMin + 8.dp)
            .clip(RoundedCornerShape(BiliScriptRadius.md))
            .semantics { this.selected = selected }
            .clickable(role = Role.Tab, onClick = onClick)
            .padding(vertical = 4.dp)
            .testTag(tab.testTagName()),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center
    ) {
        Box(
            modifier = Modifier
                .clip(pillShape)
                .background(if (selected) colors.accentSoft else colors.card.copy(alpha = 0f))
                .padding(horizontal = 16.dp, vertical = 4.dp),
            contentAlignment = Alignment.Center
        ) {
            Icon(
                imageVector = tab.icon(selected),
                contentDescription = tab.label,
                tint = contentColor,
                modifier = Modifier.size(22.dp)
            )
        }
        Spacer(modifier = Modifier.height(2.dp))
        Text(
            text = tab.label,
            style = MaterialTheme.typography.labelMedium.copy(
                fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal
            ),
            color = contentColor,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}
