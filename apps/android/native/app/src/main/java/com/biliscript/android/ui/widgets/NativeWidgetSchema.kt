package com.biliscript.android.ui.widgets

import com.biliscript.android.ReaderHost
import com.biliscript.mobile.widgets.NativeCardsData
import com.biliscript.mobile.widgets.NativeWidgetKind
import com.biliscript.mobile.widgets.NativeWidgetResult
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import org.json.JSONArray
import org.json.JSONObject

internal const val ANKI_TSV_MIME_TYPE: String = "text/tab-separated-values"

@Serializable
internal data class AnkiExport(val filename: String, val content: String)

private val widgetJson = Json {
    classDiscriminator = "kind"
    encodeDefaults = true
    explicitNulls = false
}

internal suspend fun ReaderHost.parseNativeWidgetBlock(
    kind: NativeWidgetKind,
    rawText: String
): NativeWidgetResult = withContext(Dispatchers.Default) {
    val args = JSONArray().put(kind.wireName).put(rawText)
    widgetJson.decodeFromString<NativeWidgetResult>(dispatch("parseNativeWidgetBlock", args))
}

internal suspend fun ReaderHost.buildAnkiExport(
    data: NativeCardsData,
    videoTitle: String
): AnkiExport = withContext(Dispatchers.Default) {
    val args = JSONArray().put(JSONObject(widgetJson.encodeToString(data))).put(videoTitle)
    widgetJson.decodeFromString<AnkiExport>(dispatch("buildAnkiExport", args))
}
