package com.biliscript.reader

import com.biliscript.mobile.core.appendPlaybackTimestamp
import com.biliscript.mobile.core.formatQuoteShareText
import com.biliscript.mobile.reader.SubtitleQuoteDraft
import com.biliscript.mobile.reader.summaryText

internal fun Video.summaryText(track: Transcript): String = summaryText(title, author, url, track.cues)

internal fun String.playbackUrl(seconds: Double?): String = appendPlaybackTimestamp(this, seconds)

internal fun SubtitleQuoteDraft.timestampUrl(video: Video): String = video.url.playbackUrl(startSec)

internal fun SubtitleQuoteDraft.share(video: Video): String =
    formatQuoteShareText(video.title, timeRangeLabel, text, timestampUrl(video))
