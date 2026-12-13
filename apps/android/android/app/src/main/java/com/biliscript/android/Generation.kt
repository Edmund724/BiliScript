package com.biliscript.android

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Job
import org.json.JSONObject

internal class Generation(val input: JSONObject, val network: NativeHttp) {
    val key = input.getString("clipKey")
    val id = input.getString("requestId")
    val kind = input.getString("kind")
    val conversationId = if (kind == "chat") input.getString("conversationId") else null
    val finished = CompletableDeferred<Boolean>()
    lateinit var job: Job
    var offset = 0L
        private set
    private val text = StringBuilder()
    private val thinking = StringBuilder()
    var progress = ""
        private set

    fun stop() {
        if (finished.complete(true)) network.close()
    }

    fun event(type: String) = JSONObject().put("type", type).put("clipKey", key).put("requestId", id)
    fun failed(message: String) = event("failed").put("error", message)

    @Synchronized
    fun preview(offsets: MutableMap<String, Long>): JSONObject {
        offsets[id] = offset
        return JSONObject().put("kind", kind).put("requestId", id).put("conversationId", conversationId)
            .put("progress", progress).put("partialText", text.toString()).put("partialThinking", thinking.toString())
    }

    @Synchronized
    fun accept(update: JSONObject): Boolean {
        check(update.getString("clipKey") == key && update.getString("requestId") == id)
        when (update.getString("type")) {
            "progress" -> progress = update.getString("message")
            "overview-delta" -> text.append(update.getString("text"))
            "overview-ready" -> return false
            "chat" -> {
                check(update.getString("conversationId") == conversationId)
                val event = update.getJSONObject("event")
                when (event.getString("type")) {
                    "reasoning" -> {
                        progress = "正在思考"
                        thinking.append(event.getString("data"))
                    }
                    "token" -> {
                        progress = "正在生成内容"
                        text.append(event.getString("data"))
                    }
                    "tool-call" -> progress = "正在查询资料"
                    "stream-reset" -> {
                        thinking.clear()
                        text.clear()
                    }
                    "done" -> return false
                }
            }
            else -> error("生成事件无效，请重新生成。")
        }
        offset++
        return true
    }

    fun result(terminal: JSONObject): JSONObject? = when {
        terminal.getString("type") == "failed" -> null
        kind == "overview" -> terminal.optJSONObject("analysis")
        else -> JSONObject().put("role", "assistant").put("content", text.toString())
            .put("thinking", thinking.toString().ifEmpty { null })
            .put("stopped", true.takeIf { terminal.getString("type") == "cancelled" })
    }
}
