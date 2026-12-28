package com.biliscript.reader

import androidx.compose.runtime.*
import com.biliscript.mobile.settings.SettingsOptions
import com.biliscript.mobile.theme.BiliStatusDot
import com.biliscript.mobile.theme.BiliStatusTone
import kotlinx.coroutines.CancellationException
import platform.Foundation.NSByteCountFormatter
import platform.Foundation.NSByteCountFormatterCountStyleBinary
import platform.Foundation.NSUserDefaults

private const val CHAT_HISTORY_LIMIT = "ordinaryChatHistoryMaxCount"

internal fun appleChatHistoryLimit(): Int =
    NSUserDefaults.standardUserDefaults.integerForKey(CHAT_HISTORY_LIMIT)
        .takeIf { it in 1L..Int.MAX_VALUE.toLong() }?.toInt() ?: 0

@Composable
internal fun AppleVideoCache(cache: VideoCachePort, transcribing: Boolean, onChanged: () -> Unit) {
    var limit by remember { mutableIntStateOf(appleChatHistoryLimit()) }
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
    VideoCacheSettings(cache, transcribing, options, historyLimit = { choices ->
        OrdinaryHistoryLimit(choices, limit) { next ->
            NSUserDefaults.standardUserDefaults.setInteger(next.toLong(), forKey = CHAT_HISTORY_LIMIT)
            limit = next
            onChanged()
        }
    }) { bytes ->
        NSByteCountFormatter.stringFromByteCount(bytes, NSByteCountFormatterCountStyleBinary)
    }
    if (failed) BiliStatusDot("无法读取存储选项，请重新打开设置。", tone = BiliStatusTone.WARN)
}
