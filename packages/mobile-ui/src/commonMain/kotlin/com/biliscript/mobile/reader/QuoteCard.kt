package com.biliscript.mobile.reader

import androidx.compose.runtime.Immutable
import com.biliscript.mobile.theme.ReaderPalette

internal const val QUOTE_CARD_EXPORT_WIDTH_PX: Int = 1200

@Immutable
internal data class QuoteCardSpec(
    val videoTitle: String,
    val author: String = "",
    val timestampLabel: String = "",
    val lines: List<String>,
    val palette: ReaderPalette = ReaderPalette.FLYME,
    val isDark: Boolean = false
)

@Immutable
internal data class SelectedQuoteCard(val spec: QuoteCardSpec, val startSec: Double)

internal fun <T : ReaderCue> buildQuoteCard(
    videoTitle: String,
    author: String,
    palette: ReaderPalette,
    isDark: Boolean,
    selectedIndices: Collection<Int>,
    cues: List<T>,
    endTime: (T) -> Double
): SelectedQuoteCard? {
    val selected = selectedIndices.distinct().sorted().mapNotNull(cues::getOrNull)
    val lines = selected.mapNotNull { it.content.trim().takeIf(String::isNotEmpty) }
    if (lines.isEmpty()) return null
    val start = selected.first().from
    val last = selected.last()
    val firstLabel = formatTimestampSeconds(start)
    val lastLabel = formatTimestampSeconds(maxOf(endTime(last), last.from))
    val label = if (selected.size > 1 && firstLabel != lastLabel) "$firstLabel - $lastLabel" else firstLabel
    return SelectedQuoteCard(QuoteCardSpec(videoTitle, author, label, lines, palette, isDark), start)
}

internal fun quoteCardFileName(
    title: String, uploadDate: String, startSec: Double?, includeDateInFilename: Boolean, localDate: String
): String {
    val baseTitle = sanitizeExportFileName(title, fallback = "biliscript-quote")
    val datePrefix = if (includeDateInFilename) {
        sanitizeExportFileName(uploadDate, fallback = localDate) + "-"
    } else ""
    val timeSuffix = startSec
        ?.takeIf { it.isFinite() && it >= 0.0 }
        ?.let { "-" + formatTimestampSeconds(it).replace(':', '-') }
        .orEmpty()
    return sanitizeExportFileName(
        raw = "$datePrefix$baseTitle-quote$timeSuffix.png",
        fallback = "biliscript-quote.png"
    )
}
