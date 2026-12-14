package com.biliscript.android.export

import androidx.compose.runtime.Immutable
import com.biliscript.android.model.SubtitleCue
import com.biliscript.android.model.VideoClip
import java.text.SimpleDateFormat
import java.util.Date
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

    fun resolveSecondaryLine(
        index: Int,
        cue: SubtitleCue,
        mainCues: List<SubtitleCue>,
        secondaryCues: List<SubtitleCue>
    ): String {
        if (secondaryCues.isEmpty()) return ""
        val direct = secondaryCues.getOrNull(index)
        if (direct != null && direct.content.isNotBlank()) {
            val sameCount = secondaryCues.size == mainCues.size
            val timeAligned = abs(direct.from - cue.from) <= ALIGNMENT_TOLERANCE_SEC ||
                (direct.from == 0.0 && direct.to == 0.0)
            if (sameCount || timeAligned) {
                return direct.content.trim()
            }
        }
        val cueEnd = if (cue.to > cue.from) cue.to else cue.from + 0.01
        val overlapping = secondaryCues.filter { sec ->
            if (sec.content.isBlank()) return@filter false
            val secEnd = if (sec.to > sec.from) sec.to else sec.from + 0.01
            secEnd > cue.from && sec.from < cueEnd
        }
        if (overlapping.isNotEmpty()) {
            return overlapping.joinToString(" ") { it.content.trim() }
        }
        val nearest = secondaryCues
            .filter { it.content.isNotBlank() }
            .minByOrNull { abs(it.from - cue.from) }
        return if (nearest != null && abs(nearest.from - cue.from) <= ALIGNMENT_TOLERANCE_SEC) {
            nearest.content.trim()
        } else {
            ""
        }
    }

    fun buildSrt(
        cues: List<SubtitleCue>,
        secondaryCues: List<SubtitleCue> = emptyList(),
        bilingual: Boolean = false,
        bilingualDisplayOrder: String = "original-first"
    ): String {
        if (cues.isEmpty()) return ""
        val translationFirst = bilingualDisplayOrder == "translation-first"
        val useBilingual = bilingual && secondaryCues.isNotEmpty()
        return cues.mapIndexed { index, cue ->
            val from = formatSrtTimestamp(cue.from)
            val to = formatSrtTimestamp(cue.to)
            val text = cue.content.trim()
            val secondary = if (useBilingual) resolveSecondaryLine(index, cue, cues, secondaryCues) else ""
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
        val useBilingual = bilingual && secondaryCues.isNotEmpty()
        val blocks = buildList(cues.size) {
            cues.forEachIndexed { index, cue ->
                val text = cue.content.trim()
                val secondary = if (useBilingual) resolveSecondaryLine(index, cue, cues, secondaryCues) else ""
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
        val useBilingual = bilingual && secondaryCues.isNotEmpty()
        return cues.mapIndexedNotNull { index, cue ->
            val text = cue.content.trim()
            if (text.isEmpty()) return@mapIndexedNotNull null
            val secondary = if (useBilingual) resolveSecondaryLine(index, cue, cues, secondaryCues) else ""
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
