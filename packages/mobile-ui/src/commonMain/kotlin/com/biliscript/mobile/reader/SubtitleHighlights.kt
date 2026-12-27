package com.biliscript.mobile.reader

import androidx.compose.runtime.Immutable
import kotlin.math.abs
import kotlin.math.floor

@Immutable
internal data class HighlightItem(
    val id: String,
    val text: String,
    val from: Double? = null,
    val source: String = "subtitle",
    val subtitleIndex: Int? = null,
    val createdAt: Long = 0L
)

private const val HIGHLIGHT_WINDOW_SECONDS = 1.5

internal fun indexSubtitleHighlights(
    highlights: List<HighlightItem>,
    cues: List<ReaderCue>
): Map<Int, HighlightItem> {
    if (cues.isEmpty() || highlights.none { it.source == "subtitle" }) return emptyMap()
    fun bucket(from: Double) = floor(from / HIGHLIGHT_WINDOW_SECONDS).toLong()

    val byTime = cues.indices.groupBy { bucket(cues[it].from) }
    val matches = mutableMapOf<Int, HighlightItem>()
    for (item in highlights) {
        if (item.source != "subtitle") continue
        val primary = item.text.lineSequence().first().trim()
        val from = item.from
        fun match(index: Int) {
            if (index in matches) return
            val cue = cues.getOrNull(index) ?: return
            val sameIndex = index == item.subtitleIndex
            val near = from != null && abs(cue.from - from) < HIGHLIGHT_WINDOW_SECONDS
            if (!sameIndex && !near) return
            val text = cue.content.trim()
            val textMatches = primary.isNotEmpty() && text.isNotEmpty() &&
                (primary.contains(text) || text.contains(primary))
            if ((sameIndex && near) || textMatches) matches[index] = item
        }

        // Re-segmentation can move a matching line away from its saved index.
        item.subtitleIndex?.let(::match)
        if (from == null || primary.isEmpty()) continue
        val center = bucket(from)
        for (key in center - 1..center + 1) byTime[key]?.forEach(::match)
    }
    return matches
}

internal fun toggleSubtitleHighlights(
    existing: List<HighlightItem>,
    selectedIndices: List<Int>,
    cues: List<ReaderCue>,
    matchedByIndex: Map<Int, HighlightItem>,
    nowMillis: Long
): Pair<List<HighlightItem>, Boolean> {
    val sorted = selectedIndices.filter { it in cues.indices }
    if (sorted.isEmpty()) return existing to false
    if (sorted.all { it in matchedByIndex }) {
        val removeIds = sorted.map { matchedByIndex.getValue(it).id }.toSet()
        return existing.filterNot { it.id in removeIds } to false
    }
    val additions = buildList {
        sorted.forEachIndexed { offset, idx ->
            if (matchedByIndex[idx] != null) return@forEachIndexed
            val cue = cues[idx]
            val text = cue.content.trim()
            if (text.isEmpty()) return@forEachIndexed
            add(
                HighlightItem(
                    id = "sub-${nowMillis}-${idx}-${offset}",
                    text = text,
                    from = cue.from,
                    source = "subtitle",
                    subtitleIndex = idx,
                    createdAt = nowMillis + offset
                )
            )
        }
    }
    return (existing + additions) to true
}
