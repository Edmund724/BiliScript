package com.biliscript.mobile.core

import com.biliscript.mobile.settings.SettingsSearchIndex
import com.biliscript.mobile.settings.SettingsSearchItem
import com.biliscript.mobile.settings.SettingsSearchPlatformMeta
import com.biliscript.mobile.settings.SettingsSearchPlatforms
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull

internal val SETTINGS_SEARCH_CAPABILITIES = setOf(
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

private fun JsonElement?.asStrictString(): String? =
    (this as? JsonPrimitive)?.takeIf { it.isString }?.content

private fun JsonElement?.asStrictStringList(): List<String>? {
    val array = this as? JsonArray ?: return null
    val result = ArrayList<String>(array.size)
    for (item in array) {
        result += item.asStrictString() ?: return null
    }
    return result
}

private fun parsePlatformMetaStrict(raw: JsonElement?): SettingsSearchPlatformMeta? {
    val obj = raw as? JsonObject ?: return null
    val optionalKeys = listOf("view", "section", "segment", "capability", "title")
    for (key in optionalKeys) {
        if (key in obj && obj[key].asStrictString() == null) return null
    }
    val capability = obj["capability"].asStrictString()
    if (capability != null && capability !in SETTINGS_SEARCH_CAPABILITIES) return null
    val path = if ("path" in obj) {
        obj["path"].asStrictStringList() ?: return null
    } else {
        null
    }
    return SettingsSearchPlatformMeta(
        view = obj["view"].asStrictString(),
        section = obj["section"].asStrictString(),
        segment = obj["segment"].asStrictString(),
        capability = capability,
        title = obj["title"].asStrictString(),
        path = path
    )
}

internal fun parseSettingsSearchIndexStrict(json: String): SettingsSearchIndex {
    val root = runCatching { Json.parseToJsonElement(json) }.getOrNull() as? JsonObject
        ?: throw IllegalArgumentException("Invalid settings search index: unsupported version")
    val versionPrim = root["version"] as? JsonPrimitive
    if (versionPrim == null || versionPrim.isString || versionPrim.intOrNull != 1) {
        throw IllegalArgumentException("Invalid settings search index: unsupported version")
    }
    val itemsArray = root["items"] as? JsonArray
        ?: throw IllegalArgumentException("Invalid settings search index: items must be an array")
    val seen = HashSet<String>(itemsArray.size)
    val items = itemsArray.map { rawEntry ->
        val entry = rawEntry as? JsonObject
            ?: throw IllegalArgumentException("Invalid settings search index: item must be an object")
        val id = entry["id"].asStrictString()
        if (id == null || id.trim().isEmpty()) {
            throw IllegalArgumentException("Invalid settings search index: id is required")
        }
        if (!seen.add(id)) {
            throw IllegalArgumentException("Invalid settings search index: duplicate id $id")
        }
        val title = entry["title"].asStrictString()
        if (title == null || title.trim().isEmpty()) {
            throw IllegalArgumentException("Invalid settings search index: title missing for $id")
        }
        val aliases = entry["aliases"].asStrictStringList()
            ?: throw IllegalArgumentException("Invalid settings search index: aliases invalid for $id")
        val path = entry["path"].asStrictStringList()
            ?: throw IllegalArgumentException("Invalid settings search index: path invalid for $id")
        val platforms = entry["platforms"] as? JsonObject
            ?: throw IllegalArgumentException("Invalid settings search index: platforms missing for $id")

        val hasExtension = "extension" in platforms
        val extension = if (hasExtension) parsePlatformMetaStrict(platforms["extension"]) else null
        if (hasExtension && extension == null) {
            throw IllegalArgumentException("Invalid settings search index: extension metadata invalid for $id")
        }
        val hasAndroid = "android" in platforms
        val android = if (hasAndroid) parsePlatformMetaStrict(platforms["android"]) else null
        if (hasAndroid && android == null) {
            throw IllegalArgumentException("Invalid settings search index: android metadata invalid for $id")
        }
        val hasIos = "ios" in platforms
        val ios = if (hasIos) parsePlatformMetaStrict(platforms["ios"]) else null
        if (hasIos && ios == null) {
            throw IllegalArgumentException("Invalid settings search index: ios metadata invalid for $id")
        }
        if (extension == null && android == null && ios == null) {
            throw IllegalArgumentException("Invalid settings search index: no platform metadata for $id")
        }
        SettingsSearchItem(
            id = id,
            title = title,
            aliases = aliases,
            path = path,
            platforms = SettingsSearchPlatforms(extension = extension, android = android, ios = ios)
        )
    }
    return SettingsSearchIndex(version = 1, items = items)
}
