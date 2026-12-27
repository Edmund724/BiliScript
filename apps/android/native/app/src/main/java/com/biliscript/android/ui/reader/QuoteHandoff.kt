package com.biliscript.android.ui.reader

import android.net.Uri
import com.biliscript.android.model.VideoClip
import kotlin.math.floor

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
