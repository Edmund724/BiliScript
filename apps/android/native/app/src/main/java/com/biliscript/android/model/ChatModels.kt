package com.biliscript.android.model

import com.biliscript.mobile.chat.ChatReply
import com.biliscript.mobile.chat.ChatQuoteAttachment
import com.biliscript.mobile.chat.ChatSearchSourceItem
import com.biliscript.mobile.chat.ChatToolStep
import android.net.Uri
import androidx.compose.runtime.Immutable
import kotlinx.serialization.Serializable
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener
import java.util.UUID

@Serializable
private data class ChatToolArguments(
    val query: String? = null,
    val url: String? = null,
    val heading: String? = null
) {
    val label get() = query?.ifEmpty { null } ?: url?.ifEmpty { null } ?: heading?.ifEmpty { null }
}

private fun JSONObject.extraFields(known: Set<String>): JSONObject? {
    val extra = JSONObject()
    for (key in keys()) if (key !in known) extra.put(key, get(key))
    return extra.takeIf { it.length() > 0 }
}

@Immutable
internal data class ChatImageAttachment(
    val id: String,
    val name: String,
    val mime: String,
    val dataUrl: String,
    val sizeBytes: Long
) {
    fun rawBase64(): String {
        val commaIndex = dataUrl.indexOf(',')
        return if (dataUrl.startsWith("data:", ignoreCase = true) && commaIndex >= 0) {
            dataUrl.substring(commaIndex + 1).trim()
        } else {
            dataUrl.trim()
        }
    }

    fun toJson(): JSONObject {
        val base64 = rawBase64()
        return JSONObject().apply {
            put("id", id)
            put("name", name)
            put("mime", mime)
            put("data", base64)
            put("sizeBytes", sizeBytes)
        }
    }

    companion object {
        fun fromJson(json: JSONObject, fallbackIndex: Int = 0): ChatImageAttachment? {
            val rawDataUrl = json.optNullableString("dataUrl").orEmpty().trim()
            val rawData = json.optNullableString("data").orEmpty().trim()
            val parsedMime: String
            val resolvedDataUrl: String
            val rawBase64: String
            when {
                rawDataUrl.startsWith("data:", ignoreCase = true) && rawDataUrl.contains(",") -> {
                    val comma = rawDataUrl.indexOf(',')
                    val header = rawDataUrl.substring(5, comma)
                    parsedMime = json.optNullableString("mime")
                        ?: header.substringBefore(';').ifBlank { "image/webp" }
                    rawBase64 = rawDataUrl.substring(comma + 1).trim()
                    resolvedDataUrl = "data:$parsedMime;base64,$rawBase64"
                }
                rawData.isNotEmpty() -> {
                    parsedMime = json.optNullableString("mime") ?: "image/webp"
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
            val sizeBytes = json.optLongFlexible("sizeBytes", json.optLongFlexible("byteLength", estimatedBytes))
                .coerceAtLeast(1L)
            val id = json.optNullableString("id") ?: "img_${fallbackIndex}_${rawBase64.hashCode()}"
            val name = json.optNullableString("name") ?: "图片 ${fallbackIndex + 1}"
            return ChatImageAttachment(
                id = id,
                name = name,
                mime = parsedMime,
                dataUrl = resolvedDataUrl,
                sizeBytes = sizeBytes
            )
        }

        fun listFromJsonArray(array: JSONArray?): List<ChatImageAttachment> {
            if (array == null) return emptyList()
            return buildList(array.length()) {
                for (index in 0 until array.length()) {
                    array.optJSONObject(index)?.let { json ->
                        fromJson(json, fallbackIndex = index)?.let(::add)
                    }
                }
            }
        }
    }
}

@Immutable
internal data class ChatTextAttachment(
    val id: String,
    val name: String,
    val mime: String,
    val sizeBytes: Long,
    val text: String
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("id", id)
        put("name", name)
        put("mime", mime)
        put("byteLength", sizeBytes)
        put("sizeBytes", sizeBytes)
        put("content", text)
    }

    companion object {
        fun fromJson(json: JSONObject, fallbackIndex: Int = 0): ChatTextAttachment? {
            val name = json.optNullableString("name")?.trim().orEmpty()
            if (name.isEmpty()) return null
            val text = when {
                json.has("content") && !json.isNull("content") -> json.optString("content", "")
                json.has("text") && !json.isNull("text") -> json.optString("text", "")
                else -> return null
            }
            val mime = json.optNullableString("mime") ?: "text/plain"
            val fallbackBytes = text.toByteArray(Charsets.UTF_8).size.toLong().coerceAtLeast(1L)
            val sizeBytes = json.optLongFlexible("byteLength", json.optLongFlexible("sizeBytes", fallbackBytes))
                .coerceAtLeast(1L)
            val id = json.optNullableString("id") ?: "txt_${fallbackIndex}_${name.hashCode()}"
            return ChatTextAttachment(
                id = id,
                name = name,
                mime = mime,
                sizeBytes = sizeBytes,
                text = text
            )
        }

        fun listFromJsonArray(array: JSONArray?): List<ChatTextAttachment> {
            if (array == null) return emptyList()
            return buildList(array.length()) {
                for (index in 0 until array.length()) {
                    array.optJSONObject(index)?.let { json ->
                        fromJson(json, fallbackIndex = index)?.let(::add)
                    }
                }
            }
        }
    }
}

private fun ChatQuoteAttachment.toJson(): JSONObject = JSONObject().apply {
    put("text", text)
    if (!secondaryText.isNullOrBlank()) put("secondaryText", secondaryText)
    if (startSec != null) put("startSec", startSec)
    if (endSec != null) put("endSec", endSec)
    if (sourceLabel.isNotBlank()) put("sourceLabel", sourceLabel)
    val wireRole = when (sourceRole) {
        "user", "assistant" -> sourceRole
        else -> if (startSec == null) "assistant" else null
    }
    if (wireRole != null) put("sourceRole", wireRole)
}

private fun readChatQuote(json: JSONObject?): ChatQuoteAttachment? {
    if (json == null) return null
    val text = json.optStringOrDefault("text", "").trim()
    if (text.isEmpty()) return null
    val startSec = json.optDoubleOrNull("startSec")
    val endSec = json.optDoubleOrNull("endSec")
    val secondaryText = json.optNullableString("secondaryText")?.trim()?.takeIf { it.isNotEmpty() }
    val sourceRole = json.optNullableString("sourceRole")
    val sourceLabel = json.optNullableString("sourceLabel").orEmpty()
    return ChatQuoteAttachment(
        text = text,
        secondaryText = secondaryText,
        startSec = startSec,
        endSec = endSec,
        sourceLabel = sourceLabel,
        sourceRole = sourceRole
    )
}

internal fun JSONObject.suggestedQuestions(): List<String> {
    val items = optJSONArray("questions") ?: return emptyList()
    return (0 until items.length()).mapNotNull { index ->
        (items.opt(index) as? String)?.trim()?.takeIf { it.isNotEmpty() }
    }.distinct()
}

internal fun chatSearchSource(title: String, url: String, snippet: String = "", paid: Boolean = false): ChatSearchSourceItem {
    val host = runCatching { Uri.parse(url).host.orEmpty() }.getOrDefault("")
    return ChatSearchSourceItem(title, url, snippet, paid, host.removePrefix("www.").ifBlank { url })
}

private fun ChatSearchSourceItem.toJson(): JSONObject = JSONObject().apply {
    put("title", title)
    put("url", url)
    put("snippet", snippet)
    if (paid) put("paid", true)
}

private fun readChatSource(json: JSONObject): ChatSearchSourceItem? {
    val url = json.optStringOrDefault("url", "").trim()
    val title = json.optStringOrDefault("title", "").trim()
    val snippet = json.optStringOrDefault("snippet", "").trim()
    if (url.isEmpty() && title.isEmpty()) return null
    return chatSearchSource(
        title = title.ifBlank { url },
        url = url,
        snippet = snippet,
        paid = json.optBooleanOrDefault("paid", false)
    )
}

internal fun readChatSources(array: JSONArray?): List<ChatSearchSourceItem> {
    if (array == null) return emptyList()
    return buildList(array.length()) {
        for (index in 0 until array.length()) {
            array.optJSONObject(index)?.let { readChatSource(it)?.let(::add) }
        }
    }
}

private fun sourcesFromToolContent(content: String): List<ChatSearchSourceItem> {
    val trimmed = content.trim()
    if (trimmed.isEmpty()) return emptyList()
    val value = runCatching { JSONTokener(trimmed).nextValue() }.getOrNull()
    if (value is JSONArray) return readChatSources(value)
    if (value !is JSONObject) return emptyList()
    val sources = readChatSources(value.optJSONArray("sources"))
    if (sources.isNotEmpty()) return sources
    val url = value.optNullableString("url")?.takeIf { it.isNotBlank() } ?: return emptyList()
    return listOf(
        chatSearchSource(
            title = value.optNullableString("title") ?: url,
            url = url,
            snippet = value.optStringOrDefault("snippet", ""),
            paid = value.optBooleanOrDefault("paid", false)
        )
    )
}

private fun ChatToolStep.toJson(): JSONObject = JSONObject().apply {
    put("id", id)
    put("name", name)
    if (!query.isNullOrBlank()) put("query", query)
    put("status", status)
    if (sources.isNotEmpty()) {
        put("sources", JSONArray().apply { sources.forEach { put(it.toJson()) } })
    }
}

private fun readToolStep(json: JSONObject, fallbackIndex: Int = 0): ChatToolStep {
    val name = json.optStringOrDefault("name", "web_search")
    val id = json.optNullableString("id") ?: "tool_${fallbackIndex}_${name}"
    val query = json.optNullableString("query")
        ?: json.optJSONObject("args")?.optNullableString("query")
    val status = json.optStringOrDefault("status", "done")
    val sources = readChatSources(json.optJSONArray("sources"))
    return ChatToolStep(
        id = id,
        name = name,
        query = query,
        status = status,
        sources = sources
    )
}

internal fun readToolSteps(array: JSONArray?): List<ChatToolStep> {
    if (array == null) return emptyList()
    return buildList(array.length()) {
        for (index in 0 until array.length()) {
            array.optJSONObject(index)?.let { add(readToolStep(it, fallbackIndex = index)) }
        }
    }
}

@Immutable
internal data class ChatMessageRecord(
    val id: String,
    val role: String,
    override val content: String,
    val userInput: String? = null,
    override val thinking: String? = null,
    override val toolSteps: List<ChatToolStep> = emptyList(),
    val images: List<ChatImageAttachment> = emptyList(),
    val attachments: List<ChatTextAttachment> = emptyList(),
    val quote: ChatQuoteAttachment? = null,
    override val stopped: Boolean = false,
    val rawExtraJson: JSONObject? = null,
    override val processElapsedMs: Long? = null,
    val questions: List<String> = emptyList()
) : ChatReply {
    fun displayUserText(): String {
        if (!userInput.isNullOrBlank()) return userInput
        val trimmed = content.trim()
        if (quote != null) {
            val prefix = quote.toPromptPrefix()
            if (prefix.isNotEmpty() && trimmed.startsWith(prefix.trim())) {
                return trimmed.removePrefix(prefix.trim()).trim()
            }
            val quoteEndTag = "</quoted_message>"
            val tagIdx = trimmed.indexOf(quoteEndTag)
            if (tagIdx >= 0) {
                return trimmed.substring(tagIdx + quoteEndTag.length).trim()
            }
        }
        return trimmed
    }

    fun toJson(): JSONObject {
        val obj = rawExtraJson?.let { JSONObject(it.toString()) } ?: JSONObject()
        obj.put("id", id)
        obj.put("role", role)
        obj.put("content", content)
        if (!userInput.isNullOrBlank()) obj.put("userInput", userInput) else obj.remove("userInput")
        if (!thinking.isNullOrBlank()) obj.put("thinking", thinking) else obj.remove("thinking")
        if (toolSteps.isNotEmpty()) {
            obj.put("toolSteps", JSONArray().apply { toolSteps.forEach { put(it.toJson()) } })
        } else {
            obj.remove("toolSteps")
        }
        if (images.isNotEmpty()) {
            obj.put("images", JSONArray().apply { images.forEach { put(it.toJson()) } })
        } else {
            obj.remove("images")
        }
        if (attachments.isNotEmpty()) {
            obj.put("attachments", JSONArray().apply { attachments.forEach { put(it.toJson()) } })
        } else {
            obj.remove("attachments")
        }
        if (questions.isNotEmpty()) obj.put("questions", JSONArray(questions)) else obj.remove("questions")
        if (quote != null) obj.put("quote", quote.toJson()) else obj.remove("quote")
        obj.put("processElapsedMs", processElapsedMs)
        if (stopped) obj.put("stopped", true) else obj.remove("stopped")
        return obj
    }

    companion object {
        private val KNOWN_KEYS = setOf(
            "id", "role", "content", "userInput", "thinking",
            "toolSteps", "images", "attachments", "questions", "quote", "stopped", "processElapsedMs"
        )

        fun newId(prefix: String = "msg"): String = "${prefix}-${UUID.randomUUID()}"

        fun fromJson(json: JSONObject, index: Int = 0): ChatMessageRecord {
            val role = json.optStringOrDefault("role", "assistant")
            val content = json.optStringOrDefault("content", "")
            val id = json.optNullableString("id") ?: "msg_${index}_${role}_${content.hashCode()}"
            return ChatMessageRecord(
                id = id,
                role = role,
                content = content,
                userInput = json.optNullableString("userInput"),
                thinking = json.optNullableString("thinking"),
                toolSteps = readToolSteps(json.optJSONArray("toolSteps")),
                images = ChatImageAttachment.listFromJsonArray(json.optJSONArray("images")),
                attachments = ChatTextAttachment.listFromJsonArray(json.optJSONArray("attachments")),
                questions = json.suggestedQuestions(),
                quote = readChatQuote(json.optJSONObject("quote")),
                processElapsedMs = json.optLong("processElapsedMs", -1L).takeIf { it >= 0 },
                stopped = json.optBooleanOrDefault("stopped", false),
                rawExtraJson = json.extraFields(KNOWN_KEYS)
            )
        }

        fun listFromJsonArray(array: JSONArray?): List<ChatMessageRecord> {
            if (array == null) return emptyList()
            return buildList(array.length()) {
                for (index in 0 until array.length()) {
                    array.optJSONObject(index)?.let { add(fromJson(it, index = index)) }
                }
            }
        }

        /**
         * Collapses intermediate assistant tool-call turns (`tool_calls`) and `tool` result messages
         * into [ChatToolStep] entries attached to the subsequent visible assistant message,
         * matching desktop `collectHistorySearchTurns` semantics while preserving raw message IDs.
         */
        fun buildDisplayMessages(rawMessages: List<ChatMessageRecord>): List<ChatMessageRecord> {
            val result = mutableListOf<ChatMessageRecord>()
            val pendingSteps = mutableListOf<ChatToolStep>()
            val pendingStepIndexByCallId = mutableMapOf<String, Int>()
            val pendingThinkingParts = mutableListOf<String>()

            fun flushOrphanSteps() {
                if (pendingSteps.isEmpty() && pendingThinkingParts.isEmpty()) return
                result.add(
                    ChatMessageRecord(
                        id = "tool_summary_${result.size}",
                        role = "assistant",
                        content = "",
                        thinking = pendingThinkingParts.joinToString("\n\n").takeIf { it.isNotBlank() },
                        toolSteps = pendingSteps.toList()
                    )
                )
                pendingSteps.clear()
                pendingStepIndexByCallId.clear()
                pendingThinkingParts.clear()
            }

            for (msg in rawMessages) {
                when (msg.role) {
                    "user" -> {
                        flushOrphanSteps()
                        result.add(msg)
                    }
                    "tool" -> {
                        val callId = msg.rawExtraJson?.optNullableString("tool_call_id").orEmpty()
                        val sources = sourcesFromToolContent(msg.content)
                        val targetIdx = if (callId.isNotEmpty()) {
                            pendingStepIndexByCallId[callId]
                        } else {
                            pendingSteps.indexOfFirst { it.sources.isEmpty() && it.name == "web_search" }
                                .takeIf { it >= 0 }
                        }
                        if (targetIdx != null && targetIdx in pendingSteps.indices) {
                            val existing = pendingSteps[targetIdx]
                            pendingSteps[targetIdx] = existing.copy(
                                status = "done",
                                sources = (existing.sources + sources).distinctBy { it.url.ifBlank { it.title } }
                            )
                        }
                    }
                    "assistant" -> {
                        val toolCalls = msg.rawExtraJson?.optJSONArray("tool_calls")
                        if (toolCalls != null && toolCalls.length() > 0) {
                            msg.thinking?.trim()?.takeIf { it.isNotEmpty() }?.let(pendingThinkingParts::add)
                            for (i in 0 until toolCalls.length()) {
                                val call = toolCalls.optJSONObject(i) ?: continue
                                val callId = call.optNullableString("id") ?: "call_${pendingSteps.size}_$i"
                                val fn = call.optJSONObject("function")
                                val name = fn?.optStringOrDefault("name", "web_search") ?: "web_search"
                                val argsText = fn?.optStringOrDefault("arguments", "{}") ?: "{}"
                                val query = runCatching { readerJson.decodeFromString<ChatToolArguments>(argsText).label }.getOrNull()
                                pendingStepIndexByCallId[callId] = pendingSteps.size
                                pendingSteps.add(
                                    ChatToolStep(
                                        id = callId,
                                        name = name,
                                        query = query,
                                        status = "done"
                                    )
                                )
                            }
                        } else {
                            val mergedThinking = buildList {
                                addAll(pendingThinkingParts)
                                msg.thinking?.trim()?.takeIf { it.isNotEmpty() }?.let(::add)
                            }.joinToString("\n\n").takeIf { it.isNotBlank() }
                            val mergedSteps = mergeToolSteps(pendingSteps, msg.toolSteps)
                            pendingSteps.clear()
                            pendingStepIndexByCallId.clear()
                            pendingThinkingParts.clear()
                            if (msg.content.isNotBlank() || !mergedThinking.isNullOrBlank() || mergedSteps.isNotEmpty() || msg.stopped) {
                                result.add(
                                    msg.copy(
                                        thinking = mergedThinking,
                                        toolSteps = mergedSteps
                                    )
                                )
                            }
                        }
                    }
                }
            }
            flushOrphanSteps()
            return result
        }

        private fun mergeToolSteps(
            fromTurns: List<ChatToolStep>,
            fromMessage: List<ChatToolStep>
        ): List<ChatToolStep> {
            if (fromTurns.isEmpty()) return fromMessage.toList()
            if (fromMessage.isEmpty()) return fromTurns.toList()
            val byId = LinkedHashMap<String, ChatToolStep>()
            for (step in fromTurns) {
                byId[step.id] = step
            }
            for (step in fromMessage) {
                val existing = byId[step.id]
                if (existing != null) {
                    byId[step.id] = existing.copy(
                        status = step.status,
                        sources = if (step.sources.isNotEmpty()) step.sources else existing.sources
                    )
                } else {
                    val duplicateByQuery = byId.values.firstOrNull {
                        it.name == step.name && it.query == step.query
                    }
                    if (duplicateByQuery != null) {
                        byId[duplicateByQuery.id] = duplicateByQuery.copy(
                            status = step.status,
                            sources = if (step.sources.isNotEmpty()) step.sources else duplicateByQuery.sources
                        )
                    } else {
                        byId[step.id] = step
                    }
                }
            }
            return byId.values.toList()
        }
    }
}

@Immutable
internal data class ChatConversationRecord(
    val id: String,
    val title: String,
    val contextKey: String,
    val contextTitle: String,
    val contextUrl: String,
    val createdAt: Long,
    val updatedAt: Long,
    val messages: List<ChatMessageRecord>,
    val rawExtraJson: JSONObject? = null
) {
    fun toJson(): JSONObject {
        val obj = rawExtraJson?.let { JSONObject(it.toString()) } ?: JSONObject()
        obj.put("id", id)
        obj.put("kind", "chat")
        obj.put("title", title)
        obj.put("contextKey", contextKey)
        obj.put("contextTitle", contextTitle)
        obj.put("contextUrl", contextUrl)
        if (!obj.has("isVideoContext")) obj.put("isVideoContext", contextKey != GENERAL_CHAT_CONTEXT_KEY)
        obj.put("createdAt", createdAt)
        obj.put("updatedAt", updatedAt)
        obj.put("messages", JSONArray().apply { messages.forEach { put(it.toJson()) } })
        return obj
    }

    companion object {
        private val KNOWN_KEYS = setOf(
            "id", "kind", "title", "contextKey", "contextTitle", "contextUrl", "createdAt", "updatedAt", "messages"
        )

        fun fromJson(json: JSONObject): ChatConversationRecord {
            val now = System.currentTimeMillis()
            val createdAt = json.optLongFlexible("createdAt", now)
            val updatedAt = json.optLongFlexible("updatedAt", createdAt)
            return ChatConversationRecord(
                id = json.optStringOrDefault("id", ""),
                title = json.optStringOrDefault("title", "新对话"),
                contextKey = json.optStringOrDefault("contextKey", ""),
                contextTitle = json.optStringOrDefault("contextTitle", ""),
                contextUrl = json.optStringOrDefault("contextUrl", ""),
                createdAt = createdAt,
                updatedAt = updatedAt,
                messages = ChatMessageRecord.listFromJsonArray(json.optJSONArray("messages")),
                rawExtraJson = json.extraFields(KNOWN_KEYS)
            )
        }
    }
}
