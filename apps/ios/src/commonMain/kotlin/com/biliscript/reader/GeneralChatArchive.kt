package com.biliscript.reader

import kotlinx.serialization.json.*

// 与 worker 的 __bsStorage 一致。rows 为 [{key, json}]，keys 为 JSON 字符串数组。
interface GeneralChatArchive {
    fun chatAssetKeys(): String?
    fun readChatAsset(key: String): String?
    fun writeChatAssets(rows: String): Boolean
    fun removeChatAssets(keys: String): Boolean
}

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

internal suspend fun CoreReader.saveGeneral(id: String, turns: TurnHistory): Set<String> {
    require(id.isNotBlank() && turns.isNotEmpty())
    // 等待最后的流式增量后，成对调用 begin/finish，避免将会话锁带出本次 worker 求值。
    val removed = generalHistory(buildJsonObject {
        put("id", id)
        put("messages", turns.generalMessages(id))
        put("limit", chatHistoryLimit)
    }, """
        const {storage} = biliscriptCore;
        const config = await storage.get("local", "androidConfig");
        await storage.set("local", "androidConfig", {
            ...config, settings: {...config?.settings, chatHistoryMaxCount:input.limit}
        });
        const prefix = biliscriptCore.conversationPrefix(key);
        const keys = () => storage.listKeys("user-asset", prefix);
        const before = input.limit > 0 ? await keys() : [];
        const assistant = input.messages.pop();
        await history.begin({
            kind:"chat", requestId:__winterUuid(), clipKey:key,
            conversationId:input.id, messages:input.messages
        }, {isVideoContext:false});
        await history.finish(key, "chat", assistant);
        if (before.length < input.limit || !before.length) return "[]";
        const remaining = new Set(await keys());
        return JSON.stringify(before.filter(k => !remaining.has(k)).map(k => k.slice(prefix.length)));
    """)
    return Json.decodeFromString<Set<String>>(removed)
}

internal suspend fun CoreReader.deleteGeneral(id: String) {
    generalHistory(buildJsonObject { put("id", id) }, """
        await history.deleteConversation(key, input.id);
        return "deleted";
    """)
}
