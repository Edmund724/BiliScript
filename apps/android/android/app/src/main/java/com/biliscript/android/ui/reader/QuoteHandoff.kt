package com.biliscript.android.ui.reader

import android.net.Uri
import androidx.compose.runtime.Immutable
import com.biliscript.android.export.SubtitleExporter
import com.biliscript.android.model.SubtitleCue
import com.biliscript.android.model.VideoClip
import com.biliscript.android.ui.navigation.formatTimestampSeconds
import org.json.JSONObject
import kotlin.math.floor

@Immutable
internal data class SubtitleQuoteDraft(
    val clipKey: String,
    val text: String,
    val secondaryText: String = "",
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

    fun toPromptPrefix(): String {
        val lines = buildList {
            val primaryLines = text.trim().lines().filter { it.isNotBlank() }
            if (primaryLines.isNotEmpty()) {
                add("> [$timeRangeLabel] ${primaryLines.first()}")
                primaryLines.drop(1).forEach { add("> $it") }
            }
            val secLines = secondaryText.trim().lines().filter { it.isNotBlank() }
            secLines.forEach { add("> $it") }
        }
        return if (lines.isEmpty()) "" else "${lines.joinToString("\n")}\n\n"
    }

    fun toChatMessageQuoteJson(): JSONObject = JSONObject()
        .put("text", text)
        .put("startSec", startSec)
        .put("endSec", endSec)
        .apply {
            if (secondaryText.isNotBlank()) put("secondaryText", secondaryText)
        }
}

internal fun buildSubtitleQuoteDraft(
    clipKey: String,
    selectedIndices: Collection<Int>,
    cues: List<SubtitleCue>,
    secondaryCues: List<SubtitleCue> = emptyList(),
    includeSecondary: Boolean = false
): SubtitleQuoteDraft? {
    val sorted = selectedIndices
        .asSequence()
        .distinct()
        .filter { it in cues.indices }
        .sorted()
        .toList()
    if (sorted.isEmpty()) return null
    val selectedCues = sorted.map { cues[it] }
    val primaryText = selectedCues
        .map { it.content.trim() }
        .filter { it.isNotEmpty() }
        .joinToString("\n")
    if (primaryText.isEmpty()) return null
    val secondaryText = if (includeSecondary && secondaryCues.isNotEmpty()) {
        sorted.map { index ->
            SubtitleExporter.resolveSecondaryLine(
                index = index,
                cue = cues[index],
                mainCues = cues,
                secondaryCues = secondaryCues
            )
        }.filter { it.isNotEmpty() }.joinToString("\n")
    } else {
        ""
    }
    val startSec = selectedCues.minOf { it.from }.coerceAtLeast(0.0)
    val endSec = selectedCues.maxOf { maxOf(it.to, it.from) }.coerceAtLeast(startSec)
    return SubtitleQuoteDraft(
        clipKey = clipKey,
        text = primaryText,
        secondaryText = secondaryText,
        startSec = startSec,
        endSec = endSec,
        cueIndices = sorted
    )
}

internal fun buildTimestampedBilibiliUrl(clip: VideoClip, seconds: Double): String {
    val safeSec = if (seconds.isFinite() && seconds > 0.0) floor(seconds).toLong() else 0L
    val rawUrl = clip.url.trim()
    val parsed = if (rawUrl.startsWith("https://", ignoreCase = true) || rawUrl.startsWith("http://", ignoreCase = true)) {
        runCatching { Uri.parse(rawUrl) }.getOrNull()
    } else {
        null
    }
    val base = when {
        clip.bvid.isNotBlank() && (parsed == null || parsed.path.orEmpty().startsWith("/video/")) ->
            "https://www.bilibili.com/video/${clip.bvid.trim()}/"
        parsed != null && !parsed.scheme.isNullOrBlank() && !parsed.authority.isNullOrBlank() -> {
            val cleanPath = parsed.path.orEmpty().ifBlank { "/" }
            "${parsed.scheme}://${parsed.authority}$cleanPath"
        }
        clip.aid > 0L -> "https://www.bilibili.com/video/av${clip.aid}/"
        else -> "https://www.bilibili.com/"
    }
    val params = buildList {
        if (clip.pageIndex > 1 && base.contains("/video/")) {
            add("p=${clip.pageIndex}")
        }
        add("t=$safeSec")
    }
    return "$base?${params.joinToString("&")}"
}
