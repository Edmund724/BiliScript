package com.biliscript.mobile.reader

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.absolutePadding
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.chat.ConversationHistoryButton
import com.biliscript.mobile.theme.BiliPrimaryButton
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliScriptTouchMin
import com.biliscript.mobile.theme.BiliSegmentOption
import com.biliscript.mobile.theme.BiliSegmentedControl
import com.biliscript.mobile.theme.BiliSurfaceCard
import com.biliscript.mobile.theme.BiliTouchIconButton
import com.biliscript.mobile.theme.LocalBiliScriptColors
import com.biliscript.mobile.theme.LocalPageGutter
import com.biliscript.mobile.theme.ReaderIcons
import com.biliscript.mobile.theme.biliCanvasMist

internal const val WIDE_SCREEN_MIN_WIDTH_DP = 600
internal const val ULTRA_SHORT_MAX_HEIGHT_DP = 420
internal const val READER_TAB_SUBTITLES = "subtitles"
internal const val READER_TAB_CHAT = "chat"
internal const val WIDE_SPLIT_DEFAULT = 0.5f
internal const val WIDE_SPLIT_MIN = 0.30f
internal const val WIDE_SPLIT_MAX = 0.70f

internal val LocalCompactVideoReader = staticCompositionLocalOf { false }

internal fun readerTabs(companionLabel: String) = listOf(
    BiliSegmentOption(READER_TAB_CHAT, companionLabel, "chat-tab"),
    BiliSegmentOption(READER_TAB_SUBTITLES, "字幕", "reader-tab")
)

internal val videoTabs = readerTabs("对话")

@Composable
internal fun ReaderWorkspace(
    clipKey: String?,
    selectedTab: String,
    loadingVideo: Boolean = false,
    loadError: String? = null,
    onRetryLoad: () -> Unit,
    modifier: Modifier = Modifier,
    playerError: String? = null,
    shareFocusChatMode: Boolean = false,
    verticalFold: IntRect? = null,
    bottomOverlayPadding: Dp = 0.dp,
    contentInsets: Modifier = Modifier,
    dividerModifier: Modifier = Modifier,
    initialSplitFraction: Float = WIDE_SPLIT_DEFAULT,
    onSplitFractionChange: (Float) -> Unit = {},
    header: @Composable (wide: Boolean, availableWidth: Dp) -> Unit,
    subtitlesContent: @Composable () -> Unit,
    chatContent: @Composable () -> Unit,
    overlay: @Composable () -> Unit = {}
) {
    val colors = BiliScriptTheme.colors
    val density = LocalDensity.current
    var foldStart by remember(verticalFold) { mutableStateOf(Dp.Unspecified) }
    var splitFraction by rememberSaveable {
        mutableFloatStateOf(initialSplitFraction.coerceIn(WIDE_SPLIT_MIN, WIDE_SPLIT_MAX))
    }

    Surface(
        modifier = modifier
            .fillMaxSize()
            .testTag("reader_screen"),
        color = colors.canvas
    ) {
        BoxWithConstraints(
            Modifier.fillMaxSize().then(
                if (verticalFold == null) Modifier else Modifier.onGloballyPositioned { coordinates ->
                    val local = coordinates.windowToLocal(Offset(verticalFold.left.toFloat(), verticalFold.top.toFloat()))
                    foldStart = with(density) { local.x.toDp() }
                }
            )
        ) {
            val foldWidth = with(density) { (verticalFold?.width ?: 0).toDp() }
            val intersects = verticalFold != null && foldStart.value.isFinite() && foldStart > 0.dp && foldStart < maxWidth
            val trailing = maxWidth - foldStart - foldWidth
            val span = intersects && foldStart >= MinReaderPane && trailing >= MinReaderPane
            val useSingleSide = intersects && !span
            val leftInset = if (useSingleSide && trailing >= foldStart) foldStart + foldWidth else 0.dp
            val rightInset = if (useSingleSide && trailing < foldStart) maxWidth - foldStart else 0.dp
            val availableWidth = maxWidth - leftInset - rightInset
            val availableHeight = maxHeight
            val isWide = span || availableWidth >= WIDE_SCREEN_MIN_WIDTH_DP.dp
            val compactReader = !isWide && !shareFocusChatMode
            val whiteCanvas = compactReader && !colors.isDark && !colors.isEditorial
            val readerColors = remember(colors, whiteCanvas) {
                if (whiteCanvas) colors.copy(canvas = colors.card, surface2 = colors.canvas) else colors
            }
            val isUltraShort = !isWide && availableHeight < ULTRA_SHORT_MAX_HEIGHT_DP.dp
            Column(
                modifier = Modifier.fillMaxSize()
                    .then(if (whiteCanvas) Modifier.background(readerColors.canvas) else Modifier.biliCanvasMist())
                    .absolutePadding(left = leftInset, right = rightInset)
            ) {
                header(isWide, availableWidth)

                if (!playerError.isNullOrBlank()) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(colors.warnSoft)
                            .padding(horizontal = BiliScriptTheme.pageGutter, vertical = BiliScriptSpacing.detail)
                            .testTag("reader_player_error")
                    ) {
                        Text(
                            text = playerError,
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.warn
                        )
                    }
                }

                Box(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth()
                        .then(contentInsets)
                ) {
                    when {
                        loadingVideo && clipKey == null -> {
                            Box(
                                modifier = Modifier.fillMaxSize(),
                                contentAlignment = Alignment.Center
                            ) {
                                Column(
                                    horizontalAlignment = Alignment.CenterHorizontally,
                                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
                                ) {
                                    CircularProgressIndicator(
                                        modifier = Modifier.size(24.dp),
                                        strokeWidth = 2.dp,
                                        color = colors.accent
                                    )
                                    Text(
                                        text = "正在加载视频信息...",
                                        style = MaterialTheme.typography.bodyMedium,
                                        color = colors.textSecondary
                                    )
                                }
                            }
                        }
                        loadError != null && clipKey == null -> {
                            Box(
                                modifier = Modifier
                                    .fillMaxSize()
                                    .padding(bottom = bottomOverlayPadding)
                                    .padding(BiliScriptTheme.pageGutter),
                                contentAlignment = Alignment.Center
                            ) {
                                BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                                    Text(
                                        text = loadError,
                                        style = MaterialTheme.typography.bodyMedium,
                                        color = colors.warn
                                    )
                                    Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
                                    BiliPrimaryButton(
                                        text = "重新加载",
                                        onClick = onRetryLoad
                                    )
                                }
                            }
                        }
                        clipKey != null -> key(clipKey) {
                            CompositionLocalProvider(
                                LocalBiliScriptColors provides readerColors,
                                LocalCompactVideoReader provides compactReader
                            ) {
                                ReaderPanes(
                                    wide = isWide,
                                    short = isUltraShort,
                                    selected = selectedTab,
                                    dividerModifier = dividerModifier,
                                    hinge = if (span) foldStart to foldWidth else null,
                                    splitFraction = splitFraction,
                                    onSplitFractionChange = { next ->
                                        splitFraction = next
                                        onSplitFractionChange(next)
                                    },
                                    subtitlesContent = subtitlesContent,
                                    chatContent = chatContent
                                )
                            }
                        }
                    }
                }
            }
            overlay()
        }
    }
}

@Composable
internal fun VideoReaderHeader(
    wide: Boolean,
    selected: String,
    enabled: Boolean,
    onSelectTab: (String) -> Unit,
    onOpenHistory: (() -> Unit)?,
    onOpenVideo: (() -> Unit)?,
    modifier: Modifier = Modifier,
    tabs: List<BiliSegmentOption<String>> = videoTabs,
    onBack: (() -> Unit)? = null,
    fallbackLeading: @Composable () -> Unit = {},
    trackLabel: String = "字幕轨",
    trackAction: @Composable () -> Unit = {},
    wideToolbar: @Composable (leading: @Composable () -> Unit, source: @Composable () -> Unit) -> Unit
) {
    val leading: @Composable () -> Unit = {
        if (onBack != null) {
            BiliTouchIconButton(
                onClick = onBack, contentDescription = "返回", modifier = Modifier.testTag("reader-back")
            ) { Icon(ReaderIcons.arrowBack, contentDescription = null) }
        } else if (!wide && onOpenHistory == null) {
            Box(Modifier.padding(start = BiliScriptSpacing.related)) { fallbackLeading() }
        }
        if (onOpenHistory != null) ConversationHistoryButton(onOpenHistory)
    }
    val source: @Composable (Boolean) -> Unit = { showLabel ->
        if (onOpenVideo != null) OpenVideoLink(enabled, showLabel, onOpenVideo) else trackAction()
    }
    if (wide) {
        Box(modifier.fillMaxWidth().testTag("reader_top_bar")) {
            wideToolbar(leading) { source(true) }
        }
        return
    }
    VideoReaderTopBar(
        selected = selected,
        enabled = enabled,
        onSelectTab = onSelectTab,
        tabs = tabs,
        leading = { Row(verticalAlignment = Alignment.CenterVertically) { leading() } },
        leadingWidth = if (onOpenHistory != null && onBack != null) BiliScriptTouchMin * 2 else BiliScriptTouchMin,
        trailing = source,
        trailingLabel = if (onOpenVideo != null) "去 B 站" else trackLabel,
        modifier = modifier
    )
}

@Composable
private fun OpenVideoLink(enabled: Boolean, showLabel: Boolean, onClick: () -> Unit) {
    val colors = BiliScriptTheme.colors
    val tint = if (enabled) colors.textSecondary else colors.textFaint
    Row(
        modifier = Modifier
            .clip(CircleShape)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .semantics { contentDescription = "去 B 站看原视频" }
            .testTag("reader_open_bilibili_button")
            .heightIn(min = BiliScriptTouchMin)
            .then(if (showLabel) Modifier else Modifier.width(BiliScriptTouchMin)),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.Center
    ) {
        if (showLabel) Text("去 B 站", style = MaterialTheme.typography.labelLarge, color = tint, maxLines = 1)
        Icon(ReaderIcons.northEast, null, Modifier.size(if (showLabel) 18.dp else 24.dp), tint)
    }
}

@Composable
private fun VideoReaderTopBar(
    selected: String,
    enabled: Boolean,
    leading: @Composable () -> Unit,
    onSelectTab: (String) -> Unit,
    trailing: @Composable (showLabel: Boolean) -> Unit,
    trailingLabel: String,
    modifier: Modifier,
    tabs: List<BiliSegmentOption<String>>,
    leadingWidth: Dp
) {
    BoxWithConstraints(
        modifier.fillMaxWidth()
            .padding(horizontal = BiliScriptSpacing.related)
            .testTag("reader_top_bar")
    ) {
        val textWidth = rememberTextMeasurer().measure(trailingLabel, MaterialTheme.typography.labelLarge).size.width
        val linkWidth = with(LocalDensity.current) { textWidth.toDp() } + 18.dp + BiliScriptSpacing.related
        val minTabsWidth = BiliScriptTouchMin * 2 + BiliScriptSpacing.item
        val showLabel = maxWidth >= linkWidth * 2 + minTabsWidth
        val side = maxOf(leadingWidth, if (showLabel) linkWidth else BiliScriptTouchMin)
        val tabsWidth = (maxWidth - side * 2).coerceIn(0.dp, 168.dp)
        Row(
            Modifier.fillMaxWidth().padding(vertical = BiliScriptSpacing.detail),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Box(Modifier.weight(1f)) { leading() }
            ReaderSegments(
                options = tabs,
                selected = selected,
                onSelect = onSelectTab,
                enabled = enabled,
                role = Role.Tab,
                modifier = Modifier.width(tabsWidth).testTag("reader_video_tabs")
            )
            Box(Modifier.weight(1f), contentAlignment = Alignment.CenterEnd) {
                trailing(showLabel)
            }
        }
    }
}

@Composable
internal fun <T> ReaderSegments(
    options: List<BiliSegmentOption<T>>,
    selected: T,
    onSelect: (T) -> Unit,
    enabled: Boolean,
    role: Role,
    modifier: Modifier
) {
    val colors = BiliScriptTheme.colors
    val light = !colors.isEditorial && !colors.isDark
    val track = colors.surface2
    BiliSegmentedControl(
        options = options,
        selected = selected,
        onSelect = onSelect,
        enabled = enabled,
        role = role,
        modifier = modifier.background(track, CircleShape),
        backdropColor = track,
        indicatorColor = if (light) colors.card else colors.accentSoft
    )
}

private val MinReaderPane = 272.dp

@Composable
private fun ReaderPanes(
    wide: Boolean,
    short: Boolean,
    selected: String,
    dividerModifier: Modifier,
    hinge: Pair<Dp, Dp>?,
    splitFraction: Float,
    onSplitFractionChange: (Float) -> Unit,
    subtitlesContent: @Composable () -> Unit,
    chatContent: @Composable () -> Unit
) {
    val panels = rememberSaveableStateHolder()
    val layoutTag = when {
        wide -> "reader_wide_layout"
        short -> "reader_compact_content"
        else -> "reader_standard_layout"
    }
    BoxWithConstraints(Modifier.fillMaxSize().testTag(layoutTag)) {
        val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
        val gap = hinge?.second ?: if (wide) BiliScriptTouchMin else 0.dp
        val panesWidth = maxWidth - gap
        val range = (MinReaderPane / panesWidth).coerceIn(WIDE_SPLIT_MIN, 0.5f)
        val limits = range..(1f - range)
        val fraction = splitFraction.coerceIn(limits)
        val subtitleWidth = when {
            !wide -> maxWidth
            hinge == null -> panesWidth * fraction
            rtl -> panesWidth - hinge.first
            else -> hinge.first
        }
        val chatWidth = if (wide) panesWidth - subtitleWidth else maxWidth
        Row(Modifier.fillMaxSize()) {
            if (wide || selected == READER_TAB_SUBTITLES) {
                Box(Modifier.width(subtitleWidth).fillMaxHeight().then(
                    if (wide) Modifier.testTag("reader_wide_left_pane") else Modifier
                )) {
                    CompositionLocalProvider(LocalPageGutter provides BiliScriptSpacing.gutterFor(subtitleWidth)) {
                        panels.SaveableStateProvider(READER_TAB_SUBTITLES, subtitlesContent)
                    }
                }
            }
            if (hinge != null) {
                Spacer(Modifier.width(gap))
            } else if (wide) {
                ReaderDivider(panesWidth, fraction, limits, rtl, dividerModifier, onSplitFractionChange)
            }
            if (wide || selected == READER_TAB_CHAT) {
                Box(Modifier.weight(1f).fillMaxHeight().then(
                    if (wide) Modifier.testTag("reader_wide_right_pane") else Modifier
                )) {
                    CompositionLocalProvider(LocalPageGutter provides BiliScriptSpacing.gutterFor(chatWidth)) {
                        panels.SaveableStateProvider(READER_TAB_CHAT, chatContent)
                    }
                }
            }
        }
    }
}

@Composable
private fun ReaderDivider(
    panesWidth: Dp,
    fraction: Float,
    limits: ClosedFloatingPointRange<Float>,
    rtl: Boolean,
    modifier: Modifier,
    onChange: (Float) -> Unit
) {
    val colors = BiliScriptTheme.colors
    val widthPx = with(LocalDensity.current) { panesWidth.toPx() }
    val direction = if (rtl) -1f else 1f
    val currentFraction by rememberUpdatedState(fraction)
    val haptic = LocalHapticFeedback.current
    val currentChange by rememberUpdatedState(onChange)
    var focused by remember { mutableStateOf(false) }

    Box(
        Modifier.width(BiliScriptTouchMin).fillMaxHeight()
            .then(modifier)
            .pointerInput(widthPx, direction) {
                var live = currentFraction
                detectHorizontalDragGestures(
                    onDragStart = { live = currentFraction },
                    onHorizontalDrag = { change, amount ->
                        change.consume()
                        val next = (live + direction * amount / widthPx).coerceIn(limits)
                        if (next == live) return@detectHorizontalDragGestures
                        if (next == limits.start || next == limits.endInclusive) {
                            haptic.performHapticFeedback(HapticFeedbackType.SegmentTick)
                        }
                        live = next
                        currentChange(live)
                    }
                )
            }
            .onKeyEvent { event ->
                if (event.type != KeyEventType.KeyDown) return@onKeyEvent false
                val next = when (event.key) {
                    Key.DirectionLeft -> fraction - direction * 0.05f
                    Key.DirectionRight -> fraction + direction * 0.05f
                    else -> return@onKeyEvent false
                }
                onChange(next.coerceIn(limits))
                true
            }
            .onFocusChanged { focused = it.isFocused }
            .focusable()
            .semantics {
                contentDescription = "调整左右分栏比例"
                stateDescription = "${(fraction * 100).toInt()}%"
                progressBarRangeInfo = ProgressBarRangeInfo(fraction, limits)
                setProgress { next ->
                    val value = next.coerceIn(limits)
                    if (value != fraction) onChange(value)
                    value != fraction
                }
            }
            .testTag("reader_pane_divider"),
        contentAlignment = Alignment.Center
    ) {
        Box(Modifier.width(1.dp).fillMaxHeight().background(if (focused) colors.accent else colors.border))
        Box(Modifier.width(4.dp).height(32.dp).clip(CircleShape)
            .background(if (focused) colors.accent else colors.textFaint.copy(alpha = 0.45f)))
    }
}
