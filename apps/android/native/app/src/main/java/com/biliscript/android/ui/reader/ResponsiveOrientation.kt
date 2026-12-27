package com.biliscript.android.ui.reader

import android.app.Activity
import android.content.pm.ActivityInfo
import android.content.res.Configuration
import com.biliscript.mobile.reader.WIDE_SCREEN_MIN_WIDTH_DP

internal fun resolveResponsiveOrientation(smallestScreenWidthDp: Int): Int =
    if (smallestScreenWidthDp >= WIDE_SCREEN_MIN_WIDTH_DP) {
        ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
    } else {
        ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
    }

internal fun Activity.applyResponsiveOrientation(config: Configuration = resources.configuration) {
    val target = resolveResponsiveOrientation(config.smallestScreenWidthDp)
    if (requestedOrientation != target) {
        val _ = runCatching {
            requestedOrientation = target
        }
    }
}
