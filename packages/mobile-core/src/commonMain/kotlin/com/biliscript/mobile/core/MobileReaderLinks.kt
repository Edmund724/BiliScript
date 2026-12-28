package com.biliscript.mobile.core

import com.biliscript.mobile.reader.ReaderCue
import kotlin.math.floor

private val PAGE_QUERY_PARAM = Regex("p=[1-9][0-9]*")

internal fun appendPlaybackTimestamp(url: String, seconds: Double?): String {
    if (seconds == null) return url
    require(seconds.isFinite() && seconds >= 0)
    val link = url.substringBefore('#')
    val page = link.substringAfter('?', "").split('&').firstOrNull { PAGE_QUERY_PARAM.matches(it) }
    val params = listOfNotNull(page, "t=" + seconds.toLong()).joinToString("&")
    return link.substringBefore('?') + "?" + params
}

internal fun buildBilibiliPlaybackUrl(
    rawUrl: String,
    bvid: String,
    aid: Long,
    pageIndex: Int,
    seconds: Double
): String {
    val safeSec = if (seconds.isFinite() && seconds > 0.0) floor(seconds).toLong() else 0L
    val trimmedUrl = rawUrl.trim()
    val parsed = parseHttpOriginAndPath(trimmedUrl)
    val cleanBvid = bvid.trim()
    val base = when {
        cleanBvid.isNotEmpty() && (parsed == null || parsed.second.startsWith("/video/")) ->
            "https://www.bilibili.com/video/$cleanBvid/"
        parsed != null -> "${parsed.first}${parsed.second.ifBlank { "/" }}"
        aid > 0L -> "https://www.bilibili.com/video/av$aid/"
        else -> "https://www.bilibili.com/"
    }
    val params = buildList {
        if (pageIndex > 1 && base.contains("/video/")) {
            add("p=$pageIndex")
        }
        add("t=$safeSec")
    }
    return "$base?${params.joinToString("&")}"
}

internal fun formatQuoteShareText(
    title: String,
    timeRangeLabel: String,
    text: String,
    timestampUrl: String
): String = "$title\n[$timeRangeLabel] $text\n$timestampUrl"

internal fun findCueIndexAt(cues: List<ReaderCue>, seconds: Double): Int =
    cues.indexOfLast { it.from <= seconds }.coerceAtLeast(0)

internal fun findChapterCueIndex(
    cues: List<ReaderCue>,
    cueEnd: (Int) -> Double,
    seconds: Double,
    end: Double = Double.POSITIVE_INFINITY
): Int {
    val next = cues.indexOfFirst { it.from >= seconds }
    if (next < 0) return cues.lastIndex
    if (next == 0) return 0
    val start = cues[next].from
    if (start >= end) return next - 1
    if (start < seconds.toInt() + 1) return next
    return if (seconds - cueEnd(next - 1) <= start - seconds) next - 1 else next
}

private fun parseHttpOriginAndPath(rawUrl: String): Pair<String, String>? {
    val schemeEnd = rawUrl.indexOf("://")
    if (schemeEnd <= 0) return null
    val scheme = rawUrl.substring(0, schemeEnd)
    if (!scheme.equals("https", ignoreCase = true) && !scheme.equals("http", ignoreCase = true)) {
        return null
    }
    val rest = rawUrl.substring(schemeEnd + 3).substringBefore('?').substringBefore('#')
    val slashIndex = rest.indexOf('/')
    val authority = if (slashIndex >= 0) rest.substring(0, slashIndex) else rest
    if (authority.isBlank() || authority.any { it.isWhitespace() || it.isISOControl() }) return null
    val path = if (slashIndex >= 0) rest.substring(slashIndex) else ""
    return "$scheme://$authority" to path
}
