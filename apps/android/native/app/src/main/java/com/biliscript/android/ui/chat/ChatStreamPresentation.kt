package com.biliscript.android.ui.chat

import android.icu.text.BreakIterator
import androidx.compose.animation.core.tween
import androidx.compose.foundation.gestures.animateScrollBy
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import com.biliscript.android.model.ActiveTaskItem
import com.biliscript.android.ui.theme.rememberBiliReducedMotionEnabled
import java.util.Locale
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch

@Stable
internal class ChatFollowState {
    var showJump by mutableStateOf(false)
        private set
    var hasNewContent by mutableStateOf(false)
        private set

    internal var snap = true
        private set

    fun resume() {
        snap = true
        jumpToBottom()
    }

    fun jumpToBottom() {
        showJump = false
        hasNewContent = false
    }

    internal fun reachedBottom() {
        snap = false
        jumpToBottom()
    }

    internal fun pause() {
        snap = false
        showJump = true
    }

    internal fun contentChanged() {
        hasNewContent = true
    }

    companion object {
        val Saver = listSaver<ChatFollowState, Boolean>(
            save = { listOf(it.showJump, it.hasNewContent) },
            restore = { (paused, hasNewContent) ->
                ChatFollowState().apply {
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
    stream: StateFlow<ActiveTaskItem?>?,
    activeTask: ActiveTaskItem?,
    readingOverview: Boolean
): ChatFollowState {
    val follow = rememberSaveable(listState, conversationKey, saver = ChatFollowState.Saver) { ChatFollowState() }
    var overviewPositioned by rememberSaveable(conversationKey, readingOverview) { mutableStateOf(false) }
    val reducedMotion = rememberBiliReducedMotionEnabled()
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

    LaunchedEffect(follow, reducedMotion, readingOverview) {
        if (readingOverview) {
            if (!overviewPositioned) {
                listState.scrollToItem(0)
                overviewPositioned = true
            }
            return@LaunchedEffect
        }
        var movement: Job? = null
        var index = listState.firstVisibleItemIndex
        var offset = listState.firstVisibleItemScrollOffset
        snapshotFlow {
            Triple(listState.layoutInfo, listState.isScrollInProgress, follow.showJump)
        }.collect { (layout, scrolling, paused) ->
            val newIndex = listState.firstVisibleItemIndex
            val newOffset = listState.firstVisibleItemScrollOffset
            val movedBack = newIndex < index || (newIndex == index && newOffset < offset)
            index = newIndex
            offset = newOffset
            if (layout.visibleItemsInfo.isEmpty()) return@collect
            when {
                !listState.canScrollForward -> follow.reachedBottom()
                movement?.isActive == true -> return@collect
                scrolling || movedBack -> follow.pause()
                !paused -> {
                    movement = launch { listState.reachChatEnd(follow.snap || reducedMotion) }
                }
            }
        }
    }
    return follow
}

private suspend fun LazyListState.reachChatEnd(snap: Boolean) {
    val end = layoutInfo.totalItemsCount - 1
    if (end < 0 || !canScrollForward) return
    if (layoutInfo.visibleItemsInfo.lastOrNull()?.index != end) {
        if (snap) scrollToItem(end) else animateScrollToItem(end)
    }
    // 最后一条消息可能比视口高，滚到它的起点后才能取得真实高度。
    val layout = layoutInfo
    val last = layout.visibleItemsInfo.lastOrNull() ?: return
    if (last.index != end) return
    val remaining = last.offset + last.size + layout.afterContentPadding - layout.viewportEndOffset
    if (remaining <= 0) return
    if (snap) scrollBy(remaining.toFloat()) else animateScrollBy(remaining.toFloat(), tween(120))
}

@Composable
internal fun rememberChatStreamText(requestId: String, text: String, isStreaming: Boolean): String {
    if (!isStreaming) return text
    if (rememberBiliReducedMotionEnabled()) return text.withoutTrailingHighSurrogate()
    val latest by rememberUpdatedState(text)
    var visible by remember(requestId) { mutableStateOf(text.withoutTrailingHighSurrogate()) }

    LaunchedEffect(requestId) {
        val boundaries = BreakIterator.getCharacterInstance(Locale.ROOT)
        snapshotFlow { latest }.collect { incoming ->
            if (!incoming.startsWith(visible)) {
                visible = incoming.withoutTrailingHighSurrogate()
                return@collect
            }
            var measured: String? = null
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
                if (measured !== target) {
                    boundaries.setText(target)
                    measured = target
                }
                val cut = boundaries.following(visible.length + step - 1)
                visible = target.substring(0, cut.coerceAtMost(end))
            }
        }
    }
    return if (text.startsWith(visible)) visible else text.withoutTrailingHighSurrogate()
}

private val String.completeEnd: Int
    get() = if (lastOrNull()?.isHighSurrogate() == true) lastIndex else length

private fun String.withoutTrailingHighSurrogate(): String = substring(0, completeEnd)
