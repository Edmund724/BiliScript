package com.biliscript.mobile.core

import kotlin.math.abs
import kotlin.math.floor
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull

private const val JS_NUMBER_EPSILON = 2.220446049250313e-16
private const val HOUR_SECONDS = 3600.0
private const val YOUTUBE_STORAGE_KEY_PREFIX = "yt~"

private val invalidFileCharsRegex = Regex("""[\\/:*?"<>|\u0000-\u001f]""")
private val multiDotRegex = Regex("""\.{2,}""")
private val multiSpaceRegex = Regex("""\s+""")
private val edgeDotRegex = Regex("""^\.+|\.+$""")
private val trailingDotSpaceRegex = Regex("""[. ]+$""")
private val crlfRegex = Regex("""\r\n?""")
private val blankLinesRegex = Regex("""\n(?:[ \t]*\n)+""")
private val ytEscapeRegex = Regex("""~([tu])""")

private fun JsonObject.str(key: String): String =
    (get(key) as? JsonPrimitive)?.takeIf { it.isString }?.content.orEmpty()

private fun JsonObject.num(key: String): Double =
    (get(key) as? JsonPrimitive)?.takeUnless { it.isString }?.doubleOrNull?.takeIf { it.isFinite() } ?: 0.0

private fun JsonObject.numOrNull(key: String): Double? =
    (get(key) as? JsonPrimitive)?.takeUnless { it.isString }?.doubleOrNull?.takeIf { it.isFinite() }

private fun decodeVideoStorageBvid(storedBvid: String): String {
    val raw = storedBvid.trim()
    if (!raw.startsWith(YOUTUBE_STORAGE_KEY_PREFIX) || raw.length <= YOUTUBE_STORAGE_KEY_PREFIX.length) return raw
    return raw.substring(YOUTUBE_STORAGE_KEY_PREFIX.length).replace(ytEscapeRegex) { match ->
        if (match.groupValues[1] == "u") "_" else "~"
    }
}

private fun fileSegment(value: String): String =
    value.replace(invalidFileCharsRegex, "_")
        .replace(multiDotRegex, ".")
        .replace(multiSpaceRegex, " ")
        .trim()
        .replace(edgeDotRegex, "")
        .trim()

private fun formatTimestamp(seconds: Double, forSrt: Boolean): String {
    val millis = seconds * 1000.0
    val msTotal = maxOf(0L, floor(millis + abs(millis) * JS_NUMBER_EPSILON).toLong())
    val hour = msTotal / 3_600_000L
    val minute = (msTotal % 3_600_000L) / 60_000L
    val second = (msTotal % 60_000L) / 1_000L
    val ms = msTotal % 1_000L
    val hh = hour.toString().padStart(2, '0')
    val mm = minute.toString().padStart(2, '0')
    val ss = second.toString().padStart(2, '0')
    val mmm = ms.toString().padStart(3, '0')
    return if (forSrt) "$hh:$mm:$ss,$mmm" else "$hh:$mm:$ss.$mmm"
}

private fun formatSubtitleClock(seconds: Double, withHours: Boolean): String {
    val total = maxOf(0L, floor(seconds).toLong())
    val second = total % 60L
    if (!withHours) {
        return "${total / 60L}:${second.toString().padStart(2, '0')}"
    }
    val minute = (total % 3600L) / 60L
    return "${total / 3600L}:${minute.toString().padStart(2, '0')}:${second.toString().padStart(2, '0')}"
}

private fun prefixWithinUtf8Bytes(text: String, maxBytes: Int): String {
    if (maxBytes <= 0 || text.isEmpty()) return ""
    var bytes = 0
    var index = 0
    while (index < text.length) {
        val ch = text[index]
        val stepChars: Int
        val stepBytes: Int
        if (ch.isHighSurrogate() && index + 1 < text.length && text[index + 1].isLowSurrogate()) {
            stepChars = 2
            stepBytes = 4
        } else {
            stepChars = 1
            val code = ch.code
            stepBytes = when {
                code <= 0x7F -> 1
                code <= 0x7FF -> 2
                else -> 3
            }
        }
        if (bytes + stepBytes > maxBytes) break
        bytes += stepBytes
        index += stepChars
    }
    return text.substring(0, index)
}

internal fun subtitleFileNameFromJson(inputJson: String, fallbackLocalDate: String): String {
    val input = Json.parseToJsonElement(inputJson) as JsonObject
    val site = input.str("site")
    val fallback = if (site == "youtube") "youtube-subtitle" else "bilibili-subtitle"
    val title = fileSegment(input.str("title"))
        .ifEmpty { fileSegment(decodeVideoStorageBvid(input.str("bvid"))) }
        .ifEmpty { fallback }
    val includeDate = (input["includeDateInFilename"] as? JsonPrimitive)?.booleanOrNull == true
    val date = if (includeDate) {
        (fileSegment(input.str("uploadDate")).ifEmpty { fallbackLocalDate }) + "-"
    } else ""
    val lang = fileSegment(input.str("language")).ifEmpty { "subtitle" }
    val extension = input.str("extension")
    val maxChars = 120
    val maxBytes = 240
    var suffix = ".$lang.$extension"
    if (suffix.length > maxChars - 2 || suffix.encodeToByteArray().size > maxBytes - 4) {
        suffix = ".subtitle.$extension"
    }
    val rawStem = (date + title).take(maxOf(0, maxChars - suffix.length))
    val stem = if (rawStem.isNotEmpty() && rawStem.last().isHighSurrogate()) {
        rawStem.substring(0, rawStem.length - 1)
    } else rawStem
    val budget = maxBytes - suffix.encodeToByteArray().size
    return prefixWithinUtf8Bytes(stem, budget).replace(trailingDotSpaceRegex, "") + suffix
}

internal fun renderSubtitleBatchFromJson(inputJson: String): String {
    val input = Json.parseToJsonElement(inputJson) as JsonObject
    val extension = input.str("extension")
    val body = input["body"] as? JsonArray ?: JsonArray(emptyList())
    val offset = (input["offset"] as? JsonPrimitive)?.intOrNull ?: 0
    val includeTimestamp = (input["includeTimestampInBody"] as? JsonPrimitive)?.booleanOrNull == true
    val maxTime = input.numOrNull("maxTime")

    return when (extension) {
        "srt" -> {
            val text = body.mapIndexed { index, element ->
                val item = element as? JsonObject ?: JsonObject(emptyMap())
                val from = formatTimestamp(item.num("from"), true)
                val to = formatTimestamp(item.num("to"), true)
                val cue = item.str("content").trim()
                "${offset + index + 1}\n$from --> $to\n$cue"
            }.joinToString("\n\n")
            if (offset > 0 && text.isNotEmpty()) "\n\n$text" else text
        }
        "vtt" -> {
            val cues = buildList {
                for (element in body) {
                    val item = element as? JsonObject ?: continue
                    val cue = item.str("content").trim()
                    if (cue.isEmpty()) continue
                    val from = formatTimestamp(item.num("from"), false)
                    val to = formatTimestamp(item.num("to"), false)
                    val payload = cue
                        .replace(crlfRegex, "\n")
                        .replace(blankLinesRegex, "\n")
                        .replace("&", "&amp;")
                        .replace("<", "&lt;")
                        .replace(">", "&gt;")
                    add("$from --> $to\n$payload")
                }
            }
            if (cues.isEmpty()) "" else "${if (offset > 0) "" else "WEBVTT"}\n\n${cues.joinToString("\n\n")}"
        }
        "txt" -> {
            val withHours = if (maxTime != null) {
                maxTime >= HOUR_SECONDS
            } else {
                body.any { element ->
                    val item = element as? JsonObject ?: return@any false
                    item.num("from") >= HOUR_SECONDS || item.num("to") >= HOUR_SECONDS
                }
            }
            val text = body.mapNotNull { element ->
                val item = element as? JsonObject ?: return@mapNotNull null
                val cue = item.str("content").trim()
                if (cue.isEmpty()) return@mapNotNull null
                if (includeTimestamp) "${formatSubtitleClock(item.num("from"), withHours)} $cue" else cue
            }.joinToString("\n")
            if (offset > 0 && text.isNotEmpty()) "\n$text" else text
        }
        else -> error("不支持字幕格式 $extension，请重新选择导出格式。")
    }
}
