package com.biliscript.mobile.reader

import androidx.compose.runtime.Immutable

@Immutable
internal data class SubtitleQuoteDraft(
    val clipKey: String,
    val text: String,
    val startSec: Double,
    val endSec: Double,
    val cueIndices: List<Int> = emptyList()
) {
    val timeRangeLabel: String
        get() {
            val start = formatTimestampSeconds(startSec)
            val end = formatTimestampSeconds(endSec)
            return if (endSec > startSec + 0.5 && end != start) "$start - $end" else start
        }
}

internal fun <T : ReaderCue> buildSubtitleQuoteDraft(
    clipKey: String,
    selectedIndices: Collection<Int>,
    cues: List<T>,
    endTime: (T) -> Double
): SubtitleQuoteDraft? {
    val sorted = selectedIndices
        .asSequence()
        .distinct()
        .filter { it in cues.indices }
        .sorted()
        .toList()
    if (sorted.isEmpty()) return null
    val selectedCues = sorted.map { cues[it] }
    val primaryText = buildSelectedSubtitleCopyText(sorted, cues)
    if (primaryText.isEmpty()) return null
    val startSec = selectedCues.minOf { it.from }.coerceAtLeast(0.0)
    val endSec = selectedCues.maxOf { maxOf(endTime(it), it.from) }.coerceAtLeast(startSec)
    return SubtitleQuoteDraft(
        clipKey = clipKey,
        text = primaryText,
        startSec = startSec,
        endSec = endSec,
        cueIndices = sorted
    )
}

internal fun buildSelectedSubtitleCopyText(
    sortedIndices: List<Int>,
    cues: List<ReaderCue>
): String = sortedIndices.mapNotNull { index ->
    cues.getOrNull(index)?.content?.trim()?.takeIf { it.isNotEmpty() }
}.joinToString("\n")
