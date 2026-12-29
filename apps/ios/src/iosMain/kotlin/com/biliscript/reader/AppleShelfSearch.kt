package com.biliscript.reader

import androidx.compose.runtime.*
import com.biliscript.mobile.reader.LibraryItem
import com.biliscript.mobile.reader.VideoArchive
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

interface ShelfOverviewIndex {
    fun clipsMatchingOverview(keyword: String): List<String>?
}

internal class ShelfMatches(val keys: Set<String>, val error: String?)

@Composable
internal fun rememberShelfOverviewMatches(
    archive: VideoArchive?, keyword: String, videos: List<LibraryItem>
): ShelfMatches {
    val index = archive as? ShelfOverviewIndex
    val query = keyword.trim()
    val reads = remember(index) { Mutex() }
    var result by remember(index, query, videos) { mutableStateOf(ShelfMatches(emptySet(), null)) }
    LaunchedEffect(index, query, videos) {
        if (index == null || query.isEmpty() || videos.none { it.hasOverview }) return@LaunchedEffect
        // 不打断共享连接上的在途写入。新查询只等前一次读取结束，取消的结果不会覆盖新书架。
        val matches = reads.withLock {
            withContext(Dispatchers.Default) { index.clipsMatchingOverview(query)?.toSet() }
        }
        ensureActive()
        result = if (matches == null) ShelfMatches(emptySet(), "无法检索已存总结，请稍后重试。")
            else ShelfMatches(matches, null)
    }
    return result
}
