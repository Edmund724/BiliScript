package com.biliscript.android.model

import android.net.Uri
import androidx.compose.runtime.Immutable
import com.biliscript.android.ui.navigation.formatTimestampSeconds
import com.biliscript.android.ui.reader.SubtitleQuoteDraft
import kotlinx.serialization.Serializable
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

@Immutable
internal data class ChatQuoteAttachment(
    val text: String,
    val secondaryText: String? = null,
    val startSec: Double? = null,
    val endSec: Double? = null,
    val sourceLabel: String = "",
    val sourceRole: String? = null
) {
    val resolvedSourceLabel: String
        get() {
            if (sourceLabel.isNotBlank()) return sourceLabel
            if (startSec != null) {
                val start = formatTimestampSeconds(startSec)
                val end = endSec?.let(::formatTimestampSeconds)
                val range = if (endSec != null && endSec > startSec + 0.5 && end != null && end != start) {
                    "$start - $end"
                } else {
                    start
                }
                return "引用字幕 · $range"
            }
            return when (sourceRole) {
                "user" -> "引用用户消息"
                else -> "引用 AI 回复"
            }
        }

    fun toPromptPrefix(): String {
        val cleanText = text.replace("\r\n", "\n").replace("\r", "\n").trim()
        if (cleanText.isEmpty()) return ""
        if (startSec != null) {
            val start = formatTimestampSeconds(startSec)
            val end = endSec?.let(::formatTimestampSeconds)
            val range = if (endSec != null && endSec > startSec + 0.5 && end != null && end != start) {
                "$start - $end"
            } else {
                start
            }
            val lines = buildList {
                val primaryLines = cleanText.lines().filter { it.isNotBlank() }
                if (primaryLines.isNotEmpty()) {
                    add("> [$range] ${primaryLines.first()}")
                    primaryLines.drop(1).forEach { add("> $it") }
                }
                secondaryText?.trim()?.lines()?.filter { it.isNotBlank() }?.forEach { add("> $it") }
            }
            return if (lines.isEmpty()) "" else "${lines.joinToString("\n")}\n\n"
        }
        val roleLabel = if (sourceRole == "user") "用户历史消息" else "AI 回复"
        val quotedLines = cleanText.lines().joinToString("\n") { "> $it" }
        return "<quoted_message source=\"$roleLabel\">\n$quotedLines\n</quoted_message>\n\n"
    }

    fun toJson(): JSONObject = JSONObject().apply {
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

    companion object {
        fun fromJson(json: JSONObject?): ChatQuoteAttachment? {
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

        fun fromSubtitleQuote(draft: SubtitleQuoteDraft): ChatQuoteAttachment = ChatQuoteAttachment(
            text = draft.text,
            secondaryText = draft.secondaryText.takeIf { it.isNotBlank() },
            startSec = draft.startSec,
            endSec = draft.endSec,
            sourceLabel = "引用字幕 · ${draft.timeRangeLabel}",
            sourceRole = null
        )
    }
}

@Immutable
internal data class ChatSlashSkillMeta(
    val id: String,
    val command: String,
    val name: String,
    val source: String = "custom"
) {
    fun toJson(): JSONObject = JSONObject()
        .put("id", id)
        .put("command", command)
        .put("name", name)
        .put("source", if (source == "builtin") "builtin" else "custom")

    companion object {
        fun fromJson(json: JSONObject?): ChatSlashSkillMeta? {
            if (json == null) return null
            val command = json.optStringOrDefault("command", "").trim().trimStart('/').lowercase()
            if (command.isEmpty()) return null
            val source = if (json.optNullableString("source") == "builtin") "builtin" else "custom"
            val id = json.optNullableString("id") ?: "$source:$command"
            val name = json.optNullableString("name") ?: "/$command"
            return ChatSlashSkillMeta(id = id, command = command, name = name, source = source)
        }
    }
}

@Immutable
internal data class ChatSearchSourceItem(
    val title: String,
    val url: String,
    val snippet: String = "",
    val paid: Boolean = false
) {
    val displayDomain: String
        get() {
            val host = runCatching { Uri.parse(url).host.orEmpty() }.getOrDefault("")
            return host.removePrefix("www.").ifBlank { url }
        }

    fun toJson(): JSONObject = JSONObject().apply {
        put("title", title)
        put("url", url)
        put("snippet", snippet)
        if (paid) put("paid", true)
    }

    companion object {
        fun fromJson(json: JSONObject): ChatSearchSourceItem? {
            val url = json.optStringOrDefault("url", "").trim()
            val title = json.optStringOrDefault("title", "").trim()
            val snippet = json.optStringOrDefault("snippet", "").trim()
            if (url.isEmpty() && title.isEmpty()) return null
            return ChatSearchSourceItem(
                title = title.ifBlank { url },
                url = url,
                snippet = snippet,
                paid = json.optBooleanOrDefault("paid", false)
            )
        }

        fun listFromJsonArray(array: JSONArray?): List<ChatSearchSourceItem> {
            if (array == null) return emptyList()
            return buildList(array.length()) {
                for (index in 0 until array.length()) {
                    array.optJSONObject(index)?.let { fromJson(it)?.let(::add) }
                }
            }
        }

        fun parseFromToolContent(content: String): List<ChatSearchSourceItem> {
            val trimmed = content.trim()
            if (trimmed.isEmpty()) return emptyList()
            runCatching {
                val arr = JSONArray(trimmed)
                return listFromJsonArray(arr)
            }
            runCatching {
                val obj = JSONObject(trimmed)
                val sources = listFromJsonArray(obj.optJSONArray("sources"))
                if (sources.isNotEmpty()) return sources
                val url = obj.optNullableString("url")
                if (!url.isNullOrBlank()) {
                    return listOf(
                        ChatSearchSourceItem(
                            title = obj.optNullableString("title") ?: url,
                            url = url,
                            snippet = obj.optStringOrDefault("snippet", ""),
                            paid = obj.optBooleanOrDefault("paid", false)
                        )
                    )
                }
            }
            return emptyList()
        }
    }
}

@Immutable
internal data class ChatToolStep(
    val id: String,
    val name: String,
    val query: String? = null,
    val status: String = "done",
    val sources: List<ChatSearchSourceItem> = emptyList()
) {
    val displayName: String
        get() = when (name) {
            "web_search" -> "联网搜索"
            "read_subtitles" -> "检索字幕"
            "read_transcript_range" -> "读取字幕片段"
            "read_external_url" -> "读取网页"
            "capture_video_frame_at_time", "capture_current_video_frame" -> "采样视频画面"
            "manage_video_notes" -> "管理笔记"
            "get_bilibili_video_info" -> "查询 B 站视频信息"
            "get_bilibili_subtitles" -> "获取 B 站字幕"
            "get_bilibili_hot_comments" -> "读取 B 站热评"
            "get_bilibili_danmaku_summary" -> "读取 B 站弹幕"
            "query_bilibili_personal_library" -> "查询 B 站片单与历史"
            else -> name.ifBlank { "工具调用" }
        }

    fun toJson(): JSONObject = JSONObject().apply {
        put("id", id)
        put("name", name)
        if (!query.isNullOrBlank()) put("query", query)
        put("status", status)
        if (sources.isNotEmpty()) {
            put("sources", JSONArray().apply { sources.forEach { put(it.toJson()) } })
        }
    }

    companion object {
        fun fromJson(json: JSONObject, fallbackIndex: Int = 0): ChatToolStep {
            val name = json.optStringOrDefault("name", "web_search")
            val id = json.optNullableString("id") ?: "tool_${fallbackIndex}_${name}"
            val query = json.optNullableString("query")
                ?: json.optJSONObject("args")?.optNullableString("query")
            val status = json.optStringOrDefault("status", "done")
            val sources = ChatSearchSourceItem.listFromJsonArray(json.optJSONArray("sources"))
            return ChatToolStep(
                id = id,
                name = name,
                query = query,
                status = status,
                sources = sources
            )
        }

        fun listFromJsonArray(array: JSONArray?): List<ChatToolStep> {
            if (array == null) return emptyList()
            return buildList(array.length()) {
                for (index in 0 until array.length()) {
                    array.optJSONObject(index)?.let { add(fromJson(it, fallbackIndex = index)) }
                }
            }
        }
    }
}

@Immutable
internal data class ChatMessageRecord(
    val id: String,
    val role: String,
    val content: String,
    val userInput: String? = null,
    val thinking: String? = null,
    val toolSteps: List<ChatToolStep> = emptyList(),
    val images: List<ChatImageAttachment> = emptyList(),
    val attachments: List<ChatTextAttachment> = emptyList(),
    val slashSkill: ChatSlashSkillMeta? = null,
    val quote: ChatQuoteAttachment? = null,
    val stopped: Boolean = false,
    val rawExtraJson: JSONObject? = null,
    val processElapsedMs: Long? = null
) {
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
        if (slashSkill != null) obj.put("slashSkill", slashSkill.toJson()) else obj.remove("slashSkill")
        if (quote != null) obj.put("quote", quote.toJson()) else obj.remove("quote")
        obj.put("processElapsedMs", processElapsedMs)
        if (stopped) obj.put("stopped", true) else obj.remove("stopped")
        return obj
    }

    companion object {
        private val KNOWN_KEYS = setOf(
            "id", "role", "content", "userInput", "thinking",
            "toolSteps", "images", "attachments", "slashSkill", "quote", "stopped", "processElapsedMs"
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
                toolSteps = ChatToolStep.listFromJsonArray(json.optJSONArray("toolSteps")),
                images = ChatImageAttachment.listFromJsonArray(json.optJSONArray("images")),
                attachments = ChatTextAttachment.listFromJsonArray(json.optJSONArray("attachments")),
                slashSkill = ChatSlashSkillMeta.fromJson(json.optJSONObject("slashSkill")),
                quote = ChatQuoteAttachment.fromJson(json.optJSONObject("quote")),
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
                        val sources = ChatSearchSourceItem.parseFromToolContent(msg.content)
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

private val THINK_BLOCK_REGEX = Regex("<think>[\\s\\S]*?</think>", RegexOption.IGNORE_CASE)
private val FENCE_HEADER_REGEX = Regex("^```[a-zA-Z0-9_-]*\\s*$", RegexOption.MULTILINE)
private val IMAGE_MD_REGEX = Regex("!\\[([^\\]]*)]\\([^)]+\\)")
private val LINK_MD_REGEX = Regex("\\[([^\\]]+)]\\([^)]+\\)")
private val HEADING_PREFIX_REGEX = Regex("^#{1,6}\\s+", RegexOption.MULTILINE)
private val BLOCKQUOTE_PREFIX_REGEX = Regex("^>\\s?", RegexOption.MULTILINE)
private val HORIZONTAL_RULE_REGEX = Regex("^\\s*(?:[-*_]\\s*){3,}$", RegexOption.MULTILINE)
private val TABLE_DIVIDER_REGEX = Regex("^\\s*\\|?(?:\\s*:?-{3,}:?\\s*\\|)+\\s*:?-{3,}:?\\s*\\|?\\s*$", RegexOption.MULTILINE)
private val BOLD_STAR_REGEX = Regex("\\*\\*(.+?)\\*\\*")
private val BOLD_UNDER_REGEX = Regex("__(.+?)__")
private val STRIKE_REGEX = Regex("~~(.+?)~~")
private val ITALIC_STAR_REGEX = Regex("(?<!\\*)\\*([^*\\n]+)\\*(?!\\*)")
private val INLINE_CODE_REGEX = Regex("`([^`\\n]+)`")
private val MULTI_BLANK_LINES_REGEX = Regex("\n{3,}")

/**
 * Strips common Markdown syntax into clean readable plain text for clipboard copy.
 */
internal fun stripMarkdownToPlainText(markdown: String): String {
    if (markdown.isBlank()) return ""
    var text = markdown
        .replace("\r\n", "\n")
        .replace("\r", "\n")
        .replace(THINK_BLOCK_REGEX, "")
    text = text.replace(FENCE_HEADER_REGEX, "")
    text = text.replace(IMAGE_MD_REGEX, "$1")
    text = text.replace(LINK_MD_REGEX, "$1")
    text = text.replace(HEADING_PREFIX_REGEX, "")
    text = text.replace(BLOCKQUOTE_PREFIX_REGEX, "")
    text = text.replace(HORIZONTAL_RULE_REGEX, "")
    text = text.replace(TABLE_DIVIDER_REGEX, "")
    text = text.lines().joinToString("\n") { line ->
        val trimmed = line.trim()
        if (trimmed.startsWith("|") && trimmed.endsWith("|") && trimmed.length > 2) {
            trimmed.trim('|').split('|').joinToString("  ") { it.trim() }
        } else {
            line
        }
    }
    text = text.replace(BOLD_STAR_REGEX, "$1")
    text = text.replace(BOLD_UNDER_REGEX, "$1")
    text = text.replace(STRIKE_REGEX, "$1")
    text = text.replace(ITALIC_STAR_REGEX, "$1")
    text = text.replace(INLINE_CODE_REGEX, "$1")
    text = text.replace(MULTI_BLANK_LINES_REGEX, "\n\n")
    return text.trim()
}
