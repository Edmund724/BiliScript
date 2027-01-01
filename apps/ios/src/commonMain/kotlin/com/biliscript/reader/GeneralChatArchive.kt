package com.biliscript.reader

import com.biliscript.mobile.chat.segmentSearchTerms
import com.biliscript.mobile.core.encodeChatQuote
import com.biliscript.mobile.reader.searchConversationMessages
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import kotlinx.coroutines.yield
import kotlinx.serialization.json.*

internal data class GeneralChatSummary(
    val id: String,
    val title: String,
    val excerpt: String,
    val updatedAtMs: Long,
    val messageCount: Int,
    val matchedQuery: String?,
    val segment: String? = null
)

internal val Turn.generalSegment get() = segmentId?.trim()?.takeIf { it.isNotEmpty() } ?: "legacy"

internal fun TurnHistory.segmentSummary(): GeneralChatSummary = GeneralChatSummary(
    id = GENERAL_MAIN_STREAM_ID,
    title = first().question.take(96),
    excerpt = last().answer.take(96),
    updatedAtMs = last().createdAtMs ?: 0L,
    messageCount = sumOf { 2 + it.followUpQuestions.size },
    matchedQuery = null,
    segment = last().generalSegment
)

internal suspend fun CoreReader.loadSegment(segment: String?): TurnHistory? {
    val store = chatStore
    if (store != null) return withContext(Dispatchers.Default) {
        val row = store.readSegment(segment) ?: return@withContext null
        row.getValue("messages").jsonArray.generalTurns().takeIf { it.isNotEmpty() }
    }
    val stream = loadGeneral(GENERAL_MAIN_STREAM_ID) ?: return null
    val selected = segment ?: stream.lastOrNull()?.generalSegment ?: return null
    return TurnHistory(stream.rows.filter { it.turn.generalSegment == selected }).takeIf { it.isNotEmpty() }
}

private fun GeneralChatSummary.matches(terms: List<String>, messages: Sequence<String>): GeneralChatSummary? {
    val remaining = terms.filterNot { title.contains(it, true) || excerpt.contains(it, true) }.toMutableSet()
    if (remaining.isEmpty()) return this
    for (message in messages) {
        remaining.removeAll { message.contains(it, true) }
        if (remaining.isEmpty()) return this
    }
    return null
}

internal suspend fun CoreReader.generalTopics(query: String): List<GeneralChatSummary> = withContext(Dispatchers.Default) {
    val store = chatStore
    val keyword = query.trim()
    val terms = segmentSearchTerms(keyword)
    if (store == null) {
        val separate = generalConversations(keyword).filterNot { it.id == GENERAL_MAIN_STREAM_ID }
        val rows = loadGeneral(GENERAL_MAIN_STREAM_ID)?.rows.orEmpty().groupBy { it.turn.generalSegment }
        return@withContext separate + rows.values.mapNotNull { turns ->
            val summary = TurnHistory(turns).segmentSummary()
            if (keyword.isEmpty()) summary else summary.matches(terms, turns.asSequence().flatMap { (turn) ->
                listOf(turn.question, turn.answer) + turn.followUpQuestions
            })?.copy(matchedQuery = keyword)
        }
    }
    val result = mutableListOf<GeneralChatSummary>()
    val limit = 64
    var offset = 0
    do {
        ensureActive()
        val page = store.generalTopics(offset, limit)
        val rows = page.map { item ->
            GeneralChatSummary(item.id, item.label.orEmpty(), item.preview, item.updated, item.messageCount, null, item.segment)
        }
        if (keyword.isEmpty()) result.addAll(rows)
        else {
            val (segments, separate) = rows.partition { it.segment != null }
            for (row in segments) {
                ensureActive()
                val messages = sequence {
                    for (message in store.searchMessages(row.id, row.segment)) {
                        val raw = message.jsonObject
                        yield((raw["userInput"] ?: raw["content"])?.jsonPrimitive?.contentOrNull.orEmpty())
                    }
                }
                row.matches(terms, messages)?.let { result.add(it.copy(matchedQuery = keyword)) }
            }
            val matches = searchConversationMessages(
                separate, keyword, { store.searchMessages(it.id, null) }, { input, script -> evaluateWorker(input, script) }
            ) { row, excerpt -> row.copy(excerpt = excerpt, matchedQuery = keyword) }
            for (row in matches) {
                if (row.matchedQuery != null || row.title.contains(keyword, true) || row.excerpt.contains(keyword, true)) {
                    result.add(row.copy(matchedQuery = keyword))
                }
            }
        }
        offset += page.size
    } while (page.size == limit)
    result
}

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

internal suspend fun CoreReader.saveGeneral(id: String, turns: TurnHistory, persisted: Int = 0): GeneralSaveResult {
    require(id.isNotBlank() && turns.isNotEmpty())
    val segment = if (id == GENERAL_MAIN_STREAM_ID) turns.last().segmentId else null
    val incremental = segment != null && chatStore != null
    val result = generalHistory(buildJsonObject {
        put("id", id)
        segment?.let { put("segment", it) }
        put("incremental", incremental)
        putJsonArray("changes") {
            // 编辑先写可重试的问题，回答落盘时替换该占位轮。未保存的本地重试项与下一轮一起补齐。
            val first = if (incremental) minOf(persisted, turns.lastIndex) else turns.lastIndex
            for (index in first..turns.lastIndex) addJsonObject {
                val messages = turns.generalMessages(segment ?: id, if (incremental) index..index else turns.indices)
                put("messages", messages)
                put("responseSize", turns.rows[index].toolMessages.size + 1)
                if (incremental && index < persisted) put("replaceFromId", messages.first().jsonObject.getValue("id"))
            }
        }
    }, """
        const removed = [];
        let canCompact = false;
        for (const change of input.changes) {
            const response = change.messages.splice(-change.responseSize);
            if (input.segment && !input.incremental) {
                const previous = await history.loadConversation(key, input.id);
                const others = (previous?.messages ?? []).filter(m => (m.segmentId || "legacy") !== input.segment);
                change.messages = others.concat(change.messages);
            }
            await history.begin({
                kind:"chat", requestId:__winterUuid(), clipKey:key,
                conversationId:input.id, messages:change.messages, incremental:input.incremental,
                activeSegmentId:input.segment, replaceFromId:change.replaceFromId
            }, {isVideoContext:false});
            canCompact = await history.finish(key, "chat", response, undefined, undefined, keys => removed.push(...keys));
        }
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
    val store = chatStore
    if (store != null) {
        withContext(Dispatchers.Default) {
            check(store.deleteSegment(segmentId) || store.readSegment(segmentId) == null)
        }
        return
    }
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
