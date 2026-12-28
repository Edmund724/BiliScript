package com.biliscript.android.ui.widgets

import com.biliscript.android.ReaderHost
import com.biliscript.mobile.core.AnkiExportPayload
import com.biliscript.mobile.core.decodeAnkiExportPayload
import com.biliscript.mobile.core.decodeNativeWidgetResult
import com.biliscript.mobile.core.encodeNativeCardsJson
import com.biliscript.mobile.widgets.NativeCardsData
import com.biliscript.mobile.widgets.NativeWidgetKind
import com.biliscript.mobile.widgets.NativeWidgetResult
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

internal const val ANKI_TSV_MIME_TYPE: String = "text/tab-separated-values"

internal typealias AnkiExport = AnkiExportPayload

internal suspend fun ReaderHost.parseNativeWidgetBlock(
    kind: NativeWidgetKind,
    rawText: String
): NativeWidgetResult = withContext(Dispatchers.Default) {
    val args = JSONArray().put(kind.wireName).put(rawText)
    decodeNativeWidgetResult(dispatch("parseNativeWidgetBlock", args))
}

internal suspend fun ReaderHost.buildAnkiExport(
    data: NativeCardsData,
    videoTitle: String
): AnkiExport = withContext(Dispatchers.Default) {
    val args = JSONArray().put(JSONObject(encodeNativeCardsJson(data))).put(videoTitle)
    decodeAnkiExportPayload(dispatch("buildAnkiExport", args))
}
