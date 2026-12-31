package com.biliscript.mobile.navigation

import com.biliscript.mobile.theme.ReaderIcons
import com.biliscript.mobile.theme.LocalVisualPreferences
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.PointerIcon
import androidx.compose.ui.input.pointer.pointerHoverIcon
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
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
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
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.theme.BiliLiquidGlassPillTrack
import com.biliscript.mobile.theme.BiliScriptRadius
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliScriptTouchMin
import com.biliscript.mobile.theme.LiquidGlassTrackVariant
import kotlin.math.abs

internal enum class MainTab(val label: String) {
    COMPANION("伴读"),
    CHAT("对话"),
    ME("我")
}

internal data class MainDestination(
    val tab: MainTab,
    val label: String = tab.label,
    val icon: ImageVector = tab.icon()
)

private val defaultDestinations by lazy { MainTab.entries.map { MainDestination(it) } }

private val WIDE_NAVIGATION_BREAKPOINT = 600.dp

internal val LocalBottomOverlayPadding = compositionLocalOf<Dp> { 0.dp }

@Composable
internal fun MobileTabShell(
    selectedTab: MainTab,
    onSelectTab: (MainTab) -> Unit,
    modifier: Modifier = Modifier,
    imeVisibleOverride: Boolean? = null,
    liveBackdropSupported: Boolean = false,
    destinations: List<MainDestination> = defaultDestinations,
    content: @Composable (MainTab) -> Unit
) {
    val colors = BiliScriptTheme.colors
    val density = LocalDensity.current
    val imeVisible = imeVisibleOverride ?: (WindowInsets.ime.getBottom(density) > 0)
    val tabSaveableStateHolder = rememberSaveableStateHolder()

    Surface(
        modifier = modifier
            .fillMaxSize()
            .testTag("main_tab_shell"),
        color = colors.canvas
    ) {
        BoxWithConstraints(modifier = Modifier.fillMaxSize()) {
            val isWide = maxWidth >= WIDE_NAVIGATION_BREAKPOINT
            // 宽度越过临界值时保持页面在同一个组合位置，保留输入法连接和已保存的各页状态。
            Row(Modifier.fillMaxSize()) {
                if (isWide) {
                    MainNavigationRail(
                        destinations = destinations,
                        selectedTab = selectedTab,
                        onSelectTab = onSelectTab
                    )
                    VerticalDivider(color = colors.border, thickness = 1.dp)
                }
                var shellOriginInRoot by remember { mutableStateOf(Offset.Zero) }
                var dockHeightPx by remember(isWide) { mutableIntStateOf(0) }
                val measuredDockDp = if (dockHeightPx > 0) {
                    with(density) { dockHeightPx.toDp() }
                } else {
                    84.dp
                }
                val bottomOverlayPad = when {
                    isWide -> LocalBottomOverlayPadding.current
                    imeVisible -> 0.dp
                    else -> measuredDockDp
                }
                val preferences = LocalVisualPreferences.current
                val recordLiveBackdrop = !isWide && liveBackdropSupported && !colors.isEditorial && !imeVisible &&
                    !preferences.reducedMotion && !preferences.opaque
                val contentLayer = if (recordLiveBackdrop) rememberGraphicsLayer() else null

                Box(
                    modifier = Modifier
                        .weight(1f).fillMaxHeight()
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
                                if (contentLayer != null) {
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
                            tabSaveableStateHolder.SaveableStateProvider(selectedTab.name) {
                                content(selectedTab)
                            }
                        }
                    }
                    if (!isWide && !imeVisible) {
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
                            entries = destinations,
                            selectedTab = selectedTab,
                            onSelectTab = onSelectTab,
                            backdropLayer = contentLayer,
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
    MainTab.COMPANION -> ReaderIcons.smartDisplay
    MainTab.CHAT -> ReaderIcons.forum
    MainTab.ME -> ReaderIcons.person
}

private fun MainTab.testTagName(): String = when (this) {
    MainTab.COMPANION -> "main_tab_companion"
    MainTab.CHAT -> "main_tab_chat"
    MainTab.ME -> "main_tab_me"
}

@Composable
private fun MainBottomNavigationBar(
    entries: List<MainDestination>,
    selectedTab: MainTab,
    onSelectTab: (MainTab) -> Unit,
    backdropLayer: GraphicsLayer?,
    backdropOriginInRoot: Offset,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    val selectedIndex = entries.indexOfFirst { it.tab == selectedTab }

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
                entries.getOrNull(idx)?.tab?.let(onSelectTab)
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
            val isSelected = tab.tab == selectedTab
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
    tab: MainDestination,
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
            .testTag(tab.tab.testTagName()),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center
    ) {
        Icon(
            imageVector = tab.icon,
            contentDescription = tab.label,
            tint = iconTint,
            modifier = Modifier.size(21.dp)
        )
        Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
        Text(
            text = tab.label,
            style = BiliScriptTheme.typography.segment(visuallyActive, compact = true),
            color = labelColor,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}

@Composable
private fun MainNavigationRail(
    destinations: List<MainDestination>,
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
            destinations.forEach { tab ->
                val isSelected = tab.tab == selectedTab
                MainTabNavItem(
                    tab = tab,
                    selected = isSelected,
                    onClick = { onSelectTab(tab.tab) },
                    modifier = Modifier.fillMaxWidth()
                )
            }
        }
    }
}

@Composable
private fun MainTabNavItem(
    tab: MainDestination,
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
            .testTag(tab.tab.testTagName()),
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
                imageVector = tab.icon,
                contentDescription = tab.label,
                tint = contentColor,
                modifier = Modifier.size(22.dp)
            )
        }
        Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
        Text(
            text = tab.label,
            style = BiliScriptTheme.typography.compactOption(selected),
            color = contentColor,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}
