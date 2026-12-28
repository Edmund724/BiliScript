package com.biliscript.android.ui.reader

import com.biliscript.android.model.VideoClip
import com.biliscript.mobile.core.buildBilibiliPlaybackUrl

internal fun buildTimestampedBilibiliUrl(clip: VideoClip, seconds: Double): String =
    buildBilibiliPlaybackUrl(
        rawUrl = clip.url,
        bvid = clip.bvid,
        aid = clip.aid,
        pageIndex = clip.pageIndex,
        seconds = seconds
    )
