package com.biliscript.android.ui.settings

import android.content.Context
import com.biliscript.mobile.core.parseSettingsSearchIndexStrict
import com.biliscript.mobile.settings.SettingsSearchIndex
import org.json.JSONObject

internal fun parseSettingsSearchIndex(raw: Any?): SettingsSearchIndex {
    val obj = raw as? JSONObject
        ?: throw IllegalArgumentException("Invalid settings search index: unsupported version")
    return parseSettingsSearchIndexStrict(obj.toString())
}

internal fun parseSettingsSearchIndexJson(json: String): SettingsSearchIndex =
    parseSettingsSearchIndexStrict(json)

internal fun loadSettingsSearchIndex(context: Context): SettingsSearchIndex {
    val raw = context.assets.open("settings-search-index.json")
        .bufferedReader(Charsets.UTF_8)
        .use { it.readText() }
    return parseSettingsSearchIndexJson(raw)
}
