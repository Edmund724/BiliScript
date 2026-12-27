package com.biliscript.mobile.settings

import kotlinx.serialization.Serializable

internal enum class SettingsSearchPlatform(val wireKey: String) {
    EXTENSION("extension"),
    ANDROID("android"),
    IOS("ios")
}

@Serializable
internal data class SettingsSearchPlatformMeta(
    val view: String? = null,
    val section: String? = null,
    val segment: String? = null,
    val capability: String? = null,
    val title: String? = null,
    val path: List<String>? = null
)

@Serializable
internal data class SettingsSearchPlatforms(
    val extension: SettingsSearchPlatformMeta? = null,
    val android: SettingsSearchPlatformMeta? = null,
    val ios: SettingsSearchPlatformMeta? = null
) {
    fun forPlatform(platform: SettingsSearchPlatform): SettingsSearchPlatformMeta? = when (platform) {
        SettingsSearchPlatform.EXTENSION -> extension
        SettingsSearchPlatform.ANDROID -> android
        SettingsSearchPlatform.IOS -> ios
    }
}

@Serializable
internal data class SettingsSearchItem(
    val id: String,
    val title: String,
    val aliases: List<String>,
    val path: List<String>,
    val platforms: SettingsSearchPlatforms
)

@Serializable
internal data class SettingsSearchIndex(
    val version: Int,
    val items: List<SettingsSearchItem>
)

internal data class ResolvedSettingsSearchEntry(
    val item: SettingsSearchItem,
    val platform: SettingsSearchPlatform,
    val meta: SettingsSearchPlatformMeta,
    val title: String,
    val path: List<String>,
    val index: Int
)

internal data class SettingsSearchHit(
    val entry: ResolvedSettingsSearchEntry,
    val score: Int
)

internal data class SettingsSearchSegment(
    val text: String,
    val highlighted: Boolean
)

internal fun resolveSettingsSearchEntries(
    platform: SettingsSearchPlatform,
    capabilities: Map<String, Boolean> = emptyMap(),
    index: SettingsSearchIndex
): List<ResolvedSettingsSearchEntry> {
    val entries = ArrayList<ResolvedSettingsSearchEntry>()
    index.items.forEachIndexed { position, item ->
        val meta = item.platforms.forPlatform(platform) ?: return@forEachIndexed
        val capability = meta.capability
        if (capability != null && capabilities[capability] != true) return@forEachIndexed
        entries += ResolvedSettingsSearchEntry(
            item = item,
            platform = platform,
            meta = meta,
            title = meta.title ?: item.title,
            path = meta.path ?: item.path,
            index = position
        )
    }
    return entries
}

internal fun splitSettingsSearchTokens(query: String): List<String> {
    val normalized = query.trim().lowercase()
    if (normalized.isEmpty()) return emptyList()
    return normalized.split(Regex("\\s+"))
        .filter { it.isNotEmpty() }
        .distinct()
}

private fun tokenTier(entry: ResolvedSettingsSearchEntry, token: String): Int? {
    val title = entry.title.lowercase()
    if (title == token) return 0
    if (title.startsWith(token)) return 1
    if (title.contains(token)) return 2
    if (entry.item.aliases.any { it.lowercase().contains(token) }) return 3
    if (entry.path.any { it.lowercase().contains(token) }) return 4
    return null
}

internal fun searchSettingsEntries(
    entries: List<ResolvedSettingsSearchEntry>,
    query: String
): List<SettingsSearchHit> {
    val tokens = splitSettingsSearchTokens(query)
    if (tokens.isEmpty()) return emptyList()
    val hits = ArrayList<SettingsSearchHit>()
    for (entry in entries) {
        var worstTier = 0
        var matched = true
        for (token in tokens) {
            val tier = tokenTier(entry, token)
            if (tier == null) {
                matched = false
                break
            }
            if (tier > worstTier) worstTier = tier
        }
        if (matched) hits += SettingsSearchHit(entry, worstTier)
    }
    hits.sortWith(
        compareBy<SettingsSearchHit> { it.score }
            .thenBy { it.entry.title.length }
            .thenBy { it.entry.index }
    )
    return hits
}

internal fun searchSettings(
    platform: SettingsSearchPlatform,
    query: String,
    capabilities: Map<String, Boolean> = emptyMap(),
    index: SettingsSearchIndex
): List<SettingsSearchHit> =
    searchSettingsEntries(resolveSettingsSearchEntries(platform, capabilities, index), query)

internal fun highlightSettingsSearchText(text: String, query: String): List<SettingsSearchSegment> {
    val tokens = splitSettingsSearchTokens(query)
    if (tokens.isEmpty() || text.isEmpty()) {
        return listOf(SettingsSearchSegment(text, false))
    }
    val lower = text.lowercase()
    val ranges = ArrayList<IntRange>()
    for (token in tokens) {
        var from = 0
        while (from < lower.length) {
            val start = lower.indexOf(token, from)
            if (start == -1) break
            ranges += start until (start + token.length)
            from = start + maxOf(1, token.length)
        }
    }
    if (ranges.isEmpty()) {
        return listOf(SettingsSearchSegment(text, false))
    }
    ranges.sortWith(compareBy<IntRange> { it.first }.thenByDescending { it.last })
    val merged = ArrayList<Pair<Int, Int>>()
    for (range in ranges) {
        val start = range.first
        val end = range.last + 1
        val last = merged.lastOrNull()
        if (last != null && start <= last.second) {
            merged[merged.lastIndex] = last.first to maxOf(last.second, end)
        } else {
            merged += start to end
        }
    }
    val segments = ArrayList<SettingsSearchSegment>()
    var cursor = 0
    for ((start, end) in merged) {
        if (start > cursor) {
            segments += SettingsSearchSegment(text.substring(cursor, start), false)
        }
        segments += SettingsSearchSegment(text.substring(start, end), true)
        cursor = end
    }
    if (cursor < text.length) {
        segments += SettingsSearchSegment(text.substring(cursor), false)
    }
    return segments
}
