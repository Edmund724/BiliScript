package com.biliscript.mobile.core

import com.biliscript.mobile.widgets.NativeCardsData
import com.biliscript.mobile.widgets.NativeWidgetResult
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonObject

internal val MobileWidgetJson = Json {
    classDiscriminator = "kind"
    encodeDefaults = true
    explicitNulls = false
    ignoreUnknownKeys = true
}

@Serializable
internal data class AnkiExportPayload(val filename: String, val content: String)

internal fun decodeNativeWidgetResult(payload: String): NativeWidgetResult =
    MobileWidgetJson.decodeFromString(payload)

internal fun encodeNativeCardsJson(data: NativeCardsData): String =
    MobileWidgetJson.encodeToString(data)

internal fun encodeNativeCardsElement(data: NativeCardsData): JsonObject =
    MobileWidgetJson.encodeToJsonElement(data).jsonObject

internal fun decodeAnkiExportPayload(payload: String): AnkiExportPayload =
    MobileWidgetJson.decodeFromString(payload)
