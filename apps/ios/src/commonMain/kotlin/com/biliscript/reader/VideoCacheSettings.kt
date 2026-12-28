package com.biliscript.reader

import androidx.compose.runtime.*
import com.biliscript.mobile.settings.StorageCachePanel
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

interface VideoCachePort {
    // -1 表示查询失败，不能把未知用量显示成空缓存。
    fun videoCacheBytes(): Long
    fun clearVideoCache(): Boolean
}

@Composable
internal fun VideoCacheSettings(cache: VideoCachePort, transcribing: Boolean, format: (Long) -> String) {
    val scope = rememberCoroutineScope()
    var bytes by remember(cache) { mutableStateOf<Long?>(null) }
    var clearing by remember(cache) { mutableStateOf(false) }
    var failed by remember(cache) { mutableStateOf(false) }
    LaunchedEffect(cache, transcribing) {
        bytes = withContext(Dispatchers.Default) { cache.videoCacheBytes() }
    }
    val size = bytes
    StorageCachePanel(
        cacheSize = when {
            size == null -> "…"
            size < 0 -> "读取失败"
            else -> format(size)
        },
        clearingCache = clearing,
        clearCacheFailed = failed,
        clearEnabled = !transcribing && size != null && size > 0,
        cacheDescription = when {
            transcribing -> "转写结束后可以清理临时分片。"
            size == -1L -> "无法读取缓存，请重新打开设置。"
            else -> "仅统计未完成转写的临时分片。"
        },
        clearDescription = "将清理未完成的转写分片，下次转写需重新处理这些片段。保留书架、阅读进度、标记、已完成的转写、译文、总结和对话。",
        onClearDerivedCache = {
            if (!transcribing && !clearing) {
                clearing = true
                failed = false
                scope.launch {
                    try {
                        val (ok, remaining) = withContext(Dispatchers.Default) {
                            cache.clearVideoCache() to cache.videoCacheBytes()
                        }
                        bytes = remaining
                        failed = !ok || remaining < 0
                    } finally {
                        clearing = false
                    }
                }
            }
        }
    )
}
