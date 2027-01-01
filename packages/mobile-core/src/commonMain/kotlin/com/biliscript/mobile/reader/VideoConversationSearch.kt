package com.biliscript.mobile.reader

import com.biliscript.mobile.core.mobileCoreJson
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.*

// 只向搜索 worker 提供问题、追加提问与最终回答。附件、引用和工具结果不参与检索。
@Serializable
private class SearchNotes(val turns: List<SearchTurn>)

@Serializable
private class SearchTurn(
    val question: String, val answer: String, val toolMessages: List<SearchMessage> = emptyList(),
    val followUps: List<String> = emptyList()
)

@Serializable
private class SearchMessage(val role: String, val content: String? = null)

internal fun videoRecallMessages(data: String) = buildJsonArray {
    fun message(role: String, text: String) = addJsonObject {
        put("role", role)
        put("content", text)
    }
    for (turn in mobileCoreJson.decodeFromString<SearchNotes>(data).turns) {
        message("user", turn.question)
        for (part in turn.toolMessages) {
            if (part.role == "user") message("user", checkNotNull(part.content))
        }
        for (question in turn.followUps) message("user", question)
        message("assistant", turn.answer)
    }
}

internal suspend fun <T> searchVideoConversations(
    rows: List<T>,
    keyword: String,
    read: suspend (T) -> String?,
    evaluate: suspend (JsonObject, String) -> String,
    matched: (T, String) -> T
): List<T> = searchConversationMessages(rows, keyword, { row -> read(row)?.let(::videoRecallMessages) }, evaluate, matched)

internal suspend fun <T> searchConversationMessages(
    rows: List<T>,
    keyword: String,
    read: suspend (T) -> JsonArray?,
    evaluate: suspend (JsonObject, String) -> String,
    matched: (T, String) -> T
): List<T> {
    val results = mutableListOf<T>()
    val context = currentCoroutineContext()
    // 同一次查询复用 worker，分批读取，避免同时保留所有视频对话的正文。
    for (batch in rows.chunked(16)) {
        val records = batch.mapNotNull { row ->
            context.ensureActive()
            val messages = read(row) ?: return@mapNotNull null
            context.ensureActive()
            // 读取目录后被删除的轨道不能再显示之前的预览。
            if (messages.isEmpty()) null else row to messages
        }
        if (records.isEmpty()) continue
        val result = evaluate(buildJsonObject {
            put("keyword", keyword)
            put("threads", JsonArray(records.map { it.second }))
        }, """
            return JSON.stringify(input.threads.map(messages =>
                biliscriptCore.findConversationExcerpt(messages, input.keyword)));
        """)
        val excerpts = Json.parseToJsonElement(result).jsonArray
        check(excerpts.size == records.size)
        records.forEachIndexed { index, (row, _) ->
            val excerpt = excerpts[index].jsonPrimitive.contentOrNull
            results += if (excerpt == null) row else matched(row, excerpt)
        }
    }
    return results
}
