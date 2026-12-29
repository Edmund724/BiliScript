package com.biliscript.mobile.core

import com.biliscript.mobile.chat.ChatFrame
import com.biliscript.mobile.chat.ChatImageAttachment
import com.biliscript.mobile.chat.ChatQuoteAttachment
import com.biliscript.mobile.chat.ChatSearchSourceItem
import com.biliscript.mobile.chat.ChatTextAttachment
import com.biliscript.mobile.chat.ChatToolStep
import com.biliscript.mobile.chat.OverviewFrame
import com.biliscript.mobile.reader.OfficialSummary
import com.biliscript.mobile.reader.OverviewChapter
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

internal val mobileCoreJson = Json {
    ignoreUnknownKeys = true
    coerceInputValues = true
}

private val EMPTY_JSON_OBJECT = buildJsonObject {}

internal fun parseJsonElementOrNull(raw: String): JsonElement? =
    runCatching { mobileCoreJson.parseToJsonElement(raw) }.getOrNull()

internal fun parseJsonObjectOrNull(raw: String): JsonObject? =
    parseJsonElementOrNull(raw) as? JsonObject

internal fun JsonObject.optRawString(key: String): String? {
    val primitive = this[key] as? JsonPrimitive ?: return null
    if (primitive is JsonNull) return null
    return primitive.contentOrNull
}

internal fun JsonObject.optNonBlankString(key: String): String? =
    optRawString(key)?.takeIf { it.isNotBlank() }

internal fun JsonObject.optFiniteDouble(key: String): Double? {
    val primitive = this[key] as? JsonPrimitive ?: return null
    if (primitive is JsonNull) return null
    val value = primitive.doubleOrNull ?: primitive.contentOrNull?.trim()?.toDoubleOrNull() ?: return null
    return value.takeIf { it.isFinite() }
}

internal fun JsonObject.optLongFlexible(key: String): Long? {
    val primitive = this[key] as? JsonPrimitive ?: return null
    if (primitive is JsonNull) return null
    return primitive.longOrNull
        ?: primitive.contentOrNull?.trim()?.toLongOrNull()
        ?: primitive.doubleOrNull?.takeIf { it.isFinite() }?.toLong()
}

internal fun JsonObject.optIntFlexible(key: String): Int? =
    optLongFlexible(key)?.toInt()

internal fun JsonObject.optBooleanOrFalse(key: String): Boolean {
    val primitive = this[key] as? JsonPrimitive ?: return false
    if (primitive is JsonNull) return false
    return primitive.booleanOrNull ?: primitive.contentOrNull?.trim()?.equals("true", ignoreCase = true) ?: false
}

internal fun extractUrlDisplayHost(rawUrl: String): String {
    val trimmed = rawUrl.trim()
    val schemeSep = trimmed.indexOf("://")
    if (schemeSep <= 0) return ""
    val authority = trimmed.substring(schemeSep + 3)
        .substringBefore('/')
        .substringBefore('?')
        .substringBefore('#')
        .substringAfterLast('@')
    if (authority.isBlank()) return ""
    val host = if (authority.startsWith('[')) {
        val close = authority.indexOf(']')
        if (close > 1) authority.substring(0, close + 1) else authority
    } else {
        authority.substringBefore(':')
    }
    return host.removePrefix("www.")
}

internal fun buildChatSearchSource(
    title: String,
    url: String,
    snippet: String = "",
    paid: Boolean = false
): ChatSearchSourceItem {
    val displayDomain = extractUrlDisplayHost(url).ifBlank { url }
    return ChatSearchSourceItem(
        title = title,
        url = url,
        snippet = snippet,
        paid = paid,
        displayDomain = displayDomain
    )
}

internal fun decodeChatSearchSource(obj: JsonObject): ChatSearchSourceItem? {
    val url = obj.optRawString("url").orEmpty().trim()
    val title = obj.optRawString("title").orEmpty().trim()
    val snippet = obj.optRawString("snippet").orEmpty().trim()
    if (url.isEmpty() && title.isEmpty()) return null
    return buildChatSearchSource(
        title = title.ifBlank { url },
        url = url,
        snippet = snippet,
        paid = obj.optBooleanOrFalse("paid")
    )
}

internal fun decodeChatSearchSources(element: JsonElement?): List<ChatSearchSourceItem> {
    val array = element as? JsonArray ?: return emptyList()
    return array.mapNotNull { item ->
        (item as? JsonObject)?.let(::decodeChatSearchSource)
    }
}

internal fun decodeChatSearchSourcesFromToolContent(content: String): List<ChatSearchSourceItem> {
    val trimmed = content.trim()
    if (trimmed.isEmpty()) return emptyList()
    val parsed = parseJsonElementOrNull(trimmed) ?: return emptyList()
    if (parsed is JsonArray) return decodeChatSearchSources(parsed)
    val obj = parsed as? JsonObject ?: return emptyList()
    val sources = decodeChatSearchSources(obj["sources"])
    if (sources.isNotEmpty()) return sources
    val url = obj.optNonBlankString("url")?.trim() ?: return emptyList()
    return listOf(
        buildChatSearchSource(
            title = obj.optNonBlankString("title")?.trim() ?: url,
            url = url,
            snippet = obj.optRawString("snippet").orEmpty().trim(),
            paid = obj.optBooleanOrFalse("paid")
        )
    )
}

internal fun encodeChatSearchSource(
    source: ChatSearchSourceItem,
    omitFalsePaid: Boolean = false
): JsonObject = buildJsonObject {
    put("title", source.title)
    put("url", source.url)
    put("snippet", source.snippet)
    if (!omitFalsePaid || source.paid) put("paid", source.paid)
}

internal fun decodeSuggestedQuestions(obj: JsonObject, distinct: Boolean = false): List<String> {
    val items = obj["questions"] as? JsonArray ?: return emptyList()
    val parsed = items.mapNotNull { element ->
        val primitive = element as? JsonPrimitive ?: return@mapNotNull null
        if (!primitive.isString) return@mapNotNull null
        primitive.content.trim().takeIf { it.isNotEmpty() }
    }
    return if (distinct) parsed.distinct() else parsed
}

internal fun decodeChatToolStep(
    obj: JsonObject,
    fallbackIndex: Int = 0,
    fallbackIdPrefix: String = "tool"
): ChatToolStep {
    val name = obj.optNonBlankString("name") ?: "web_search"
    val id = obj.optNonBlankString("id") ?: "${fallbackIdPrefix}_${fallbackIndex}_${name}"
    val query = obj.optNonBlankString("query")
        ?: (obj["args"] as? JsonObject)?.optNonBlankString("query")
    val status = obj.optNonBlankString("status") ?: "done"
    val sources = decodeChatSearchSources(obj["sources"])
    return ChatToolStep(
        id = id,
        name = name,
        query = query,
        status = status,
        sources = sources
    )
}

internal fun decodeChatToolSteps(
    element: JsonElement?,
    fallbackIdPrefix: String = "tool"
): List<ChatToolStep> {
    val array = element as? JsonArray ?: return emptyList()
    return buildList(array.size) {
        array.forEachIndexed { index, item ->
            (item as? JsonObject)?.let {
                add(decodeChatToolStep(it, fallbackIndex = index, fallbackIdPrefix = fallbackIdPrefix))
            }
        }
    }
}

internal fun encodeChatToolStep(
    step: ChatToolStep,
    omitFalsePaid: Boolean = false
): JsonObject = buildJsonObject {
    put("id", step.id)
    put("name", step.name)
    if (!step.query.isNullOrBlank()) put("query", step.query)
    put("status", step.status)
    if (step.sources.isNotEmpty()) {
        putJsonArray("sources") {
            step.sources.forEach { add(encodeChatSearchSource(it, omitFalsePaid = omitFalsePaid)) }
        }
    }
}

internal fun decodeChatQuote(element: JsonElement?): ChatQuoteAttachment? {
    val obj = element as? JsonObject ?: return null
    val text = obj.optRawString("text").orEmpty().trim()
    if (text.isEmpty()) return null
    return ChatQuoteAttachment(
        text = text,
        secondaryText = obj.optRawString("secondaryText")?.trim()?.takeIf { it.isNotEmpty() },
        startSec = obj.optFiniteDouble("startSec"),
        endSec = obj.optFiniteDouble("endSec"),
        sourceLabel = obj.optRawString("sourceLabel").orEmpty(),
        sourceRole = obj.optNonBlankString("sourceRole")
    )
}

internal fun encodeChatQuote(
    quote: ChatQuoteAttachment,
    defaultAssistantRole: Boolean = false
): JsonObject = buildJsonObject {
    put("text", quote.text)
    if (!quote.secondaryText.isNullOrBlank()) put("secondaryText", quote.secondaryText)
    quote.startSec?.let { put("startSec", it) }
    quote.endSec?.let { put("endSec", it) }
    if (quote.sourceLabel.isNotBlank()) put("sourceLabel", quote.sourceLabel)
    val wireRole = if (defaultAssistantRole) {
        when (quote.sourceRole) {
            "user", "assistant" -> quote.sourceRole
            else -> if (quote.startSec == null) "assistant" else null
        }
    } else {
        quote.sourceRole
    }
    wireRole?.let { put("sourceRole", it) }
}

internal fun decodeChatImage(obj: JsonObject, fallbackIndex: Int = 0): ChatImageAttachment? {
    val rawDataUrl = obj.optNonBlankString("dataUrl").orEmpty().trim()
    val rawData = obj.optNonBlankString("data").orEmpty().trim()
    val parsedMime: String
    val resolvedDataUrl: String
    val rawBase64: String
    when {
        rawDataUrl.startsWith("data:", ignoreCase = true) && rawDataUrl.contains(",") -> {
            val comma = rawDataUrl.indexOf(',')
            val header = rawDataUrl.substring(5, comma)
            parsedMime = obj.optNonBlankString("mime")
                ?: header.substringBefore(';').ifBlank { "image/webp" }
            rawBase64 = rawDataUrl.substring(comma + 1).trim()
            resolvedDataUrl = "data:$parsedMime;base64,$rawBase64"
        }
        rawData.isNotEmpty() -> {
            parsedMime = obj.optNonBlankString("mime") ?: "image/webp"
            rawBase64 = if (rawData.startsWith("data:", ignoreCase = true) && rawData.contains(",")) {
                rawData.substringAfter(',').trim()
            } else {
                rawData
            }
            resolvedDataUrl = "data:$parsedMime;base64,$rawBase64"
        }
        else -> return null
    }
    if (rawBase64.isEmpty()) return null
    val estimatedBytes = ((rawBase64.length * 3L) / 4L).coerceAtLeast(1L)
    val sizeBytes = (obj.optLongFlexible("sizeBytes") ?: obj.optLongFlexible("byteLength") ?: estimatedBytes)
        .coerceAtLeast(1L)
    val id = obj.optNonBlankString("id") ?: "img_${fallbackIndex}_${rawBase64.hashCode()}"
    val name = obj.optNonBlankString("name") ?: "图片 ${fallbackIndex + 1}"
    return ChatImageAttachment(
        id = id,
        name = name,
        mime = parsedMime,
        dataUrl = resolvedDataUrl,
        sizeBytes = sizeBytes
    )
}

internal fun encodeChatImage(image: ChatImageAttachment): JsonObject = buildJsonObject {
    put("id", image.id)
    put("name", image.name)
    put("mime", image.mime)
    put("data", image.rawBase64())
    put("sizeBytes", image.sizeBytes)
}

internal fun decodeChatTextAttachment(obj: JsonObject, fallbackIndex: Int = 0): ChatTextAttachment? {
    val name = obj.optNonBlankString("name")?.trim().orEmpty()
    if (name.isEmpty()) return null
    val text = obj.optRawString("content") ?: obj.optRawString("text") ?: return null
    val mime = obj.optNonBlankString("mime") ?: "text/plain"
    val fallbackBytes = text.encodeToByteArray().size.toLong().coerceAtLeast(1L)
    val sizeBytes = (obj.optLongFlexible("byteLength") ?: obj.optLongFlexible("sizeBytes") ?: fallbackBytes)
        .coerceAtLeast(1L)
    val id = obj.optNonBlankString("id") ?: "txt_${fallbackIndex}_${name.hashCode()}"
    return ChatTextAttachment(
        id = id,
        name = name,
        mime = mime,
        sizeBytes = sizeBytes,
        text = text
    )
}

internal fun encodeChatTextAttachment(
    file: ChatTextAttachment,
    includeSizeBytesAlias: Boolean = false
): JsonObject = buildJsonObject {
    put("id", file.id)
    put("name", file.name)
    put("mime", file.mime)
    put("byteLength", file.sizeBytes)
    if (includeSizeBytesAlias) put("sizeBytes", file.sizeBytes)
    put("content", file.text)
}

internal fun decodeOverviewChapter(obj: JsonObject): OverviewChapter = OverviewChapter(
    title = obj.optRawString("title").orEmpty(),
    timeSec = obj.optFiniteDouble("from")
        ?: obj.optFiniteDouble("timeSec")
        ?: obj.optFiniteDouble("timestampSeconds")
        ?: 0.0,
    summary = obj.optRawString("summary").orEmpty(),
    toSec = obj.optFiniteDouble("to"),
    source = obj.optRawString("source")
)

internal fun decodeOfficialSummary(raw: String): OfficialSummary? {
    val obj = parseJsonObjectOrNull(raw) ?: return null
    val summary = obj.optRawString("summary").orEmpty()
    val chapters = (obj["chapters"] as? JsonArray).orEmpty().mapNotNull { (it as? JsonObject)?.let(::decodeOverviewChapter) }
    if (summary.isBlank() && chapters.isEmpty()) return null
    return OfficialSummary(summary, chapters)
}

internal fun decodeOverviewFrame(
    payload: JsonObject,
    fallbackRequestId: String = ""
): OverviewFrame = OverviewFrame(
    requestId = payload.optRawString("requestId") ?: fallbackRequestId,
    text = payload.optRawString("text").orEmpty(),
    reset = payload.optBooleanOrFalse("reset"),
    chapter = (payload["chapter"] as? JsonObject)?.let(::decodeOverviewChapter),
    hasConclusion = payload.optBooleanOrFalse("hasConclusion")
)

internal fun decodeChatFrame(
    payload: JsonObject,
    event: JsonObject = payload["event"] as? JsonObject ?: EMPTY_JSON_OBJECT,
    fallbackRequestId: String = ""
): ChatFrame {
    val args = event["args"] as? JsonObject
    return ChatFrame(
        requestId = payload.optRawString("requestId") ?: fallbackRequestId,
        conversationId = payload.optRawString("conversationId").orEmpty(),
        processStartedAtMs = payload.optLongFlexible("processStartedAtMs")?.takeIf { it >= 0 },
        processElapsedMs = payload.optLongFlexible("processElapsedMs")?.takeIf { it >= 0 },
        eventType = event.optRawString("type").orEmpty(),
        data = event.optRawString("data").orEmpty(),
        toolName = event.optNonBlankString("name"),
        toolQuery = args?.optNonBlankString("query") ?: event.optNonBlankString("query"),
        code = event.optNonBlankString("code"),
        toolId = event.optNonBlankString("id"),
        toolStatus = event.optNonBlankString("status"),
        toolSources = decodeChatSearchSources(event["sources"]),
        questions = decodeSuggestedQuestions(event)
    )
}
