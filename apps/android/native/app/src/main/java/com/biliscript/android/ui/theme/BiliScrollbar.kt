package com.biliscript.android.ui.theme

import android.hardware.input.InputManager
import android.view.InputDevice
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.MutatePriority
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.gestures.ScrollableState
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyLayoutScrollScope
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyGridScope
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.foundation.lazy.grid.LazyLayoutScrollScope as LazyGridScrollScope
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.input.pointer.AwaitPointerEventScope
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerEventType
import androidx.compose.ui.input.pointer.PointerType
import androidx.compose.ui.input.pointer.isPrimaryPressed
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.theme.BiliScriptSpacing
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch

private val ThumbMinLength = 24.dp
private val ThumbWidth = 4.dp
private val ExpandedThumbWidth = 8.dp
private val HoverDistance = 12.dp

internal val LocalMouseConnected = compositionLocalOf { false }

@Composable
internal fun rememberMouseConnected(): Boolean {
    val manager = LocalContext.current.getSystemService(InputManager::class.java)
    var connected by remember(manager) { mutableStateOf(false) }
    DisposableEffect(manager) {
        fun refresh() {
            connected = manager?.inputDeviceIds?.any { id ->
                val device = manager.getInputDevice(id)
                device != null && device.isExternal && !device.isVirtual && device.supportsSource(InputDevice.SOURCE_MOUSE)
            } == true
        }
        val listener = object : InputManager.InputDeviceListener {
            override fun onInputDeviceAdded(deviceId: Int) = refresh()
            override fun onInputDeviceRemoved(deviceId: Int) = refresh()
            override fun onInputDeviceChanged(deviceId: Int) = refresh()
        }
        manager?.registerInputDeviceListener(listener, null)
        refresh()
        onDispose { manager?.unregisterInputDeviceListener(listener) }
    }
    return connected
}

@Composable
internal fun BiliLazyColumn(
    modifier: Modifier = Modifier,
    state: LazyListState = rememberLazyListState(),
    contentPadding: PaddingValues = PaddingValues(0.dp),
    verticalArrangement: Arrangement.Vertical = Arrangement.Top,
    compact: Boolean = false,
    content: LazyListScope.() -> Unit
) {
    LazyColumn(
        modifier = modifier.biliScrollbar(state, compact = compact),
        state = state,
        contentPadding = contentPadding,
        verticalArrangement = verticalArrangement,
        content = content
    )
}

@Composable
internal fun BiliLazyVerticalGrid(
    minCellWidth: Dp,
    state: LazyGridState,
    modifier: Modifier,
    contentPadding: PaddingValues,
    content: LazyGridScope.() -> Unit
) {
    LazyVerticalGrid(
        columns = GridCells.Adaptive(minCellWidth),
        modifier = modifier.biliScrollbar(state),
        state = state,
        contentPadding = contentPadding,
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item),
        content = content
    )
}

internal fun LazyGridScope.fullWidthItem(key: String, content: @Composable () -> Unit) {
    item(key = key, span = { GridItemSpan(maxLineSpan) }) { content() }
}

@Composable
internal fun Modifier.biliVerticalScroll(
    state: ScrollState = rememberScrollState(),
    compact: Boolean = false
): Modifier = biliScrollbar(state, compact = compact).verticalScroll(state)

@Composable
internal fun Modifier.biliHorizontalScroll(
    state: ScrollState = rememberScrollState()
): Modifier = biliScrollbar(state, horizontal = true).horizontalScroll(state)

private data class Thumb(val start: Float, val length: Float, val travel: Float)

private fun ScrollableState.thumb(track: Float, minimum: Float, compact: Boolean): Thumb? {
    if (track <= 0f || (!canScrollBackward && !canScrollForward)) return null
    val indicator = scrollIndicatorState ?: return null
    val content = indicator.contentSize
    val viewport = indicator.viewportSize
    if (viewport <= 0 || content == Int.MAX_VALUE || content <= 0) return null
    val maxLength = if (compact) track / 2 else track - minimum.coerceAtMost(track / 2)
    val length = (track * viewport / content).coerceIn(minOf(minimum, maxLength), maxLength)
    val travel = track - length
    val progress = when {
        !canScrollBackward -> 0f
        !canScrollForward -> 1f
        else -> (indicator.scrollOffset.toFloat() / (content - viewport).coerceAtLeast(1)).coerceIn(0f, 1f)
    }
    return Thumb(travel * progress, length, travel)
}

private suspend fun ScrollableState.dragThumb(positions: Channel<Float>) {
    val indicator = scrollIndicatorState ?: return
    scroll(MutatePriority.UserInput) {
        val lazy = when (val state = this@dragThumb) {
            is LazyListState -> LazyLayoutScrollScope(state, this)
            is LazyGridState -> LazyGridScrollScope(state, this)
            else -> null
        }
        for (fraction in positions) {
            val range = (indicator.contentSize - indicator.viewportSize).coerceAtLeast(0)
            // 懒列表按已测条目估算总高度，两端须按真实边界定位。
            when {
                lazy != null && lazy.itemCount > 0 && fraction == 0f -> lazy.snapToItem(0, 0)
                lazy != null && lazy.itemCount > 0 && fraction == 1f -> {
                    lazy.snapToItem(lazy.itemCount - 1, 0)
                    scrollBy(indicator.contentSize.toFloat())
                }
                else -> scrollBy(range * fraction - indicator.scrollOffset)
            }
        }
    }
}

private class ScrollbarPointer(
    private val state: ScrollableState,
    private val horizontal: Boolean,
    private val rtl: Boolean,
    private val compact: Boolean
) {
    var near by mutableStateOf(false)
        private set
    var dragging by mutableStateOf(false)
        private set
    var visibleBottom by mutableFloatStateOf(Float.POSITIVE_INFINITY)

    suspend fun AwaitPointerEventScope.listen(scope: CoroutineScope) {
        val hit = HoverDistance.toPx()
        val minimum = ThumbMinLength.toPx()
        fun nearEdge(p: Offset): Boolean = when {
            horizontal -> minOf(size.height.toFloat(), visibleBottom) - p.y
            rtl -> p.x
            else -> size.width - p.x
        } in 0f..hit
        fun axis(p: Offset): Float = when {
            !horizontal -> p.y
            rtl -> size.width - p.x
            else -> p.x
        }
        try {
            while (true) {
                val event = awaitPointerEvent(PointerEventPass.Initial)
                val change = event.changes.firstOrNull { it.type == PointerType.Mouse } ?: continue
                near = event.type != PointerEventType.Exit && nearEdge(change.position)
                if (!near || change.isConsumed || event.type != PointerEventType.Press) continue
                if (!event.buttons.isPrimaryPressed) continue
                val track = if (horizontal) size.width else size.height
                val thumb = state.thumb(track.toFloat(), minimum, compact) ?: continue
                val grab = axis(change.position) - thumb.start
                if (grab !in 0f..thumb.length) continue

                change.consume()
                dragging = true
                val positions = Channel<Float>(Channel.CONFLATED)
                scope.launch { state.dragThumb(positions) }
                try {
                    while (true) {
                        val move = awaitPointerEvent(PointerEventPass.Initial)
                            .changes.firstOrNull { it.id == change.id } ?: break
                        move.consume()
                        near = nearEdge(move.position)
                        if (!move.pressed) break
                        positions.trySend(((axis(move.position) - grab) / thumb.travel).coerceIn(0f, 1f))
                    }
                } finally {
                    positions.close()
                    dragging = false
                }
            }
        } finally {
            near = false
        }
    }
}

@Composable
private fun Modifier.biliScrollbar(
    state: ScrollableState,
    horizontal: Boolean = false,
    compact: Boolean = false
): Modifier {
    val colors = BiliScriptTheme.colors
    val mouse = LocalMouseConnected.current
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    val highContrast = rememberBiliHighContrastEnabled()
    val opacity = remember(state) { Animatable(0f) }
    val pointer = remember(state, horizontal, rtl, compact) {
        ScrollbarPointer(state, horizontal, rtl, compact)
    }

    if (!mouse) LaunchedEffect(state) {
        snapshotFlow { state.isScrollInProgress }.collectLatest { scrolling ->
            if (scrolling) {
                opacity.snapTo(1f)
            } else if (opacity.value > 0f) {
                delay(800)
                opacity.animateTo(0f, tween(150))
            }
        }
    }

    val viewport = if (horizontal) onGloballyPositioned { coordinates ->
        pointer.visibleBottom = coordinates.boundsInRoot().bottom - coordinates.positionInRoot().y
    } else this

    return viewport.pointerInput(pointer, mouse) {
        coroutineScope {
            awaitPointerEventScope { with(pointer) { listen(this@coroutineScope) } }
        }
    }.drawWithContent {
        drawContent()
        val expanded = pointer.near || pointer.dragging
        val alpha = if (mouse || expanded) 1f else opacity.value
        if (alpha <= 0f) return@drawWithContent
        val track = if (horizontal) size.width else size.height
        val thumb = state.thumb(track, ThumbMinLength.toPx(), compact) ?: return@drawWithContent
        val width = (if (expanded) ExpandedThumbWidth else ThumbWidth).toPx()
        val edge = when {
            horizontal -> minOf(size.height, pointer.visibleBottom) - width
            rtl -> 0f
            else -> size.width - width
        }
        val start = if (horizontal && rtl) thumb.travel - thumb.start else thumb.start
        val radius = CornerRadius(width / 2)
        if (expanded) drawRoundRect(
            color = colors.border,
            topLeft = if (horizontal) Offset(0f, edge) else Offset(edge, 0f),
            size = if (horizontal) Size(track, width) else Size(width, track),
            cornerRadius = radius
        )
        val color = when {
            highContrast || pointer.dragging -> colors.textPrimary
            pointer.near -> colors.textSecondary
            else -> colors.textFaint.copy(alpha = 0.55f)
        }
        drawRoundRect(
            color = color,
            topLeft = if (horizontal) Offset(start, edge) else Offset(edge, start),
            size = if (horizontal) Size(thumb.length, width) else Size(width, thumb.length),
            alpha = alpha,
            cornerRadius = radius
        )
    }
}
