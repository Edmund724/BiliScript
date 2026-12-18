package com.biliscript.android.ui.navigation

import android.os.Build
import androidx.activity.compose.BackHandler
import android.view.KeyEvent
import androidx.compose.ui.input.pointer.PointerIcon
import androidx.compose.ui.input.pointer.pointerHoverIcon
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.exclude
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsBottomHeight
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Forum
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material.icons.outlined.SmartDisplay
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.layer.GraphicsLayer
import androidx.compose.ui.graphics.layer.drawLayer
import androidx.compose.ui.graphics.rememberGraphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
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
import com.biliscript.android.ui.theme.LiquidGlassTrackVariant
import kotlin.math.abs

private val WIDE_NAVIGATION_BREAKPOINT = 600.dp

internal val LocalBottomOverlayPadding = compositionLocalOf<Dp> { 0.dp }

@Composable
internal fun EdgeToEdgeContent(modifier: Modifier, content: @Composable BoxScope.() -> Unit) {
    val canvas = BiliScriptTheme.colors.canvas
    val safeDrawing = WindowInsets.safeDrawing
    val bottom = safeDrawing.exclude(WindowInsets.ime).asPaddingValues().calculateBottomPadding()
    Box(
        modifier.fillMaxSize()
            .background(canvas)
            .windowInsetsPadding(safeDrawing.only(WindowInsetsSides.Horizontal))
    ) {
        CompositionLocalProvider(LocalBottomOverlayPadding provides bottom) {
            content()
        }
        Spacer(
            Modifier.align(Alignment.BottomCenter)
                .fillMaxWidth()
                .windowInsetsBottomHeight(WindowInsets.navigationBars)
                .background(canvas.copy(alpha = 0.88f))
        )
    }
}

@Composable
internal fun MainTabShell(
    selectedTab: MainTab,
    onSelectTab: (MainTab) -> Unit,
    store: ReaderStore,
    chatController: UnifiedChatController,
    onOpenVideoInChat: (input: String, clipKey: String) -> Unit,
    onOpenAuthLogin: () -> Unit,
    onOpenWatchHistory: () -> Unit,
    onOpenFavorites: () -> Unit,
    onOpenWatchLater: () -> Unit,
    onOpenSettings: (String) -> Unit,
    modifier: Modifier = Modifier,
    imeVisibleOverride: Boolean? = null
) {
    val colors = BiliScriptTheme.colors
    val density = LocalDensity.current
    val imeVisible = imeVisibleOverride ?: (WindowInsets.ime.getBottom(density) > 0)
    val tabSaveableStateHolder = rememberSaveableStateHolder()
    MainTab.entries.forEachIndexed { index, tab ->
        CtrlShortcut(KeyEvent.KEYCODE_1 + index, tab.label) { onSelectTab(tab) }
    }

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
                            store = store,
                            onOpenSettings = onOpenSettings,
                            onOpenAuthLogin = onOpenAuthLogin,
                            modifier = Modifier.fillMaxSize(),
                            imeVisibleOverride = imeVisibleOverride
                        )
                        MainTab.ME -> MeTabScreen(
                            store = store,
                            onOpenAuthLogin = onOpenAuthLogin,
                            onOpenWatchHistory = onOpenWatchHistory,
                            onOpenFavorites = onOpenFavorites,
                            onOpenWatchLater = onOpenWatchLater,
                            onOpenSettings = { onOpenSettings("") },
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
                    Box(modifier = Modifier.weight(1f).fillMaxHeight()) {
                        ActiveTabBody()
                    }
                }
            } else {
                val contentLayer = rememberGraphicsLayer()
                var shellOriginInRoot by remember { mutableStateOf(Offset.Zero) }
                var dockHeightPx by remember { mutableIntStateOf(0) }
                val measuredDockDp = if (dockHeightPx > 0) {
                    with(density) { dockHeightPx.toDp() }
                } else {
                    84.dp
                }
                val bottomOverlayPad = if (imeVisible) 0.dp else measuredDockDp
                val recordLiveBackdrop = !colors.isEditorial &&
                    !imeVisible &&
                    Build.VERSION.SDK_INT >= Build.VERSION_CODES.S

                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .onGloballyPositioned { coords ->
                            val pos = coords.positionInRoot()
                            if (abs(pos.x - shellOriginInRoot.x) > 0.5f || abs(pos.y - shellOriginInRoot.y) > 0.5f) {
                                shellOriginInRoot = pos
                            }
                        }
                ) {
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .drawWithContent {
                                if (recordLiveBackdrop) {
                                    contentLayer.record {
                                        this@drawWithContent.drawContent()
                                    }
                                    drawLayer(contentLayer)
                                } else {
                                    drawContent()
                                }
                            }
                    ) {
                        CompositionLocalProvider(LocalBottomOverlayPadding provides bottomOverlayPad) {
                            ActiveTabBody()
                        }
                    }
                    if (!imeVisible) {
                        if (!colors.isEditorial) {
                            Box(
                                modifier = Modifier
                                    .align(Alignment.BottomCenter)
                                    .fillMaxWidth()
                                    .navigationBarsPadding()
                                    .height(36.dp)
                                    .background(
                                        Brush.verticalGradient(
                                            colors = listOf(
                                                Color.Transparent,
                                                colors.canvas.copy(alpha = 0.88f)
                                            )
                                        )
                                    )
                            )
                        }
                        MainBottomNavigationBar(
                            selectedTab = selectedTab,
                            onSelectTab = onSelectTab,
                            backdropLayer = if (recordLiveBackdrop) contentLayer else null,
                            backdropOriginInRoot = shellOriginInRoot,
                            modifier = Modifier
                                .align(Alignment.BottomCenter)
                                .onSizeChanged { size ->
                                    if (size.height > 0 && size.height != dockHeightPx) {
                                        dockHeightPx = size.height
                                    }
                                }
                        )
                    }
                }
            }
        }
    }
}

private fun MainTab.icon(): ImageVector = when (this) {
    MainTab.COMPANION -> Icons.Outlined.SmartDisplay
    MainTab.CHAT -> Icons.Outlined.Forum
    MainTab.ME -> Icons.Outlined.Person
}

private fun MainTab.testTagName(): String = when (this) {
    MainTab.COMPANION -> "main_tab_companion"
    MainTab.CHAT -> "main_tab_chat"
    MainTab.ME -> "main_tab_me"
}

@Composable
private fun MainBottomNavigationBar(
    selectedTab: MainTab,
    onSelectTab: (MainTab) -> Unit,
    backdropLayer: GraphicsLayer?,
    backdropOriginInRoot: Offset,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    val entries = MainTab.entries
    val selectedIndex = entries.indexOf(selectedTab).coerceAtLeast(0)

    BoxWithConstraints(
        modifier = modifier
            .fillMaxWidth()
            .then(
                if (colors.isEditorial) {
                    Modifier.background(colors.canvas)
                } else {
                    Modifier
                }
            )
            .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom))
            .padding(top = BiliScriptSpacing.detail, bottom = BiliScriptSpacing.item)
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
            elevatedFloatingBar = true,
            variant = LiquidGlassTrackVariant.FLOATING_DOCK,
            contentHalfHeight = 17.dp,
            backdropColor = colors.canvas,
            backdropLayer = backdropLayer,
            backdropOriginInRoot = backdropOriginInRoot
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
    val iconTint = if (visuallyActive) {
        if (colors.isEditorial) colors.tintedAccentText else colors.accent
    } else {
        colors.pillInactiveText
    }
    val labelColor = if (visuallyActive) colors.pillActiveText else colors.pillInactiveText

    Column(
        modifier = modifier
            .heightIn(min = BiliScriptTouchMin + 6.dp)
            .pointerHoverIcon(PointerIcon.Hand)
            .clip(CircleShape)
            .semantics { this.selected = selected }
            .clickable(
                interactionSource = remember { MutableInteractionSource() },
                indication = null,
                role = Role.Tab,
                onClick = onClick
            )
            .padding(vertical = BiliScriptSpacing.detail, horizontal = BiliScriptSpacing.detail)
            .testTag(tab.testTagName()),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center
    ) {
        Icon(
            imageVector = tab.icon(),
            contentDescription = tab.label,
            tint = iconTint,
            modifier = Modifier.size(21.dp)
        )
        Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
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
                .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Vertical))
                .padding(horizontal = BiliScriptSpacing.detail, vertical = BiliScriptSpacing.group),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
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
            .pointerHoverIcon(PointerIcon.Hand)
            .clip(RoundedCornerShape(BiliScriptRadius.md))
            .semantics { this.selected = selected }
            .clickable(role = Role.Tab, onClick = onClick)
            .padding(vertical = BiliScriptSpacing.detail)
            .testTag(tab.testTagName()),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center
    ) {
        Box(
            modifier = Modifier
                .clip(pillShape)
                .background(if (selected) colors.accentSoft else colors.card.copy(alpha = 0f))
                .padding(horizontal = BiliScriptSpacing.group, vertical = BiliScriptSpacing.detail),
            contentAlignment = Alignment.Center
        ) {
            Icon(
                imageVector = tab.icon(),
                contentDescription = tab.label,
                tint = contentColor,
                modifier = Modifier.size(22.dp)
            )
        }
        Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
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
