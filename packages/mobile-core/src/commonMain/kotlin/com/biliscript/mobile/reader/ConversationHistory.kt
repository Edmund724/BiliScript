package com.biliscript.mobile.reader

import com.biliscript.mobile.core.JsFunctions
import kotlinx.serialization.json.*

internal const val GENERAL_MAIN_STREAM_ID = "general-main-stream"

internal class ConversationHistory(private val store: MobileStorage) {
    private companion object {
        const val ASSETS = "user-asset"
        const val FAMILY = "androidConversation:"
        val detailFields = setOf("messages", "danmakuDigest", "summaryAnchor")
        val searchFields = setOf("role", "content", "userInput", "quote", "slashSkill")
    }

    private fun prefix(clip: String) = "$FAMILY$clip:"
    private fun JsonObject.text(field: String) = (get(field) as? JsonPrimitive)?.takeIf { it.isString }?.content.orEmpty()
    private fun JsonObject.key() = prefix(text("contextKey")) + text("id")
    private fun record(key: String) = store.read(ASSETS, key)?.let { Json.parseToJsonElement(it) as? JsonObject }
    private fun pending(raw: String) = Json.parseToJsonElement(raw).jsonObject["conversation"] as? JsonObject

    fun clips() = store.keys(ASSETS).filter { it.startsWith(FAMILY) }
        .mapTo(mutableSetOf()) { it.removePrefix(FAMILY).substringBefore(':') }

    private fun records(clip: String?): Sequence<JsonObject> {
        val start = clip?.let(::prefix) ?: FAMILY
        return store.keys(ASSETS).asSequence().filter { it.startsWith(start) }.mapNotNull(::record)
            .filter { it.text("kind") != "live-text-tool" && (clip == null || it.text("contextKey") == clip) }
    }

    fun latest(clip: String): String? = store.serialized {
        records(clip).filter { it.text("id").isNotBlank() }.maxByOrNull {
            (it["updatedAt"] as? JsonPrimitive)?.longOrNull ?: (it["createdAt"] as? JsonPrimitive)?.longOrNull ?: 0L
        }?.text("id")?.trim()
    }

    private fun summaries(clip: String?, search: Boolean) = buildJsonArray {
        for (row in records(clip)) {
            val messages = row["messages"] as? JsonArray ?: JsonArray(emptyList())
            addJsonObject {
                row.forEach { (key, value) -> if (key !in detailFields) put(key, value) }
                put("messageCount", messages.size)
                put("hasImages", messages.any { ((it as? JsonObject)?.get("images") as? JsonArray)?.isNotEmpty() == true })
                if (search) putJsonArray("messages") {
                    for (item in messages) {
                        val message = item as? JsonObject ?: continue
                        if (message.text("role") == "user" || message.text("role") == "assistant") {
                            add(JsonObject(message.filterKeys { it in searchFields }))
                        }
                    }
                }
            }
        }
    }

    private fun delete(keys: List<String>) {
        store.remove(ASSETS, keys)
        // 保留生成任务占位到 finish，阻止迟到的回答写回已删记录。
        store.updateChatTasks { raw -> if (pending(raw)?.key() in keys) "{}" else raw }
    }

    private fun save(owner: Any, clip: String, data: String, taskClip: String?): List<String> {
        val row = Json.parseToJsonElement(data).jsonObject
        require(row.text("id").isNotBlank() && row.text("contextKey") == clip && row.text("kind") == "chat")
        val key = row.key()
        if (taskClip != null && store.chatTask(owner, taskClip)?.let(::pending)?.key() != key) return emptyList()
        store.persist(ASSETS, listOf(LocalRecord(key, data)))
        val limit = store.historyLimit()
        if (limit <= 0) return emptyList()
        val mainGeneralKey = prefix("general") + GENERAL_MAIN_STREAM_ID
        val others = store.keys(ASSETS).filter { it != key && it != mainGeneralKey && it.startsWith(FAMILY) }
        if (others.size < limit) return emptyList()
        val removed = others.map { name ->
            name to ((record(name)?.get("updatedAt") as? JsonPrimitive)?.longOrNull ?: 0L)
        }.sortedByDescending { it.second }.drop(limit - 1).map { it.first }
        delete(removed)
        val start = prefix(clip)
        return removed.filter { it.startsWith(start) }.map { it.removePrefix(start) }
    }

    private fun patch(owner: Any, clip: String, id: String, patch: JsonObject): Boolean {
        val key = prefix(clip) + id
        val anchor = patch.getValue("anchor")
        // TS 校验摘要覆盖的消息边界，提交时复核目标，避免覆盖同期修改。
        fun apply(row: JsonObject?, target: JsonObject): JsonObject? {
            if (row == null || row.key() != key || row["updatedAt"] != target["updatedAt"] ||
                row["summaryAnchor"] != target["summaryAnchor"] ||
                row["messages"]?.jsonArray?.size != target.getValue("count").jsonPrimitive.int) return null
            return JsonObject(row + ("summaryAnchor" to anchor))
        }
        patch["active"]?.jsonObject?.let { target ->
            val task = store.chatTask(owner, clip) ?: return@let
            val updated = apply(pending(task), target) ?: return@let
            val next = buildJsonObject { put("conversation", updated) }.toString()
            store.updateChatTasks { if (it == task) next else it }
        }
        val target = patch["saved"]?.jsonObject ?: return false
        val updated = apply(record(key), target) ?: return false
        store.persist(ASSETS, listOf(LocalRecord(key, updated.toString())))
        return true
    }

    fun install(owner: Any, host: JsFunctions) {
        fun command(name: String, action: (Array<out Any?>) -> String?) {
            host.function(name) { args ->
                try {
                    store.serialized { action(args) }
                } catch (_: Exception) {
                    "无法读写本地对话，请检查设备存储空间后重试。"
                }
            }
        }
        command("readConversation") { args ->
            val row = record(prefix(args[0] as String) + (args[1] as String))
            row?.takeIf { args[2] != true || "summaryAnchor" in it }?.toString()
        }
        command("listConversations") { args -> summaries(args[0] as String?, args[1] as Boolean).toString() }
        command("saveConversation") { args ->
            Json.encodeToString(save(owner, args[0] as String, args[1] as String, args[2] as String?))
        }
        command("deleteConversation") { args ->
            delete(listOf(prefix(args[0] as String) + (args[1] as String)))
            "[]"
        }
        command("patchConversationSummary") { args ->
            val changed = patch(owner, args[0] as String, args[1] as String, Json.parseToJsonElement(args[2] as String).jsonObject)
            "[$changed]"
        }
    }
}
