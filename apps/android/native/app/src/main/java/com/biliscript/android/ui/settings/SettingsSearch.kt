package com.biliscript.android.ui.settings

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale

internal enum class SettingsSearchPlatform(val wireKey: String) {
    EXTENSION("extension"),
    ANDROID("android")
}

private val SETTINGS_SEARCH_CAPABILITIES = setOf(
    "live",
    "asr",
    "ocr",
    "agent",
    "sidePanel",
    "playerAiQuickAction",
    "watchLaterRemove",
    "extraPlaybackRates",
    "enhancedSubtitles",
    "tts"
)

internal data class SettingsSearchPlatformMeta(
    val view: String? = null,
    val section: String? = null,
    val segment: String? = null,
    val capability: String? = null,
    val title: String? = null,
    val path: List<String>? = null
)

internal data class SettingsSearchPlatforms(
    val extension: SettingsSearchPlatformMeta? = null,
    val android: SettingsSearchPlatformMeta? = null
) {
    fun forPlatform(platform: SettingsSearchPlatform): SettingsSearchPlatformMeta? = when (platform) {
        SettingsSearchPlatform.EXTENSION -> extension
        SettingsSearchPlatform.ANDROID -> android
    }
}

internal data class SettingsSearchItem(
    val id: String,
    val title: String,
    val aliases: List<String>,
    val path: List<String>,
    val platforms: SettingsSearchPlatforms
)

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

private fun isStringArray(value: Any?): Boolean {
    val array = value as? JSONArray ?: return false
    for (index in 0 until array.length()) {
        if (array.opt(index) !is String) return false
    }
    return true
}

private fun parseStringArray(value: Any?): List<String>? {
    if (!isStringArray(value)) return null
    val array = value as JSONArray
    return List(array.length()) { array.getString(it) }
}

private fun parsePlatformMeta(raw: Any?): SettingsSearchPlatformMeta? {
    val obj = raw as? JSONObject ?: return null
    fun optionalString(key: String): String? {
        if (!obj.has(key)) return null
        return obj.opt(key) as? String
    }
    fun isValidOptional(key: String): Boolean = !obj.has(key) || obj.opt(key) is String
    val optionalKeys = listOf("view", "section", "segment", "capability", "title")
    if (optionalKeys.any { !isValidOptional(it) }) return null
    val capability = optionalString("capability")
    if (capability != null && capability !in SETTINGS_SEARCH_CAPABILITIES) return null
    val path = if (obj.has("path")) {
        parseStringArray(obj.opt("path")) ?: return null
    } else {
        null
    }
    return SettingsSearchPlatformMeta(
        view = optionalString("view"),
        section = optionalString("section"),
        segment = optionalString("segment"),
        capability = capability,
        title = optionalString("title"),
        path = path
    )
}

private fun parseSearchItems(raw: JSONArray): List<SettingsSearchItem> {
    val seen = HashSet<String>()
    return List(raw.length()) { position ->
        val entry = raw.opt(position) as? JSONObject
            ?: throw IllegalArgumentException("Invalid settings search index: item must be an object")
        val id = entry.opt("id") as? String
        if (id == null || id.trim().isEmpty()) {
            throw IllegalArgumentException("Invalid settings search index: id is required")
        }
        if (!seen.add(id)) {
            throw IllegalArgumentException("Invalid settings search index: duplicate id $id")
        }
        val title = entry.opt("title") as? String
        if (title == null || title.trim().isEmpty()) {
            throw IllegalArgumentException("Invalid settings search index: title missing for $id")
        }
        val aliases = parseStringArray(entry.opt("aliases"))
            ?: throw IllegalArgumentException("Invalid settings search index: aliases invalid for $id")
        val path = parseStringArray(entry.opt("path"))
            ?: throw IllegalArgumentException("Invalid settings search index: path invalid for $id")
        val platforms = entry.opt("platforms") as? JSONObject
            ?: throw IllegalArgumentException("Invalid settings search index: platforms missing for $id")
        val hasExtension = platforms.has("extension")
        val extension = if (hasExtension) parsePlatformMeta(platforms.opt("extension")) else null
        if (hasExtension && extension == null) {
            throw IllegalArgumentException("Invalid settings search index: extension metadata invalid for $id")
        }
        val hasAndroid = platforms.has("android")
        val android = if (hasAndroid) parsePlatformMeta(platforms.opt("android")) else null
        if (hasAndroid && android == null) {
            throw IllegalArgumentException("Invalid settings search index: android metadata invalid for $id")
        }
        if (extension == null && android == null) {
            throw IllegalArgumentException("Invalid settings search index: no platform metadata for $id")
        }
        SettingsSearchItem(
            id = id,
            title = title,
            aliases = aliases,
            path = path,
            platforms = SettingsSearchPlatforms(extension = extension, android = android)
        )
    }
}

internal fun parseSettingsSearchIndex(raw: Any?): SettingsSearchIndex {
    val obj = raw as? JSONObject
        ?: throw IllegalArgumentException("Invalid settings search index: unsupported version")
    if (obj.opt("version") != 1) {
        throw IllegalArgumentException("Invalid settings search index: unsupported version")
    }
    val items = obj.opt("items") as? JSONArray
        ?: throw IllegalArgumentException("Invalid settings search index: items must be an array")
    return SettingsSearchIndex(version = 1, items = parseSearchItems(items))
}

internal fun parseSettingsSearchIndexJson(json: String): SettingsSearchIndex =
    parseSettingsSearchIndex(JSONObject(json))

internal fun loadSettingsSearchIndex(context: Context): SettingsSearchIndex {
    val raw = context.assets.open("settings-search-index.json")
        .bufferedReader(Charsets.UTF_8)
        .use { it.readText() }
    return parseSettingsSearchIndexJson(raw)
}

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
    val normalized = query.trim().lowercase(Locale.ROOT)
    if (normalized.isEmpty()) return emptyList()
    return normalized.split(Regex("\\s+"))
        .filter { it.isNotEmpty() }
        .distinct()
}

private fun tokenTier(entry: ResolvedSettingsSearchEntry, token: String): Int? {
    val title = entry.title.lowercase(Locale.ROOT)
    if (title == token) return 0
    if (title.startsWith(token)) return 1
    if (title.contains(token)) return 2
    if (entry.item.aliases.any { it.lowercase(Locale.ROOT).contains(token) }) return 3
    if (entry.path.any { it.lowercase(Locale.ROOT).contains(token) }) return 4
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
    val lower = text.lowercase(Locale.ROOT)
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
