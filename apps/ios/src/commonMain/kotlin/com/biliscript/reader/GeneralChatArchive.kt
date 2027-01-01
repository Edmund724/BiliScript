package com.biliscript.reader

import com.biliscript.mobile.core.encodeChatQuote
import kotlinx.coroutines.yield
import kotlinx.serialization.json.*

internal data class GeneralChatSummary(
    val id: String,
    val title: String,
    val excerpt: String,
    val updatedAtMs: Long,
    val messageCount: Int,
    val matchedQuery: String?
)

internal suspend fun CoreReader.generalConversations(keyword: String = ""): List<GeneralChatSummary> {
    val result = generalHistory(buildJsonObject { put("keyword", keyword) }, """
        const rows = await history.listConversations(key, input.keyword);
        return JSON.stringify(rows.filter(row => row.isVideoContext === false && row.contextKey === key));
    """)
    return Json.parseToJsonElement(result).jsonArray.map { item ->
        val row = item.jsonObject
        GeneralChatSummary(
            id = row.string("id"),
            title = row.string("title"),
            excerpt = row["excerpt"]?.jsonPrimitive?.contentOrNull.orEmpty(),
            updatedAtMs = row.getValue("updatedAt").jsonPrimitive.long,
            messageCount = row.getValue("messageCount").jsonPrimitive.int,
            matchedQuery = keyword.trim().ifEmpty { null }
        )
    }
}

internal suspend fun CoreReader.loadGeneral(id: String): TurnHistory? {
    val result = generalHistory(buildJsonObject { put("id", id) }, """
        const row = await history.loadConversation(key, input.id);
        if (!row) return "null";
        if (row.contextKey !== key || row.id !== input.id || row.isVideoContext !== false)
            throw new Error("普通对话与当前会话不匹配。");
        return JSON.stringify(row.messages);
    """)
    return if (result == "null") null else Json.parseToJsonElement(result).jsonArray.generalTurns()
}

internal suspend fun CoreReader.backfillGeneralIndex() {
    val payload = buildJsonObject {}
    val script = "return String(await biliscriptCore.reader.history.backfillGeneralIndex());"
    while (!evaluateWorker(payload, script).toBooleanStrict()) yield()
}

internal data class GeneralSaveResult(val removed: Set<String>, val canCompact: Boolean)

internal suspend fun CoreReader.saveGeneral(id: String, turns: TurnHistory): GeneralSaveResult {
    require(id.isNotBlank() && turns.isNotEmpty())
    // 当前状态只含选中段。保留其他段原文，工具和回答一起交给 finish，以免把工具结果当成问题。
    val segment = if (id == GENERAL_MAIN_STREAM_ID) turns.last().segmentId else null
    val result = generalHistory(buildJsonObject {
        put("id", id)
        segment?.let { put("segment", it) }
        put("messages", turns.generalMessages(segment ?: id))
        put("responseSize", turns.rows.last().toolMessages.size + 1)
    }, """
        let removed = [];
        const response = input.messages.splice(-input.responseSize);
        if (input.segment) {
            const previous = await history.loadConversation(key, input.id);
            const others = (previous?.messages ?? []).filter(m => (m.segmentId || "legacy") !== input.segment);
            input.messages = others.concat(input.messages);
        }
        await history.begin({
            kind:"chat", requestId:__winterUuid(), clipKey:key,
            conversationId:input.id, messages:input.messages
        }, {isVideoContext:false});
        const canCompact = await history.finish(key, "chat", response, undefined, undefined, keys => { removed = keys; });
        return JSON.stringify({removed, canCompact});
    """).asObject()
    return GeneralSaveResult(
        result.getValue("removed").jsonArray.mapTo(mutableSetOf()) { it.jsonPrimitive.content },
        result.getValue("canCompact").jsonPrimitive.boolean
    )
}

internal suspend fun CoreReader.deleteGeneral(id: String) {
    generalHistory(buildJsonObject { put("id", id) }, """
        await history.deleteConversation(key, input.id);
        return "deleted";
    """)
}

internal suspend fun CoreReader.deleteGeneralSegment(segmentId: String) {
    generalHistory(buildJsonObject {
        put("id", GENERAL_MAIN_STREAM_ID)
        put("segment", segmentId)
    }, """
        const row = await history.loadConversation(key, input.id);
        if (!row) return "deleted";
        const messages = row.messages.filter(m => (m.segmentId || "legacy") !== input.segment);
        if (messages.length) await history.saveConversation(key, {...row, messages, updatedAt:Date.now()});
        else await history.deleteConversation(key, input.id);
        return "deleted";
    """)
}

internal suspend fun CoreReader.nextGeneralSegment(previous: Turn, question: Turn): String =
    generalHistory(buildJsonObject {
        putJsonArray("messages") {
            addJsonObject {
                put("role", "user")
                writeSegment(previous)
            }
            addJsonObject {
                put("role", "assistant")
                writeSegment(previous)
            }
            addJsonObject {
                put("role", "user")
                put("content", question.question)
                question.quote?.let { put("quote", encodeChatQuote(it)) }
            }
        }
    }, "return history.prepareGeneralMessages(input.messages, Date.now()).segmentId;")
