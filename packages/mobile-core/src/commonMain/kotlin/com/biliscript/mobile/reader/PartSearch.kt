package com.biliscript.mobile.reader

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

@Serializable
internal data class PartSearchRequest(val keyword: String, val scope: String, val titleKeyword: String = "") {
    fun json(): String = Json.encodeToString(this)
}

internal data class PartSearchTarget(val bvid: String, val cid: String, val pageIndex: Int, val seconds: Double) {
    val clipKey: String get() = "bilibili|$bvid|$cid"
    val url: String get() = "https://www.bilibili.com/video/$bvid/" + if (pageIndex > 1) "?p=$pageIndex" else ""
}

@Serializable
internal data class PartSearchEntry(
    val index: Int,
    val bvid: String,
    val title: String,
    val cid: String? = null,
    val pageIndex: Int? = null
)

@Serializable
internal data class PartSearchHit(
    val from: Double,
    val to: Double,
    val content: String,
    val before: String? = null,
    val after: String? = null
)

@Serializable
internal data class PartSearchResult(
    val entry: PartSearchEntry,
    val status: String,
    val hits: List<PartSearchHit> = emptyList(),
    val source: String? = null
)

@Serializable
private data class MatchInput(
    val keyword: String,
    val titles: List<String>? = null,
    val body: List<PartSearchHit> = emptyList()
)

private val partJson = Json { ignoreUnknownKeys = true }

internal suspend fun parsePartSearchResults(json: String): List<PartSearchResult> =
    withContext(Dispatchers.Default) { partJson.decodeFromString<List<PartSearchResult>>(json) }

// 按目录批量筛标题，按分 P 处理原句，避免在两个堆里同时保留全集字幕。
internal suspend fun matchPartSubtitles(json: String): String = withContext(Dispatchers.Default) {
    val input = partJson.decodeFromString<MatchInput>(json)
    val keyword = input.keyword.lowercase()
    input.titles?.let { titles ->
        return@withContext partJson.encodeToString(titles.map { keyword in it.lowercase() })
    }
    val body = input.body.sortedBy { it.from }
    val hits = body.mapIndexedNotNull { index, cue ->
        ensureActive()
        if (keyword !in cue.content.lowercase()) return@mapIndexedNotNull null
        cue.copy(before = body.getOrNull(index - 1)?.content, after = body.getOrNull(index + 1)?.content)
    }
    partJson.encodeToString(hits)
}
