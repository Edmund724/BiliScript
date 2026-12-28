package com.biliscript.reader

import androidx.compose.runtime.Composable
import platform.Foundation.NSByteCountFormatter
import platform.Foundation.NSByteCountFormatterCountStyleBinary

@Composable
internal fun AppleVideoCache(cache: VideoCachePort, transcribing: Boolean) {
    VideoCacheSettings(cache, transcribing) { bytes ->
        NSByteCountFormatter.stringFromByteCount(bytes, NSByteCountFormatterCountStyleBinary)
    }
}
