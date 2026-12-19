package com.biliscript.android.export

import androidx.compose.runtime.Immutable
import com.biliscript.android.model.SubtitleCue
import com.biliscript.android.model.VideoClip
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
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
    val text: String
)

internal object SubtitleExporter {
    private const val HOUR_SECONDS = 3600.0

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

    fun buildSrt(cues: List<SubtitleCue>): String =
        cues.mapIndexed { index, cue ->
            val from = formatSrtTimestamp(cue.from)
            val to = formatSrtTimestamp(cue.to)
            "${index + 1}\n$from --> $to\n${cue.content.trim()}"
        }.joinToString("\n\n")

    fun buildVtt(cues: List<SubtitleCue>): String {
        val blocks = cues.mapNotNull { cue ->
            val text = cue.content.trim()
            if (text.isEmpty()) return@mapNotNull null
            val from = formatVttTimestamp(cue.from)
            val to = formatVttTimestamp(cue.to)
            "$from --> $to\n$text"
        }
        if (blocks.isEmpty()) return ""
        return "WEBVTT\n\n${blocks.joinToString("\n\n")}"
    }

    fun buildTxt(cues: List<SubtitleCue>, includeTimestampInBody: Boolean = true): String {
        val withHours = cues.any { cue ->
            (cue.to.isFinite() && cue.to >= HOUR_SECONDS) ||
                (cue.from.isFinite() && cue.from >= HOUR_SECONDS)
        }
        return cues.mapNotNull { cue ->
            val text = cue.content.trim()
            if (text.isEmpty()) return@mapNotNull null
            if (includeTimestampInBody) "${formatTxtClock(cue.from, withHours)} $text" else text
        }.joinToString("\n")
    }

    fun buildFileName(
        clip: VideoClip,
        format: SubtitleExportFormat,
        language: String? = clip.selectedSubtitleLang,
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
        val safeLang = ArtifactExporter.sanitizeExportFileName(
            raw = language.orEmpty(),
            fallback = "subtitle"
        )
        return ArtifactExporter.sanitizeExportFileName(
            raw = "$datePrefix$safeTitle.$safeLang.${format.extension}",
            fallback = "$fallbackTitle.${format.extension}"
        )
    }

    fun buildExportPayload(
        clip: VideoClip,
        cues: List<SubtitleCue>,
        format: SubtitleExportFormat,
        language: String? = clip.selectedSubtitleLang,
        includeDateInFilename: Boolean = true,
        includeTimestampInTxt: Boolean = true,
        nowMillis: Long = System.currentTimeMillis(),
        timeZone: TimeZone = TimeZone.getDefault()
    ): SubtitleExportPayload? {
        if (cues.isEmpty()) return null
        val text = when (format) {
            SubtitleExportFormat.SRT -> buildSrt(cues)
            SubtitleExportFormat.VTT -> buildVtt(cues)
            SubtitleExportFormat.TXT -> buildTxt(cues, includeTimestampInBody = includeTimestampInTxt)
        }
        if (text.isBlank()) return null
        val fileName = buildFileName(
            clip = clip,
            format = format,
            language = language,
            includeDateInFilename = includeDateInFilename,
            nowMillis = nowMillis,
            timeZone = timeZone
        )
        return SubtitleExportPayload(
            fileName = fileName,
            mimeType = format.mimeType,
            format = format,
            text = text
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
