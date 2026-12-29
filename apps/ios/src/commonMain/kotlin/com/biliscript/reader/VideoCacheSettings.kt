package com.biliscript.reader

import androidx.compose.runtime.*
import com.biliscript.mobile.settings.ChatHistoryLimitRow
import com.biliscript.mobile.settings.SettingsDivider
import com.biliscript.mobile.settings.SettingsOptions
import com.biliscript.mobile.settings.StorageCachePanel
import com.biliscript.mobile.settings.VideoCacheLimitRow
import com.biliscript.mobile.settings.formatCacheLimitMb
import com.biliscript.mobile.theme.BiliConfirmDialog
import com.biliscript.mobile.theme.BiliStatusDot
import com.biliscript.mobile.theme.BiliStatusTone
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.buildJsonObject

interface VideoCachePort {
    // -1 表示查询失败，不能把未知用量显示成空缓存。
    fun videoCacheBytes(): Long
    fun clearVideoCache(): Boolean
}

interface TranscriptionCacheLimit {
    // 未设置或用户主动选择不限时为 0，读取失败为 -1。
    fun videoCacheLimitBytes(): Long
    fun setVideoCacheLimitBytes(bytes: Long): Boolean
}

internal suspend fun CoreReader.storageOptions(): SettingsOptions {
    val data = evaluateWorker(buildJsonObject {}, """
        return JSON.stringify(await biliscriptCore.settings.getSettingsOptions());
    """)
    return subtitleJson.decodeFromString<SettingsOptions>(data).also { options ->
        require(options.videoCacheMb.isNotEmpty() && options.videoCacheMb.all { it > 0 })
        require(0 in options.chatHistoryMaxCount && options.chatHistoryMaxCount.all { it >= 0 })
    }
}

private const val MIB = 1024L * 1024
private data class CacheUsage(val bytes: Long, val limit: Long?)
private fun VideoCachePort.usage() = CacheUsage(videoCacheBytes(), (this as? TranscriptionCacheLimit)?.videoCacheLimitBytes())

@Composable
internal fun VideoCacheSettings(
    cache: VideoCachePort, transcribing: Boolean, options: SettingsOptions? = null,
    historyLimit: @Composable (SettingsOptions) -> Unit = {}, format: (Long) -> String
) {
    val scope = rememberCoroutineScope()
    var usage by remember(cache) { mutableStateOf<CacheUsage?>(null) }
    var busy by remember(cache) { mutableStateOf(false) }
    var failed by remember(cache) { mutableStateOf(false) }
    LaunchedEffect(cache, transcribing) {
        usage = withContext(Dispatchers.Default) { cache.usage() }
    }

    fun applyChange(change: () -> Boolean) {
        if (transcribing || busy) return
        busy = true
        failed = false
        scope.launch {
            try {
                val (ok, measured) = withContext(Dispatchers.Default) { change() to cache.usage() }
                usage = measured
                failed = !ok || measured.bytes < 0
            } finally {
                busy = false
            }
        }
    }

    val size = usage?.bytes
    val enabled = !transcribing && !busy && size != null && size >= 0
    StorageCachePanel(
        cacheSize = when {
            size == null -> "…"
            size < 0 -> "读取失败"
            else -> format(size)
        },
        clearingCache = busy,
        clearCacheFailed = failed,
        clearEnabled = enabled && size != 0L,
        cacheDescription = when {
            transcribing -> "转写结束后可以清理临时分片。"
            size == -1L -> "无法读取缓存，请重新打开设置。"
            else -> "包括离线阅读、AI 分析缓存和未完成的转写分片。"
        },
        clearDescription = "将清理离线阅读、AI 分析缓存和未完成的转写分片。再次打开视频需要联网，转写需重新处理这些片段。保留书架、阅读进度、标记、已完成的转写、译文、总结和对话。",
        onClearDerivedCache = { applyChange(cache::clearVideoCache) }
    ) {
        if (options != null) {
            if (cache is TranscriptionCacheLimit) {
                // 首次读取结束后一起展示两行，避免用户点按时视频缓存上限挤走普通对话上限。
                val limit = usage?.limit ?: return@StorageCachePanel
                val choices = listOf(0) + options.videoCacheMb
                val selected = choices.firstOrNull { it * MIB == limit }
                if (selected != null) {
                    key(cache, enabled, selected) {
                        ChunkLimit(choices, selected, enabled) { mb ->
                            applyChange { cache.setVideoCacheLimitBytes(mb * MIB) }
                        }
                    }
                } else BiliStatusDot("无法读取缓存上限，请重新打开设置。", tone = BiliStatusTone.WARN)
                SettingsDivider()
            }
            historyLimit(options)
        }
    }
}

@Composable
private fun ChunkLimit(choices: List<Int>, selected: Int, enabled: Boolean, onChange: (Int) -> Unit) {
    ConfirmPositiveLimit(
        selected, onChange, title = { "设置视频缓存上限？" },
        message = { "现在及以后超出 ${formatCacheLimitMb(it)} 时，只清理未完成转写中最早保存的旧分片。保留当前转写任务、已完成字幕和书架内容。" }
    ) { choose ->
        VideoCacheLimitRow(
            options = choices, selected = selected, enabled = enabled,
            subtitle = "仅限未完成的转写分片，当前任务可暂时超出上限。",
            onSelect = choose
        )
    }
}

@Composable
internal fun OrdinaryHistoryLimit(options: SettingsOptions, current: Int, onChange: (Int) -> Unit) {
    val choices = options.chatHistoryMaxCount
    val selected = current.takeIf { it in choices } ?: 0
    ConfirmPositiveLimit(
        selected, onChange, title = { "最多保留 $it 条普通对话？" },
        message = { "下次保存普通对话时开始清理，保留当前和最近的普通对话。视频对话和书架内容不受影响。" }
    ) { choose ->
        ChatHistoryLimitRow("普通对话保留上限", choices, selected, choose)
    }
    SettingsDivider()
}

@Composable
private fun ConfirmPositiveLimit(
    selected: Int, onChange: (Int) -> Unit, title: (Int) -> String, message: (Int) -> String,
    picker: @Composable ((Int) -> Unit) -> Unit
) {
    var pending by remember(selected) { mutableStateOf<Int?>(null) }
    picker { next ->
        if (next != selected) {
            if (next == 0) onChange(0) else pending = next
        }
    }
    pending?.let { value ->
        BiliConfirmDialog(
            title = title(value), message = message(value),
            confirmLabel = "确认设置", destructive = true,
            onConfirm = { pending = null; onChange(value) },
            onDismiss = { pending = null }
        )
    }
}
