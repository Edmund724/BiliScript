package com.biliscript.reader

import androidx.compose.runtime.*
import com.biliscript.mobile.settings.SettingsOptions
import com.biliscript.mobile.theme.BiliStatusDot
import com.biliscript.mobile.theme.BiliStatusTone
import kotlinx.coroutines.CancellationException
import platform.Foundation.NSByteCountFormatter
import platform.Foundation.NSByteCountFormatterCountStyleBinary

@Composable
internal fun AppleVideoCache(
    cache: VideoCachePort, transcribing: Boolean, historyLimit: @Composable (SettingsOptions) -> Unit = {}
) {
    var options by remember { mutableStateOf<SettingsOptions?>(null) }
    var failed by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        try {
            options = appleConfiguration { storageOptions() }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            failed = true
        }
    }
    VideoCacheSettings(cache, transcribing, options, historyLimit) { bytes ->
        NSByteCountFormatter.stringFromByteCount(bytes, NSByteCountFormatterCountStyleBinary)
    }
    if (failed) BiliStatusDot("无法读取存储选项，请重新打开设置。", tone = BiliStatusTone.WARN)
}
