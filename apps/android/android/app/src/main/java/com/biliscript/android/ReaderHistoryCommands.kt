package com.biliscript.android

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONArray
import org.json.JSONObject

internal inline fun MutableStateFlow<ReaderEvent?>.updateSnapshot(key: String, edit: (JSONObject) -> Unit) {
    update { event ->
        if (event?.clipKey != key) return@update event
        val payload = JSONObject(event.json)
        edit(payload.getJSONObject("snapshot"))
        ReaderEvent(payload)
    }
}

internal fun MutableStateFlow<ReaderEvent?>.updateSnapshot(key: String, name: String, value: Any?) {
    updateSnapshot(key) { it.put(name, value) }
}

private fun JSONArray.optNonBlankString(index: Int): String? {
    if (index >= length() || isNull(index)) return null
    return (opt(index) as? String)?.trim()?.takeIf { it.isNotEmpty() }
}

internal fun ReaderHost.registerHistoryCommands(
    access: Mutex,
    current: MutableStateFlow<ReaderEvent?>,
    evaluate: suspend (String, String, String) -> String
) {
    fun selected(key: String): JSONObject {
        val event = current.value
        require(event != null && event.clipKey == key) { "当前视频已切换，请重新打开视频。" }
        return JSONObject(event.json).getJSONObject("snapshot")
    }

    suspend fun history(method: String, args: JSONArray): String = evaluate(
        "biliscriptCore.reader.history.$method(...JSON.parse(__winterInput())).then(value => JSON.stringify(value ?? null))",
        "无法读写本地阅读记录，请检查设备存储空间后重试。", args.toString()
    )

    register("loadCommunity") { args ->
        val clip = selected(args.getString(0)).getJSONObject("clip")
        evaluate(
            "biliscriptCore.loadCommunity(JSON.parse(__winterInput())).then(JSON.stringify)",
            "无法加载热评和弹幕，请检查网络连接后重试。", clip.toString()
        )
    }
    register("loadOverview") { args ->
        history("loadOverview", JSONArray().put(args.getString(0)))
    }
    register("saveNoteDraft") { args ->
        access.withLock {
            val key = args.getString(0)
            val markdown = args.getString(1)
            history("saveNoteDraft", JSONArray().put(key).put(markdown))
            current.updateSnapshot(key, "noteDraft", markdown)
            "null"
        }
    }
    register("saveHighlights") { args ->
        access.withLock {
            val key = args.getString(0)
            val highlights = args.getJSONArray(1)
            history("saveHighlights", JSONArray().put(key).put(highlights))
            current.updateSnapshot(key, "highlights", highlights)
            "null"
        }
    }
    register("listAllConversations") { args ->
        val keyword = if (args.length() >= 1 && !args.isNull(0)) (args.opt(0) as? String).orEmpty() else ""
        history("listAllConversations", JSONArray().put(keyword))
    }
    register("listConversations") { args ->
        val key = args.optNonBlankString(0) ?: current.value?.clipKey ?: return@register "[]"
        history("listConversations", JSONArray().put(key))
    }
    register("loadConversation") { args ->
        val key = args.optNonBlankString(1) ?: current.value?.clipKey ?: return@register "null"
        history("loadConversation", JSONArray().put(key).put(args.getString(0)))
    }
    register("saveConversation") { args ->
        access.withLock {
            val value = args.getJSONObject(0)
            val key = value.getString("contextKey")
            history("saveConversation", JSONArray().put(key).put(value))
            current.updateSnapshot(key, "conversationId", value.getString("id"))
            "null"
        }
    }
    register("deleteConversation") { args ->
        access.withLock {
            val key = args.optNonBlankString(1) ?: current.value?.clipKey ?: return@withLock "null"
            val id = args.getString(0)
            history("deleteConversation", JSONArray().put(key).put(id))
            val currentSnapshot = current.value
                ?.takeIf { it.clipKey == key }
                ?.let { JSONObject(it.json).getJSONObject("snapshot") }
            if (currentSnapshot?.optString("conversationId") == id) {
                current.updateSnapshot(key, "conversationId", null)
            }
            "null"
        }
    }
}
