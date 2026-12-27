package com.biliscript.mobile.reader

internal interface ReaderCue {
    val from: Double
    val content: String
}

internal fun formatTimestampSeconds(seconds: Double): String {
    if (!seconds.isFinite() || seconds < 0.0) return "0:00"
    val total = seconds.toLong()
    val hours = total / 3600L
    val minutes = total % 3600L / 60L
    val secs = (total % 60L).toString().padStart(2, '0')
    return if (hours > 0L) "$hours:${minutes.toString().padStart(2, '0')}:$secs" else "$minutes:$secs"
}
