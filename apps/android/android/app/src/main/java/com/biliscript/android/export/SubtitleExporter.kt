package com.biliscript.android.export

import androidx.compose.runtime.Immutable
import com.biliscript.android.model.SubtitleCue
import com.biliscript.android.model.VideoClip
import java.text.SimpleDateFormat
import java.util.Date
import java.util.LinkedList
import java.util.Locale
import java.util.TimeZone
import kotlin.math.abs
import kotlin.math.floor

internal enum class SubtitleExportFormat(
    val extension: String,
    val label: String,
    val mimeType: String
) {
    SRT("srt", "SRT", "application/x-subrip"),
    VTT("vtt", "VTT", "text/vtt"),
    TXT("txt", "TXT", "text/plain");

    companion object {
        fun fromWire(value: String?): SubtitleExportFormat = when {
            value == "vtt" || value?.startsWith("vtt", ignoreCase = true) == true -> VTT
            value == "txt" || value?.startsWith("txt", ignoreCase = true) == true -> TXT
            else -> SRT
        }
    }
}

@Immutable
internal data class SubtitleExportPayload(
    val fileName: String,
    val mimeType: String,
    val format: SubtitleExportFormat,
    val bilingual: Boolean,
    val text: String,
    val fallbackNotice: String? = null
)

internal object SubtitleExporter {
    private const val BILINGUAL_FALLBACK_NOTICE = "当前未加载副字幕，已导出主轨字幕。"
    private const val HOUR_SECONDS = 3600.0
    private const val ALIGNMENT_TOLERANCE_SEC = 0.5

    fun formatSrtTimestamp(seconds: Double): String = formatPreciseTimestamp(seconds, forSrt = true)

    fun formatVttTimestamp(seconds: Double): String = formatPreciseTimestamp(seconds, forSrt = false)

    fun formatTxtClock(seconds: Double, withHours: Boolean): String {
        val safe = if (seconds.isFinite() && seconds > 0.0) seconds else 0.0
        val total = floor(safe).toLong()
        val secs = total % 60L
        if (!withHours) {
            return String.format(Locale.US, "%d:%02d", total / 60L, secs)
        }
        val hours = total / 3600L
        val mins = (total % 3600L) / 60L
        return String.format(Locale.US, "%d:%02d:%02d", hours, mins, secs)
    }

    private val SubtitleCue.endTime: Double get() = if (to > from) to else from + 0.01

    fun alignSecondaryLines(
        cues: List<SubtitleCue>,
        secondaryCues: List<SubtitleCue>
    ): List<String> {
        if (cues.isEmpty() || secondaryCues.isEmpty()) return emptyList()
        val pending = ArrayList<Int>()
        val lines = MutableList(cues.size) { index ->
            val direct = secondaryCues.getOrNull(index)
            if (direct != null && direct.content.isNotBlank() &&
                (cues.size == secondaryCues.size || abs(direct.from - cues[index].from) <= ALIGNMENT_TOLERANCE_SEC ||
                    (direct.from == 0.0 && direct.to == 0.0))
            ) {
                direct.content.trim()
            } else {
                pending.add(index)
                ""
            }
        }
        if (pending.isEmpty()) return lines

        val timed = secondaryCues.indices.filterTo(ArrayList()) { secondaryCues[it].content.isNotBlank() }
        if (timed.isEmpty()) return emptyList()
        val reordered = timed.orderByStart(secondaryCues)
        pending.orderByStart(cues)

        // Keep long-running cues across rows, even when shorter cues inside them have ended.
        val active = LinkedList<Int>()
        val overlaps = ArrayList<Int>()
        var next = 0
        var previous = -1
        for (index in pending) {
            val cue = cues[index]
            while (next < timed.size && secondaryCues[timed[next]].from <= cue.from) {
                val candidate = timed[next++]
                if (previous < 0 || secondaryCues[previous].from < secondaryCues[candidate].from) previous = candidate
                if (secondaryCues[candidate].endTime > cue.from) active.add(candidate)
            }
            overlaps.clear()
            val iterator = active.iterator()
            while (iterator.hasNext()) {
                val candidate = iterator.next()
                if (secondaryCues[candidate].endTime <= cue.from) iterator.remove() else overlaps.add(candidate)
            }
            var ahead = next
            while (ahead < timed.size && secondaryCues[timed[ahead]].from < cue.endTime) {
                overlaps.add(timed[ahead++])
            }
            if (overlaps.isNotEmpty()) {
                if (reordered) overlaps.sort()
                lines[index] = overlaps.joinToString(" ") { secondaryCues[it].content.trim() }
                continue
            }

            val before = cue.from - (secondaryCues.getOrNull(previous)?.from ?: Double.NEGATIVE_INFINITY)
            val after = (timed.getOrNull(next)?.let { secondaryCues[it].from } ?: Double.POSITIVE_INFINITY) - cue.from
            if (minOf(before, after) > ALIGNMENT_TOLERANCE_SEC) continue
            val nearest = when {
                before < after -> previous
                after < before -> timed[next]
                else -> minOf(previous, timed[next])
            }
            lines[index] = secondaryCues[nearest].content.trim()
        }
        return lines
    }

    private fun MutableList<Int>.orderByStart(cues: List<SubtitleCue>): Boolean {
        if ((1 until size).none { cues[this[it - 1]].from > cues[this[it]].from }) return false
        sortBy { cues[it].from }
        return true
    }

    fun buildSrt(
        cues: List<SubtitleCue>,
        secondaryCues: List<SubtitleCue> = emptyList(),
        bilingual: Boolean = false,
        bilingualDisplayOrder: String = "original-first"
    ): String {
        if (cues.isEmpty()) return ""
        val translationFirst = bilingualDisplayOrder == "translation-first"
        val secondaryLines = if (bilingual) alignSecondaryLines(cues, secondaryCues) else emptyList()
        return cues.mapIndexed { index, cue ->
            val from = formatSrtTimestamp(cue.from)
            val to = formatSrtTimestamp(cue.to)
            val text = cue.content.trim()
            val secondary = secondaryLines.getOrNull(index).orEmpty()
            val body = when {
                secondary.isNotEmpty() && text.isNotEmpty() ->
                    if (translationFirst) "$secondary\n$text" else "$text\n$secondary"
                secondary.isNotEmpty() -> secondary
                else -> text
            }
            "${index + 1}\n$from --> $to\n$body"
        }.joinToString("\n\n")
    }

    fun buildVtt(
        cues: List<SubtitleCue>,
        secondaryCues: List<SubtitleCue> = emptyList(),
        bilingual: Boolean = false,
        bilingualDisplayOrder: String = "original-first"
    ): String {
        if (cues.isEmpty()) return ""
        val translationFirst = bilingualDisplayOrder == "translation-first"
        val secondaryLines = if (bilingual) alignSecondaryLines(cues, secondaryCues) else emptyList()
        val blocks = buildList(cues.size) {
            cues.forEachIndexed { index, cue ->
                val text = cue.content.trim()
                val secondary = secondaryLines.getOrNull(index).orEmpty()
                val body = when {
                    text.isNotEmpty() && secondary.isNotEmpty() ->
                        if (translationFirst) "$secondary\n$text" else "$text\n$secondary"
                    text.isNotEmpty() -> text
                    secondary.isNotEmpty() -> secondary
                    else -> ""
                }
                if (body.isNotEmpty()) {
                    val from = formatVttTimestamp(cue.from)
                    val to = formatVttTimestamp(cue.to)
                    add("$from --> $to\n$body")
                }
            }
        }
        if (blocks.isEmpty()) return ""
        return "WEBVTT\n\n${blocks.joinToString("\n\n")}"
    }

    fun buildTxt(
        cues: List<SubtitleCue>,
        secondaryCues: List<SubtitleCue> = emptyList(),
        bilingual: Boolean = false,
        bilingualDisplayOrder: String = "original-first",
        includeTimestampInBody: Boolean = true
    ): String {
        if (cues.isEmpty()) return ""
        val withHours = cues.any { cue ->
            (cue.to.isFinite() && cue.to >= HOUR_SECONDS) ||
                (cue.from.isFinite() && cue.from >= HOUR_SECONDS)
        }
        val translationFirst = bilingualDisplayOrder == "translation-first"
        val secondaryLines = if (bilingual) alignSecondaryLines(cues, secondaryCues) else emptyList()
        return cues.mapIndexedNotNull { index, cue ->
            val text = cue.content.trim()
            if (text.isEmpty()) return@mapIndexedNotNull null
            val secondary = secondaryLines.getOrNull(index).orEmpty()
            val topText = if (secondary.isNotEmpty() && translationFirst) secondary else text
            val bottomText = if (secondary.isNotEmpty() && translationFirst) text else secondary
            val firstLine = if (includeTimestampInBody) {
                "${formatTxtClock(cue.from, withHours)} $topText"
            } else {
                topText
            }
            if (secondary.isNotEmpty()) "$firstLine\n  $bottomText" else firstLine
        }.joinToString("\n")
    }

    fun buildFileName(
        clip: VideoClip,
        format: SubtitleExportFormat,
        bilingual: Boolean,
        secondaryLang: String? = null,
        includeDateInFilename: Boolean = true,
        nowMillis: Long = System.currentTimeMillis(),
        timeZone: TimeZone = TimeZone.getDefault()
    ): String {
        val fallbackTitle = if (clip.site == "youtube") "youtube-subtitle" else "bilibili-subtitle"
        val safeTitle = ArtifactExporter.sanitizeExportFileName(
            raw = clip.title.ifBlank { clip.bvid },
            fallback = fallbackTitle
        )
        val dateRaw = if (includeDateInFilename) {
            clip.uploadDate.trim().ifBlank { formatLocalDate(nowMillis, timeZone) }
        } else {
            ""
        }
        val datePrefix = if (dateRaw.isNotEmpty()) {
            "${ArtifactExporter.sanitizeExportFileName(dateRaw, fallback = formatLocalDate(nowMillis, timeZone))}-"
        } else {
            ""
        }
        val mainLang = ArtifactExporter.sanitizeExportFileName(
            raw = clip.selectedSubtitleLang.orEmpty(),
            fallback = "subtitle"
        )
        val langSegment = if (bilingual) {
            val secLang = ArtifactExporter.sanitizeExportFileName(
                raw = secondaryLang.orEmpty(),
                fallback = "secondary"
            )
            "$mainLang+$secLang"
        } else {
            mainLang
        }
        val safeLang = ArtifactExporter.sanitizeExportFileName(langSegment, fallback = "subtitle")
        return ArtifactExporter.sanitizeExportFileName(
            raw = "$datePrefix$safeTitle.$safeLang.${format.extension}",
            fallback = "$fallbackTitle.${format.extension}"
        )
    }

    fun buildExportPayload(
        clip: VideoClip,
        cues: List<SubtitleCue>,
        secondaryCues: List<SubtitleCue>,
        format: SubtitleExportFormat,
        bilingualRequested: Boolean,
        bilingualDisplayOrder: String = "original-first",
        secondaryLang: String? = null,
        includeDateInFilename: Boolean = true,
        includeTimestampInTxt: Boolean = true,
        nowMillis: Long = System.currentTimeMillis(),
        timeZone: TimeZone = TimeZone.getDefault()
    ): SubtitleExportPayload? {
        if (cues.isEmpty()) return null
        val hasSecondary = secondaryCues.any { it.content.isNotBlank() }
        val effectiveBilingual = bilingualRequested && hasSecondary
        val fallbackNotice = if (bilingualRequested && !hasSecondary) BILINGUAL_FALLBACK_NOTICE else null
        val text = when (format) {
            SubtitleExportFormat.SRT -> buildSrt(
                cues = cues,
                secondaryCues = secondaryCues,
                bilingual = effectiveBilingual,
                bilingualDisplayOrder = bilingualDisplayOrder
            )
            SubtitleExportFormat.VTT -> buildVtt(
                cues = cues,
                secondaryCues = secondaryCues,
                bilingual = effectiveBilingual,
                bilingualDisplayOrder = bilingualDisplayOrder
            )
            SubtitleExportFormat.TXT -> buildTxt(
                cues = cues,
                secondaryCues = secondaryCues,
                bilingual = effectiveBilingual,
                bilingualDisplayOrder = bilingualDisplayOrder,
                includeTimestampInBody = includeTimestampInTxt
            )
        }
        if (text.isBlank()) return null
        val fileName = buildFileName(
            clip = clip,
            format = format,
            bilingual = effectiveBilingual,
            secondaryLang = secondaryLang,
            includeDateInFilename = includeDateInFilename,
            nowMillis = nowMillis,
            timeZone = timeZone
        )
        return SubtitleExportPayload(
            fileName = fileName,
            mimeType = format.mimeType,
            format = format,
            bilingual = effectiveBilingual,
            text = text,
            fallbackNotice = fallbackNotice
        )
    }

    private fun formatPreciseTimestamp(seconds: Double, forSrt: Boolean): String {
        val safe = if (seconds.isFinite() && seconds > 0.0) seconds else 0.0
        val totalMs = floor(safe * 1000.0).toLong().coerceAtLeast(0L)
        val hours = totalMs / 3_600_000L
        val minutes = (totalMs % 3_600_000L) / 60_000L
        val secs = (totalMs % 60_000L) / 1_000L
        val ms = totalMs % 1_000L
        val separator = if (forSrt) ',' else '.'
        return String.format(Locale.US, "%02d:%02d:%02d%c%03d", hours, minutes, secs, separator, ms)
    }

    private fun formatLocalDate(nowMillis: Long, timeZone: TimeZone): String {
        val formatter = SimpleDateFormat("yyyy-MM-dd", Locale.US).apply {
            this.timeZone = timeZone
        }
        return formatter.format(Date(nowMillis))
    }
}
