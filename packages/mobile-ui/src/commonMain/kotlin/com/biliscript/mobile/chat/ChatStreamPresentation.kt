package com.biliscript.mobile.chat

import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.runtime.withFrameNanos
import com.biliscript.mobile.theme.LocalVisualPreferences
import kotlin.math.abs
import kotlin.time.TimeSource
import kotlinx.coroutines.flow.StateFlow

internal fun interface StreamBoundaries {
    fun following(text: String, offset: Int): Int
}

// 有字素边界服务时按帧拆分突发包，其他宿主按帧消费完整增量。
internal val LocalStreamBoundaries = staticCompositionLocalOf<() -> StreamBoundaries?> { { null } }

private val origin = TimeSource.Monotonic.markNow()
internal val LocalElapsedRealtime = staticCompositionLocalOf<() -> Long> { { origin.elapsedNow().inWholeMilliseconds } }

@Stable
internal class ChatFollowState(private val openingOverview: MutableState<Boolean>) {
    var showJump by mutableStateOf(false)
        private set
    var hasNewContent by mutableStateOf(false)
        private set

    fun resume() {
        jumpToBottom()
    }

    fun jumpToBottom() {
        openingOverview.value = false
        showJump = false
        hasNewContent = false
    }

    internal fun reachedBottom() {
        jumpToBottom()
    }

    internal fun pause() {
        showJump = true
    }

    internal fun contentChanged() {
        hasNewContent = true
    }

    companion object {
        fun saver(openingOverview: MutableState<Boolean>) = listSaver<ChatFollowState, Boolean>(
            save = { listOf(it.showJump, it.hasNewContent) },
            restore = { (paused, hasNewContent) ->
                ChatFollowState(openingOverview).apply {
                    if (paused) pause()
                    if (hasNewContent) contentChanged()
                }
            }
        )
    }
}

@Composable
internal fun rememberChatFollow(
    listState: LazyListState,
    conversationKey: String?,
    stream: StateFlow<ChatProgress?>?,
    activeTask: ChatProgress?,
    hasOverview: Boolean,
    empty: Boolean,
    overviewRequest: Long
): ChatFollowState = key(overviewRequest) {
    // 恢复已离开的页面时，rememberSaveable 不会核对保存前的 inputs。只有同一次请求才复用定位状态。
    val opening = rememberSaveable { mutableStateOf(overviewRequest != 0L) }
    val readingOverview = hasOverview && (opening.value || empty)
    val follow = rememberSaveable(listState, conversationKey, saver = ChatFollowState.saver(opening)) {
        ChatFollowState(opening)
    }
    var overviewPositioned by rememberSaveable(conversationKey, readingOverview) {
        mutableStateOf(false)
    }
    val currentTask by rememberUpdatedState(activeTask)

    LaunchedEffect(follow, stream) {
        var previous = stream?.value ?: currentTask
        (stream ?: snapshotFlow { currentTask }).collect { next ->
            val last = previous
            previous = next
            if (next == null || !follow.showJump) return@collect
            if (last == null || next.partialText != last.partialText ||
                next.partialThinking != last.partialThinking || next.partialToolSteps != last.partialToolSteps
            ) {
                follow.contentChanged()
            }
        }
    }

    LaunchedEffect(follow, readingOverview) {
        if (readingOverview) {
            if (!overviewPositioned) {
                listState.scrollToItem(0)
                overviewPositioned = true
            }
            return@LaunchedEffect
        }
        var index = listState.firstVisibleItemIndex
        var offset = listState.firstVisibleItemScrollOffset
        snapshotFlow {
            val layout = listState.layoutInfo
            val last = layout.visibleItemsInfo.lastOrNull()
            ChatFollowSignal(
                totalItems = layout.totalItemsCount,
                viewportEnd = layout.viewportEndOffset,
                lastIndex = last?.index ?: -1,
                lastBottom = last?.let { it.offset + it.size } ?: 0,
                scrolling = listState.isScrollInProgress,
                canScrollForward = listState.canScrollForward,
                paused = follow.showJump
            )
        }.collect { signal ->
            val newIndex = listState.firstVisibleItemIndex
            val newOffset = listState.firstVisibleItemScrollOffset
            val movedBack = newIndex < index || (newIndex == index && newOffset < offset)
            index = newIndex
            offset = newOffset
            if (signal.totalItems == 0 || listState.layoutInfo.visibleItemsInfo.isEmpty()) return@collect
            when {
                signal.scrolling || movedBack -> follow.pause()
                !signal.paused -> listState.alignChatEnd()
            }
            if (!listState.canScrollForward) follow.reachedBottom()
        }
    }
    follow
}

private data class ChatFollowSignal(
    val totalItems: Int,
    val viewportEnd: Int,
    val lastIndex: Int,
    val lastBottom: Int,
    val scrolling: Boolean,
    val canScrollForward: Boolean,
    val paused: Boolean
)

// 键盘逐帧改变视口高度时同步钉住末条底边，不能用挂起动画追赶（会吞掉动画期间的测量帧）。
private fun LazyListState.alignChatEnd() {
    val end = layoutInfo.totalItemsCount - 1
    if (end < 0) return
    if (layoutInfo.visibleItemsInfo.lastOrNull()?.index != end) {
        requestScrollToItem(end, 0)
        return
    }
    val last = layoutInfo.visibleItemsInfo.lastOrNull() ?: return
    val remaining = last.offset + last.size + layoutInfo.afterContentPadding - layoutInfo.viewportEndOffset
    if (abs(remaining) > 0.5f) dispatchRawDelta(remaining.toFloat())
}

@Composable
internal fun rememberChatStreamText(requestId: String, text: String, isStreaming: Boolean): String {
    if (!isStreaming) return text
    if (LocalVisualPreferences.current.reducedMotion) return text.withoutTrailingHighSurrogate()
    val createBoundaries = LocalStreamBoundaries.current
    val latest by rememberUpdatedState(text)
    var visible by remember(requestId) { mutableStateOf(text.withoutTrailingHighSurrogate()) }

    LaunchedEffect(requestId, createBoundaries) {
        val boundaries = createBoundaries()
        snapshotFlow { latest }.collect { incoming ->
            if (!incoming.startsWith(visible)) {
                visible = incoming.withoutTrailingHighSurrogate()
                return@collect
            }
            while (visible.length < latest.length) {
                withFrameNanos { }
                val target = latest
                if (!target.startsWith(visible)) {
                    visible = target.withoutTrailingHighSurrogate()
                    break
                }
                val end = target.completeEnd
                val pending = end - visible.length
                if (pending <= 0) break
                // 限制突发包积压，保持字素完整，避免把组合表情拆成多帧。
                val step = maxOf(2, (pending + 2) / 3, pending - 48)
                if (step >= pending) {
                    visible = target.substring(0, end)
                    break
                }
                val cut = boundaries?.following(target, visible.length + step - 1) ?: end
                visible = target.substring(0, cut.coerceAtMost(end))
            }
        }
    }
    return if (text.startsWith(visible)) visible else text.withoutTrailingHighSurrogate()
}

private val String.completeEnd: Int
    get() = if (lastOrNull()?.isHighSurrogate() == true) lastIndex else length

private fun String.withoutTrailingHighSurrogate(): String = substring(0, completeEnd)
