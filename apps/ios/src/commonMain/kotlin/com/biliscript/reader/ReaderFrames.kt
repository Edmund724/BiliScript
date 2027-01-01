package com.biliscript.reader

import com.biliscript.mobile.chat.*
import com.biliscript.mobile.core.decodeChatFrame
import com.biliscript.mobile.core.decodeChatImage
import com.biliscript.mobile.core.decodeChatQuote
import com.biliscript.mobile.core.decodeChatTextAttachment
import com.biliscript.mobile.core.decodeChatToolSteps
import com.biliscript.mobile.core.decodeOverviewFrame
import com.biliscript.mobile.core.decodeSuggestedQuestions
import com.biliscript.mobile.core.encodeChatImage
import com.biliscript.mobile.core.encodeChatQuote
import com.biliscript.mobile.core.encodeChatTextAttachment
import com.biliscript.mobile.core.encodeChatToolStep
import kotlinx.serialization.json.*

private fun JsonObject.label(key: String) = get(key)?.jsonPrimitive?.contentOrNull

internal fun JsonObject.chatFrame(event: JsonObject) = decodeChatFrame(this, event)

internal fun JsonObject.overviewFrame() = decodeOverviewFrame(this)

internal val Turn.prompt get() = quote?.toPromptPrefix().orEmpty() + question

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
    quote = decodeChatQuote(user["quote"]),
    images = user["images"]?.jsonArray.orEmpty().mapIndexed { index, value ->
        checkNotNull(decodeChatImage(value.jsonObject, fallbackIndex = index))
    },
    attachments = user["attachments"]?.jsonArray.orEmpty().map { value -> value.jsonObject.textAttachment() },
    seconds = seconds,
    answer = answer,
    stopped = get("stopped")?.jsonPrimitive?.boolean ?: false,
    suggestions = decodeSuggestedQuestions(this),
    thinking = label("thinking"),
    processElapsedMs = get("processElapsedMs")?.jsonPrimitive?.longOrNull,
    toolSteps = decodeChatToolSteps(get("toolSteps"))
)

internal fun StoredTurn.record(): JsonObject = buildJsonObject {
    put("question", turn.question)
    writeAttachments(turn)
    put("at", turn.seconds)
    put("answer", turn.answer)
    writeReply(turn)
    if (toolMessages.isNotEmpty()) put("toolMessages", JsonArray(toolMessages))
}

internal fun JsonObject.textAttachment(): ChatTextAttachment = checkNotNull(decodeChatTextAttachment(this))

private fun JsonObjectBuilder.writeAttachments(turn: Turn) {
    if (turn.images.isNotEmpty()) putJsonArray("images") {
        turn.images.forEach { add(encodeChatImage(it)) }
    }
    if (turn.attachments.isNotEmpty()) putJsonArray("attachments") {
        turn.attachments.forEach { add(encodeChatTextAttachment(it)) }
    }
    turn.quote?.let { put("quote", encodeChatQuote(it)) }
}

private fun JsonObjectBuilder.writeReply(turn: Turn) = with(turn) {
    put("stopped", stopped)
    if (suggestions.isNotEmpty()) putJsonArray("questions") { suggestions.forEach { add(it) } }
    thinking?.let { put("thinking", it) }
    processElapsedMs?.let { put("processElapsedMs", it) }
    if (toolSteps.isNotEmpty()) putJsonArray("toolSteps") {
        toolSteps.forEach { add(encodeChatToolStep(it)) }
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

internal fun JsonObjectBuilder.writeSegment(turn: Turn) {
    turn.segmentId?.let { put("segmentId", it) }
    turn.createdAtMs?.let { put("createdAt", it) }
}

internal fun JsonObjectBuilder.writeQuestion(turn: Turn, current: Boolean) {
    put("role", "user")
    // 核心会给历史消息补上结构化引用，当前这一问才需要显式前缀。
    put("content", if (current) turn.prompt else turn.question)
    if (current || turn.quote != null) put("userInput", turn.question)
    writeAttachments(turn)
    writeSegment(turn)
}

internal fun TurnHistory.promptMessages() = buildJsonArray {
    rows.forEachIndexed { index, (turn, tools) ->
        if (!turn.stopped) {
            addJsonObject {
                turn.segmentId?.let { put("id", "$it-user-$index") }
                writeQuestion(turn, current = false)
            }
            tools.forEach { add(it.inSegment(turn)) }
            addJsonObject {
                turn.segmentId?.let { put("id", "$it-assistant-$index") }
                put("role", "assistant")
                put("content", turn.answer)
                writeSegment(turn)
            }
        }
    }
}

private fun JsonObject.inSegment(turn: Turn) = if (turn.segmentId == null) this else buildJsonObject {
    this@inSegment.forEach { (key, value) -> put(key, value) }
    writeSegment(turn)
}

internal fun TurnHistory.generalMessages(id: String) = buildJsonArray {
    rows.forEachIndexed { index, (turn, tools) ->
        addJsonObject {
            put("id", "$id-user-$index")
            writeQuestion(turn, current = false)
        }
        tools.forEach { add(it.inSegment(turn)) }
        addJsonObject {
            put("id", "$id-assistant-$index")
            put("role", "assistant")
            put("content", turn.answer)
            writeSegment(turn)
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
        ).copy(
            segmentId = user.label("segmentId"),
            createdAtMs = user["createdAt"]?.jsonPrimitive?.longOrNull
        )
        rows += turn.withMessages(tools)
    }
    return TurnHistory(rows)
}
