package com.biliscript.android.model

import androidx.compose.runtime.Immutable
import com.biliscript.mobile.chat.ChatQuoteAttachment
import com.biliscript.mobile.chat.ChatReply
import com.biliscript.mobile.chat.ChatSearchSourceItem
import com.biliscript.mobile.chat.ChatToolStep
import com.biliscript.mobile.core.buildChatSearchSource
import com.biliscript.mobile.core.decodeChatImage
import com.biliscript.mobile.core.decodeChatQuote
import com.biliscript.mobile.core.decodeChatSearchSources
import com.biliscript.mobile.core.decodeChatSearchSourcesFromToolContent
import com.biliscript.mobile.core.decodeChatTextAttachment
import com.biliscript.mobile.core.decodeChatToolSteps
import com.biliscript.mobile.core.decodeSuggestedQuestions
import com.biliscript.mobile.core.encodeChatImage
import com.biliscript.mobile.core.encodeChatQuote
import com.biliscript.mobile.core.encodeChatTextAttachment
import com.biliscript.mobile.core.encodeChatToolStep
import com.biliscript.mobile.core.parseJsonElementOrNull
import com.biliscript.mobile.core.parseJsonObjectOrNull
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

@Serializable
private data class ChatToolArguments(
    val query: String? = null,
    val url: String? = null,
    val heading: String? = null
) {
    val label get() = query?.ifEmpty { null } ?: url?.ifEmpty { null } ?: heading?.ifEmpty { null }
}

internal fun JSONObject.toKotlinJsonObject(): JsonObject? = parseJsonObjectOrNull(toString())

internal fun JSONArray.toKotlinJsonArray(): JsonArray? = parseJsonElementOrNull(toString()) as? JsonArray

internal fun JsonObject.toOrgJsonObject(): JSONObject = JSONObject(toString())

private fun JSONObject.extraFields(known: Set<String>): JSONObject? {
    val extra = JSONObject()
    for (key in keys()) if (key !in known) extra.put(key, get(key))
    return extra.takeIf { it.length() > 0 }
}

internal typealias ChatImageAttachment = com.biliscript.mobile.chat.ChatImageAttachment
internal typealias ChatTextAttachment = com.biliscript.mobile.chat.ChatTextAttachment

private fun ChatImageAttachment.toJson(): JSONObject = encodeChatImage(this).toOrgJsonObject()

private fun ChatTextAttachment.toJson(): JSONObject =
    encodeChatTextAttachment(this, includeSizeBytesAlias = true).toOrgJsonObject()

internal fun readChatTextAttachment(json: JSONObject, fallbackIndex: Int = 0): ChatTextAttachment? =
    json.toKotlinJsonObject()?.let { decodeChatTextAttachment(it, fallbackIndex = fallbackIndex) }

private fun ChatQuoteAttachment.toJson(): JSONObject =
    encodeChatQuote(this, defaultAssistantRole = true).toOrgJsonObject()

internal fun JSONObject.suggestedQuestions(): List<String> =
    toKotlinJsonObject()?.let { decodeSuggestedQuestions(it, distinct = true) }.orEmpty()

internal fun chatSearchSource(title: String, url: String, snippet: String = "", paid: Boolean = false): ChatSearchSourceItem =
    buildChatSearchSource(title, url, snippet, paid)

internal fun readChatSources(array: JSONArray?): List<ChatSearchSourceItem> =
    decodeChatSearchSources(array?.toKotlinJsonArray())

private fun ChatToolStep.toJson(): JSONObject =
    encodeChatToolStep(this, omitFalsePaid = true).toOrgJsonObject()

internal fun readToolSteps(array: JSONArray?): List<ChatToolStep> =
    decodeChatToolSteps(array?.toKotlinJsonArray())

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
    fun segmentBoundaryLabel(): String? {
        val boundary = rawExtraJson?.optJSONObject("segmentBoundary") ?: return null
        val reason = boundary.optString("reason", "")
        val label = boundary.optString("label", "").trim()
        return when (reason) {
            "url-change" -> if (label.isNotEmpty()) "已切换至 $label" else "新网页话题"
            "timeout" -> if (label.isNotEmpty() && label != "新话题") "新话题 · $label" else "新话题"
            "parallel-window" -> if (label.isNotEmpty() && label != "并行窗口") "新窗口 · $label" else "新窗口话题"
            "manual" -> if (label.isNotEmpty() && label != "手动新起一段") "新起一段 · $label" else "新起一段"
            else -> label.ifEmpty { null }
        }
    }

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
            val obj = json.toKotlinJsonObject()
            val images = (obj?.get("images") as? JsonArray).orEmpty().mapIndexedNotNull { i, item ->
                (item as? JsonObject)?.let { decodeChatImage(it, fallbackIndex = i) }
            }
            val attachments = (obj?.get("attachments") as? JsonArray).orEmpty().mapIndexedNotNull { i, item ->
                (item as? JsonObject)?.let { decodeChatTextAttachment(it, fallbackIndex = i) }
            }
            return ChatMessageRecord(
                id = id,
                role = role,
                content = content,
                userInput = json.optNullableString("userInput"),
                thinking = json.optNullableString("thinking"),
                toolSteps = decodeChatToolSteps(obj?.get("toolSteps")),
                images = images,
                attachments = attachments,
                questions = obj?.let { decodeSuggestedQuestions(it, distinct = true) }.orEmpty(),
                quote = decodeChatQuote(obj?.get("quote")),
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
                        val sources = decodeChatSearchSourcesFromToolContent(msg.content)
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
