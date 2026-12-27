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
    toolSources = event.sources()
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

internal fun JsonObject.turn() = reply(
    string("question"), attachment(), getValue("at").jsonPrimitive.double, string("answer")
)

private fun JsonObject.reply(question: String, quote: ChatQuoteAttachment?, seconds: Double, answer: String) = Turn(
    question = question,
    quote = quote,
    seconds = seconds,
    answer = answer,
    stopped = get("stopped")?.jsonPrimitive?.boolean ?: false,
    thinking = label("thinking"),
    processElapsedMs = get("processElapsedMs")?.jsonPrimitive?.longOrNull,
    toolSteps = get("toolSteps")?.jsonArray.orEmpty().map { value ->
        val step = value.jsonObject
        ChatToolStep(step.string("id"), step.string("name"), step.label("query"), step.string("status"), step.sources())
    }
)

internal fun Turn.record(): JsonObject = buildJsonObject {
    put("question", question)
    writeQuote(quote)
    put("at", seconds)
    put("answer", answer)
    writeReply(this@record)
}

private fun JsonObjectBuilder.writeQuote(quote: ChatQuoteAttachment?) {
    quote?.let { attachment ->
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

internal fun List<Turn>.generalMessages(id: String) = buildJsonArray {
    this@generalMessages.forEachIndexed { index, turn ->
        addJsonObject {
            put("id", "$id-user-$index")
            put("role", "user")
            put("content", turn.prompt)
            if (turn.quote != null) put("userInput", turn.question)
            writeQuote(turn.quote)
        }
        addJsonObject {
            put("id", "$id-assistant-$index")
            put("role", "assistant")
            put("content", turn.answer)
            writeReply(turn)
        }
    }
}

internal fun JsonArray.generalTurns(): List<Turn> {
    require(size % 2 == 0)
    return chunked(2).map { pair ->
        val user = pair[0].jsonObject
        val assistant = pair[1].jsonObject
        require(user.string("role") == "user" && assistant.string("role") == "assistant")
        assistant.reply(
            user.label("userInput") ?: user.string("content"), user.attachment(), 0.0, assistant.string("content")
        )
    }
}
