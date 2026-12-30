package com.biliscript.android

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.longOrNull
import org.json.JSONArray
import org.json.JSONObject

internal val workerJson = Json {
    ignoreUnknownKeys = true
    coerceInputValues = true
    encodeDefaults = true
    explicitNulls = false
}

internal object WorkerScript {
    private const val INPUT = "JSON.parse(__winterInput())"

    fun call(target: String, then: String = "JSON.stringify"): String =
        "$target(...$INPUT).then($then)"

    fun callSingle(target: String, then: String = "JSON.stringify"): String =
        "$target($INPUT).then($then)"

    fun quote(value: String): String = JsonPrimitive(value).toString()
}

internal fun parseWorkerElement(raw: String): JsonElement = workerJson.parseToJsonElement(raw)

internal fun parseWorkerObject(raw: String): JsonObject =
    parseWorkerElement(raw) as? JsonObject ?: error("Expected JSON object from worker")

internal inline fun <reified T> decodeWorker(raw: String): T = workerJson.decodeFromString(raw)

internal inline fun <reified T> decodeWorker(element: JsonElement): T = workerJson.decodeFromJsonElement(element)

internal fun JsonElement.toJsonText(): String =
    workerJson.encodeToString(JsonElement.serializer(), this)

internal fun JsonObject.stringOrNull(key: String): String? {
    val primitive = this[key] as? JsonPrimitive ?: return null
    return if (primitive.isString) primitive.content else null
}

internal fun JsonObject.booleanOrNull(key: String): Boolean? =
    (this[key] as? JsonPrimitive)?.takeUnless { it is JsonNull }?.booleanOrNull

internal fun JsonElement.toOrgJsonValue(): Any = when (this) {
    JsonNull -> JSONObject.NULL
    is JsonObject -> JSONObject(toString())
    is JsonArray -> JSONArray(toString())
    is JsonPrimitive -> when {
        isString -> content
        booleanOrNull != null -> checkNotNull(booleanOrNull)
        longOrNull != null -> checkNotNull(longOrNull)
        doubleOrNull != null -> checkNotNull(doubleOrNull)
        else -> content
    }
}

internal fun JsonElement.toOrgJsonObject(): JSONObject = JSONObject(toString())

internal fun JsonArray.toOrgJsonArray(): JSONArray = JSONArray(toString())

internal fun JSONObject.toWorkerJsonObject(): JsonObject =
    workerJson.parseToJsonElement(toString()) as JsonObject
