package com.biliscript.reader

import com.biliscript.mobile.reader.SubtitleQuoteDraft
import com.biliscript.mobile.reader.summaryText

internal fun Video.summaryText(track: Transcript): String = summaryText(title, author, url, track.cues)

internal fun SubtitleQuoteDraft.draft(): String = "[$timeRangeLabel] $text"

internal fun SubtitleQuoteDraft.timestampUrl(video: Video): String {
    val link = video.url.substringBefore('#')
    val page = link.substringAfter('?', "").split('&').firstOrNull { it.matches(Regex("p=[1-9][0-9]*")) }
    val params = listOfNotNull(page, "t=" + startSec.toLong()).joinToString("&")
    return link.substringBefore('?') + "?" + params
}

internal fun SubtitleQuoteDraft.share(video: Video): String =
    video.title + "\n" + draft() + "\n" + timestampUrl(video)
