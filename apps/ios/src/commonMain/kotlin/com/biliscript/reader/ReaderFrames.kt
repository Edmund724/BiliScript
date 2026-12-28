package com.biliscript.reader

import com.biliscript.mobile.chat.*
import com.biliscript.mobile.reader.OverviewChapter
import kotlinx.serialization.json.*

private fun JsonObject.label(key: String) = get(key)?.jsonPrimitive?.contentOrNull

private fun JsonObject.sources(): List<ChatSearchSourceItem> =
    get("sources")?.jsonArray.orEmpty().mapNotNull { item ->
        val source = item.jsonObject
        val url = source.label("url").orEmpty().trim()
        val title = source.label("title").orEmpty().trim().ifBlank { url }
        if (title.isEmpty()) return@mapNotNull null
        val authority = url.substringAfter("://").substringBefore('/').substringBefore('?').substringBefore('#')
        ChatSearchSourceItem(
            title, url, source.label("snippet").orEmpty().trim(),
            source["paid"]?.jsonPrimitive?.booleanOrNull == true,
            authority.substringAfterLast('@').removePrefix("www.").ifBlank { url }
        )
    }

internal fun JsonObject.chatFrame(event: JsonObject) = ChatFrame(
    requestId = string("requestId"),
    conversationId = string("conversationId"),
    eventType = event.string("type"),
    data = event.label("data").orEmpty(),
    toolName = event.label("name"),
    toolQuery = event["args"]?.jsonObject?.label("query") ?: event.label("query"),
    code = event.label("code"),
    toolId = event.label("id"),
    toolStatus = event.label("status"),
    toolSources = event.sources(),
    questions = event["questions"]?.jsonArray.orEmpty().map { it.jsonPrimitive.content }
)

internal fun JsonObject.overviewFrame() = OverviewFrame(
    requestId = string("requestId"),
    text = label("text").orEmpty(),
    reset = get("reset")?.jsonPrimitive?.boolean == true,
    hasConclusion = get("hasConclusion")?.jsonPrimitive?.boolean == true,
    chapter = get("chapter")?.jsonObject?.let {
        OverviewChapter(
            title = it.label("title").orEmpty(),
            timeSec = it["from"]?.jsonPrimitive?.doubleOrNull ?: it["timeSec"]?.jsonPrimitive?.doubleOrNull
                ?: it.getValue("timestampSeconds").jsonPrimitive.double,
            summary = it.label("summary").orEmpty(),
            toSec = it["to"]?.jsonPrimitive?.doubleOrNull
        )
    }
)

internal val Turn.prompt get() = quote?.toPromptPrefix().orEmpty() + question

private fun JsonObject.attachment(): ChatQuoteAttachment? {
    val item = get("quote") as? JsonObject ?: return null
    val text = item.label("text")?.takeIf { it.isNotBlank() } ?: return null
    return ChatQuoteAttachment(
        text = text,
        secondaryText = item.label("secondaryText"),
        startSec = item["startSec"]?.jsonPrimitive?.doubleOrNull,
        endSec = item["endSec"]?.jsonPrimitive?.doubleOrNull,
        sourceLabel = item.label("sourceLabel").orEmpty(),
        sourceRole = item.label("sourceRole")
    )
}

internal fun followUpMessage(text: String, id: String = kotlin.uuid.Uuid.random().toString()) = buildJsonObject {
    put("id", id)
    put("role", "user")
    put("content", text)
}

private fun Turn.withMessages(messages: List<JsonObject>): StoredTurn {
    val questions = messages.filter { it.string("role") == "user" }.map { it.string("content") }
    return StoredTurn(copy(followUpQuestions = questions), messages)
}

internal fun JsonObject.turn() = reply(this, string("question"), getValue("at").jsonPrimitive.double, string("answer"))
    .withMessages(get("toolMessages")?.jsonArray?.toolMessages().orEmpty())

private fun JsonObject.reply(user: JsonObject, question: String, seconds: Double, answer: String) = Turn(
    question = question,
    quote = user.attachment(),
    images = user["images"]?.jsonArray.orEmpty().map { value ->
        val file = value.jsonObject
        val mime = file.string("mime")
        ChatImageAttachment(
            id = file.string("id"), name = file.string("name"), mime = mime,
            dataUrl = "data:$mime;base64,${file.string("data")}",
            sizeBytes = file.getValue("sizeBytes").jsonPrimitive.long
        )
    },
    attachments = user["attachments"]?.jsonArray.orEmpty().map { value -> value.jsonObject.textAttachment() },
    seconds = seconds,
    answer = answer,
    stopped = get("stopped")?.jsonPrimitive?.boolean ?: false,
    suggestions = get("questions")?.jsonArray.orEmpty().map { it.jsonPrimitive.content },
    thinking = label("thinking"),
    processElapsedMs = get("processElapsedMs")?.jsonPrimitive?.longOrNull,
    toolSteps = get("toolSteps")?.jsonArray.orEmpty().map { value ->
        val step = value.jsonObject
        ChatToolStep(step.string("id"), step.string("name"), step.label("query"), step.string("status"), step.sources())
    }
)

internal fun StoredTurn.record(): JsonObject = buildJsonObject {
    put("question", turn.question)
    writeAttachments(turn)
    put("at", turn.seconds)
    put("answer", turn.answer)
    writeReply(turn)
    if (toolMessages.isNotEmpty()) put("toolMessages", JsonArray(toolMessages))
}

internal fun JsonObject.textAttachment() = ChatTextAttachment(
    id = string("id"), name = string("name"), mime = string("mime"),
    sizeBytes = getValue("byteLength").jsonPrimitive.long, text = string("content")
)

private fun JsonObjectBuilder.writeAttachments(turn: Turn) {
    if (turn.images.isNotEmpty()) putJsonArray("images") {
        turn.images.forEach { image ->
            addJsonObject {
                put("id", image.id)
                put("name", image.name)
                put("mime", image.mime)
                put("data", image.rawBase64())
                put("sizeBytes", image.sizeBytes)
            }
        }
    }
    if (turn.attachments.isNotEmpty()) putJsonArray("attachments") {
        turn.attachments.forEach { file ->
            addJsonObject {
                put("id", file.id)
                put("name", file.name)
                put("mime", file.mime)
                put("content", file.text)
                put("byteLength", file.sizeBytes)
            }
        }
    }
    turn.quote?.let { attachment ->
        putJsonObject("quote") {
            put("text", attachment.text)
            attachment.secondaryText?.let { put("secondaryText", it) }
            attachment.startSec?.let { put("startSec", it) }
            attachment.endSec?.let { put("endSec", it) }
            if (attachment.sourceLabel.isNotBlank()) put("sourceLabel", attachment.sourceLabel)
            attachment.sourceRole?.let { put("sourceRole", it) }
        }
    }
}

private fun JsonObjectBuilder.writeReply(turn: Turn) = with(turn) {
    put("stopped", stopped)
    if (suggestions.isNotEmpty()) putJsonArray("questions") { suggestions.forEach { add(it) } }
    thinking?.let { put("thinking", it) }
    processElapsedMs?.let { put("processElapsedMs", it) }
    if (toolSteps.isNotEmpty()) putJsonArray("toolSteps") {
        toolSteps.forEach { step ->
            addJsonObject {
                put("id", step.id)
                put("name", step.name)
                put("status", step.status)
                step.query?.let { put("query", it) }
                if (step.sources.isNotEmpty()) putJsonArray("sources") {
                    step.sources.forEach { source ->
                        addJsonObject {
                            put("title", source.title)
                            put("url", source.url)
                            put("snippet", source.snippet)
                            put("paid", source.paid)
                        }
                    }
                }
            }
        }
    }
}

// 仅保留工具轮与连续提问字段，按调用 ID 校验结果，不存 HTTP 请求或供应商响应。
internal fun List<JsonElement>.toolMessages(): List<JsonObject> {
    val pending = mutableSetOf<String>()
    val messages = map { item ->
        val message = item.jsonObject
        val role = message.string("role")
        buildJsonObject {
            put("role", role)
            put("content", message.string("content"))
            when (role) {
                "user" -> {
                    require(pending.isEmpty() && message.string("content").isNotBlank())
                    require("quote" !in message && "images" !in message && "attachments" !in message)
                    put("id", message.string("id"))
                }
                "assistant" -> {
                    require(pending.isEmpty())
                    message.label("thinking")?.let { put("thinking", it) }
                    putJsonArray("tool_calls") {
                        for (raw in message.getValue("tool_calls").jsonArray) {
                            val call = raw.jsonObject
                            val id = call.string("id")
                            require(pending.add(id))
                            val function = call.getValue("function").jsonObject
                            addJsonObject {
                                put("id", id)
                                put("type", call.string("type"))
                                putJsonObject("function") {
                                    put("name", function.string("name"))
                                    put("arguments", function.string("arguments"))
                                }
                            }
                        }
                    }
                    require(pending.isNotEmpty())
                }
                "tool" -> {
                    val id = message.string("tool_call_id")
                    require(pending.remove(id))
                    put("tool_call_id", id)
                }
                else -> error("工具对话消息类型无效。")
            }
        }
    }
    require(pending.isEmpty())
    return messages
}

internal fun JsonObjectBuilder.writeQuestion(turn: Turn, current: Boolean) {
    put("role", "user")
    // 核心会给历史消息补上结构化引用，当前这一问才需要显式前缀。
    put("content", if (current) turn.prompt else turn.question)
    if (current || turn.quote != null) put("userInput", turn.question)
    writeAttachments(turn)
}

internal fun TurnHistory.promptMessages() = buildJsonArray {
    rows.forEach { (turn, tools) ->
        if (!turn.stopped) {
            addJsonObject { writeQuestion(turn, current = false) }
            tools.forEach { add(it) }
            addJsonObject { put("role", "assistant"); put("content", turn.answer) }
        }
    }
}

internal fun TurnHistory.generalMessages(id: String) = buildJsonArray {
    rows.forEachIndexed { index, (turn, tools) ->
        addJsonObject {
            put("id", "$id-user-$index")
            writeQuestion(turn, current = false)
        }
        tools.forEach { add(it) }
        addJsonObject {
            put("id", "$id-assistant-$index")
            put("role", "assistant")
            put("content", turn.answer)
            writeReply(turn)
        }
    }
}

internal fun JsonArray.generalTurns(): TurnHistory {
    val rows = mutableListOf<StoredTurn>()
    var index = 0
    while (index < size) {
        val user = this[index++].jsonObject
        require(user.string("role") == "user")
        val start = index
        while (index < size) {
            val message = this[index].jsonObject
            if (message.string("role") == "assistant" && "tool_calls" !in message) break
            index++
        }
        require(index < size)
        val tools = subList(start, index).toolMessages()
        val assistant = this[index++].jsonObject
        val turn = assistant.reply(
            user, user.label("userInput") ?: user.string("content"), 0.0, assistant.string("content")
        )
        rows += turn.withMessages(tools)
    }
    return TurnHistory(rows)
}
