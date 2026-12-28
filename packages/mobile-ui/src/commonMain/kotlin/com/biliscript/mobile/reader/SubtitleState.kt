package com.biliscript.mobile.reader

import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.mapSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.SnapshotStateMap
import kotlinx.coroutines.launch

internal class ReaderJump(val index: Int, val toChat: Boolean = false)

// 当前位置为对话提供字幕上下文，与临时连选范围分开保存。
private val cuePositionsSaver = mapSaver<SnapshotStateMap<String, Int>>(
    save = { it.toMap() },
    restore = { saved ->
        mutableStateMapOf<String, Int>().apply {
            saved.forEach { (track, index) -> put(track, index as Int) }
        }
    }
)

@Composable
internal fun rememberCuePositions(clipKey: String) = rememberSaveable(clipKey, saver = cuePositionsSaver) {
    mutableStateMapOf<String, Int>()
}

internal class SubtitleSearch(
    val query: String,
    val matches: List<Int>,
    val cursor: Int,
    val move: (Int) -> Unit
) {
    val activeIndex: Int? get() = matches.getOrNull(cursor)
    val counter: String get() = if (matches.isEmpty()) "0/0" else "${cursor + 1}/${matches.size}"
    fun status(total: Int) = "${matches.size}/$total 条匹配"
}

@Composable
internal fun rememberSubtitleSearch(
    query: String,
    cues: List<ReaderCue>,
    list: LazyListState,
    clipKey: String,
    trackId: String?,
    translated: Boolean,
    leadingItems: Int
): SubtitleSearch {
    val term = query.trim()
    val matches = remember(cues, term) {
        if (term.isEmpty()) emptyList()
        else cues.indices.filter { cues[it].content.contains(term, ignoreCase = true) }
    }
    var cursor by rememberSaveable(clipKey, trackId, translated, term, leadingItems) { mutableIntStateOf(0) }
    var located by rememberSaveable(clipKey, trackId, translated, term, leadingItems) { mutableStateOf(false) }
    val position = cursor.coerceIn(0, matches.lastIndex.coerceAtLeast(0))
    LaunchedEffect(clipKey, trackId, translated, term, leadingItems, matches) {
        if (!located && matches.isNotEmpty()) {
            list.animateScrollToItem(leadingItems + matches.first())
            located = true
        }
    }
    val scope = rememberCoroutineScope()
    return remember(term, matches, position, list, clipKey, trackId, translated, leadingItems) {
        SubtitleSearch(term, matches, position) { step ->
            if (matches.isNotEmpty()) {
                val next = (position + step).mod(matches.size)
                cursor = next
                scope.launch { list.animateScrollToItem(leadingItems + matches[next]) }
            }
        }
    }
}

@Stable
internal class SubtitleSelection(
    selected: Set<Int> = emptySet(),
    anchor: Int? = null,
    multiple: Boolean = false
) {
    var indices by mutableStateOf(selected)
        private set
    private var anchor by mutableStateOf(anchor)
    var multiple by mutableStateOf(multiple)
        private set

    fun clear() {
        indices = emptySet()
        anchor = null
        multiple = false
    }

    fun retain(size: Int) {
        if (indices.all { it in 0 until size }) return
        indices = indices.filterTo(mutableSetOf()) { it in 0 until size }
        if (indices.isEmpty()) clear()
    }

    fun extend(index: Int) {
        multiple = true
        anchor = index
        indices = indices + index
    }

    fun select(index: Int): Boolean {
        val (next, nextAnchor, nextMulti) = applyNextSelectionStep(indices, anchor, multiple, index)
        val changed = next != indices
        indices = next
        anchor = nextAnchor
        multiple = nextMulti
        return changed
    }

    companion object {
        val Saver = listSaver<SubtitleSelection, Any>(
            save = { listOf(it.indices.toIntArray(), it.anchor ?: -1, it.multiple) },
            restore = { SubtitleSelection((it[0] as IntArray).toSet(), (it[1] as Int).takeIf { it >= 0 }, it[2] as Boolean) }
        )
    }
}

@Composable
internal fun rememberSubtitleSelection(clipKey: String, trackId: String?, translated: Boolean, size: Int): SubtitleSelection {
    val selection = rememberSaveable(clipKey, trackId, translated, saver = SubtitleSelection.Saver) { SubtitleSelection() }
    LaunchedEffect(selection, size) { selection.retain(size) }
    return selection
}

private fun applyNextSelectionStep(
    currentSelection: Set<Int>,
    anchorIndex: Int?,
    multiSelectMode: Boolean,
    tappedIndex: Int
): Triple<Set<Int>, Int?, Boolean> {
    if (!multiSelectMode) {
        return if (currentSelection.size == 1 && tappedIndex in currentSelection) {
            Triple(emptySet(), null, false)
        } else {
            Triple(setOf(tappedIndex), tappedIndex, false)
        }
    }
    if (tappedIndex in currentSelection) {
        val next = currentSelection - tappedIndex
        return if (next.isEmpty()) {
            Triple(emptySet(), null, false)
        } else {
            Triple(next, anchorIndex?.takeIf { it in next } ?: next.min(), true)
        }
    }
    val start = minOf(anchorIndex ?: tappedIndex, currentSelection.minOrNull() ?: tappedIndex, tappedIndex)
    val end = maxOf(anchorIndex ?: tappedIndex, currentSelection.maxOrNull() ?: tappedIndex, tappedIndex)
    val rangeSet = (start..end).toSet()
    return Triple(rangeSet, anchorIndex ?: tappedIndex, true)
}
