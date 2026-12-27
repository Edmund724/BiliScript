package com.biliscript.reader

import com.biliscript.mobile.reader.SubtitleQuoteDraft
import com.biliscript.mobile.reader.summaryText

internal fun Video.summaryText(track: Transcript): String = summaryText(title, author, url, track.cues)

internal fun String.playbackUrl(seconds: Double?): String {
    if (seconds == null) return this
    require(seconds.isFinite() && seconds >= 0)
    val link = substringBefore('#')
    val page = link.substringAfter('?', "").split('&').firstOrNull { it.matches(Regex("p=[1-9][0-9]*")) }
    val params = listOfNotNull(page, "t=" + seconds.toLong()).joinToString("&")
    return link.substringBefore('?') + "?" + params
}

internal fun SubtitleQuoteDraft.timestampUrl(video: Video): String = video.url.playbackUrl(startSec)

internal fun SubtitleQuoteDraft.share(video: Video): String =
    "${video.title}\n[$timeRangeLabel] $text\n${timestampUrl(video)}"
