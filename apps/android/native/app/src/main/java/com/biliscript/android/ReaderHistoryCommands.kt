package com.biliscript.android

import com.biliscript.android.model.GENERAL_MAIN_STREAM_ID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

internal fun MutableStateFlow<ReaderEvent?>.updateSnapshot(key: String, edit: (JSONObject) -> Unit) {
    update { event ->
        if (event?.clipKey != key) return@update event
        event.editSnapshot(edit)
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
        return event.payload.getJSONObject("snapshot")
    }

    suspend fun history(method: String, args: JSONArray): String = evaluate(
        "biliscriptCore.reader.history.$method(...JSON.parse(__winterInput())).then(value => JSON.stringify(value ?? null))",
        "无法读写本地阅读记录，请检查设备存储空间后重试。", args.toString()
    )

    register("loadCommunity") { args ->
        val clip = selected(args.getString(0)).getJSONObject("clip")
        evaluate(
            "biliscriptCore.loadCommunity(JSON.parse(__winterInput())).then(JSON.stringify)",
            "无法加载评论和弹幕，请检查网络连接后重试。", clip.toString()
        )
    }
    register("loadOfficialSummary") { args ->
        access.withLock {
            val key = args.getString(0)
            selected(key)
            // 中断 QuickJS 求值会销毁同一引擎中的字幕会话。
            withContext(NonCancellable) {
                evaluate(
                    "biliscriptCore.reader.loadOfficialSummary(__winterInput()).then(JSON.stringify)",
                    "未获取到 B 站 AI 总结。", key
                )
            }
        }
    }
    register("loadOverview") { args ->
        withContext(Dispatchers.IO) { storage.history.overview(args.getString(0)) ?: "null" }
    }
    register("saveHighlights") { args ->
        access.withLock {
            val key = args.getString(0)
            val highlights = withContext(Dispatchers.IO) {
                storage.history.saveHighlights(key, args.getJSONArray(1).toString())
            }
            current.updateSnapshot(key, "highlights", JSONArray(highlights))
            "null"
        }
    }
    register("listAllConversations") { args ->
        val keyword = if (args.length() >= 1 && !args.isNull(0)) (args.opt(0) as? String).orEmpty() else ""
        withContext(Dispatchers.IO) { storage.history.listConversations(null, keyword) }
    }
    register("listConversations") { args ->
        val key = args.optNonBlankString(0) ?: current.value?.clipKey ?: return@register "[]"
        val keyword = args.optNonBlankString(1).orEmpty()
        withContext(Dispatchers.IO) { storage.history.listConversations(key, keyword) }
    }
    register("loadConversation") { args ->
        val key = args.optNonBlankString(1) ?: current.value?.clipKey ?: return@register "null"
        val id = args.getString(0)
        val row = withContext(Dispatchers.IO) { storage.history.loadConversation(key, id) }
        if (row != null && id == GENERAL_MAIN_STREAM_ID) scheduleGeneralIndex()
        row ?: "null"
    }
    register("saveConversation") { args ->
        access.withLock {
            val value = args.getJSONObject(0)
            val key = value.getString("contextKey")
            history("saveConversation", JSONArray().put(key).put(value))
            if (value.getString("id") == GENERAL_MAIN_STREAM_ID) scheduleGeneralIndex()
            current.updateSnapshot(key, "conversationId", value.getString("id"))
            "null"
        }
    }
    register("deleteConversation") { args ->
        access.withLock {
            val key = args.optNonBlankString(1) ?: current.value?.clipKey ?: return@withLock "null"
            val id = args.getString(0)
            withContext(Dispatchers.IO) { storage.history.deleteConversation(key, id) }
            val currentSnapshot = current.value
                ?.takeIf { it.clipKey == key }
                ?.snapshotModel
            if (currentSnapshot?.conversationId == id) {
                current.updateSnapshot(key, "conversationId", null)
            }
            "null"
        }
    }
}
