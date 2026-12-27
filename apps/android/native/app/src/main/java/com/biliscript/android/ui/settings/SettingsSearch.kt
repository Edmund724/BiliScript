package com.biliscript.android.ui.settings

import com.biliscript.mobile.settings.SettingsSearchPlatformMeta
import com.biliscript.mobile.settings.SettingsSearchPlatforms
import com.biliscript.mobile.settings.SettingsSearchItem
import com.biliscript.mobile.settings.SettingsSearchIndex
import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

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
