package com.biliscript.android

import android.os.SystemClock
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Job
import org.json.JSONArray
import org.json.JSONObject

internal fun assistantMessageId(requestId: String): String = "assistant_$requestId"

internal fun chatToolResultProgress(status: String, sourceCount: Int): String = when {
    status == "failed" -> "工具调用失败"
    status == "cancelled" -> "工具调用已取消"
    sourceCount > 0 -> "已检索 ${sourceCount} 条资料"
    else -> "正在整理资料"
}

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
    private val chapters = mutableListOf<JSONObject>()
    private var hasConclusion = false
    private val thinking = StringBuilder()
    private val toolSteps = mutableListOf<JSONObject>()
    private val toolTurnMessages = mutableListOf<JSONObject>()
    private var processStartedAtMs: Long? = null
    private var processElapsedMs: Long? = null
    private var chatNotice: String? = null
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
        val stepsArray = JSONArray().apply {
            toolSteps.forEach { put(JSONObject(it.toString())) }
        }
        return JSONObject().put("kind", kind).put("requestId", id).put("conversationId", conversationId)
            .put("progress", progress).put("partialText", text.toString()).put("partialThinking", thinking.toString())
            .put("partialChapters", JSONArray(chapters)).put("hasConclusion", hasConclusion)
            .put("partialToolSteps", stepsArray).put("chatNotice", chatNotice)
            .put("processStartedAtMs", processStartedAtMs).put("processElapsedMs", processElapsedMs)
    }

    private fun upsertToolStep(id: String?, name: String, query: String?, status: String, sources: JSONArray?) {
        val resolvedId = id?.takeIf { it.isNotBlank() } ?: "tool_${toolSteps.size}_$name"
        val existingIndex = toolSteps.indexOfFirst { step ->
            val stepId = step.optString("id")
            if (!id.isNullOrBlank()) {
                stepId == id
            } else {
                step.optString("name") == name &&
                    step.optString("query") == (query ?: "") &&
                    step.optString("status") == "searching"
            }
        }
        val payload = JSONObject().apply {
            put("id", if (existingIndex >= 0) toolSteps[existingIndex].optString("id", resolvedId) else resolvedId)
            put("name", name)
            val effectiveQuery = query ?: toolSteps.getOrNull(existingIndex)?.optString("query")
            if (!effectiveQuery.isNullOrBlank()) put("query", effectiveQuery)
            put("status", status)
            if (sources != null && sources.length() > 0) {
                put("sources", JSONArray(sources.toString()))
            } else if (existingIndex >= 0) {
                toolSteps[existingIndex].optJSONArray("sources")?.let { put("sources", JSONArray(it.toString())) }
            }
        }
        if (existingIndex >= 0) {
            toolSteps[existingIndex] = payload
        } else {
            toolSteps.add(payload)
        }
    }

    @Synchronized
    fun accept(update: JSONObject): Boolean {
        check(update.getString("clipKey") == key && update.getString("requestId") == id)
        when (update.getString("type")) {
            "progress" -> progress = update.getString("message")
            "overview-delta" -> {
                if (update.optBoolean("reset")) {
                    text.clear()
                    chapters.clear()
                    hasConclusion = false
                }
                if (update.optBoolean("hasConclusion")) hasConclusion = true
                update.optJSONObject("chapter")?.let(chapters::add)
                text.append(update.getString("text"))
            }
            "overview-ready" -> return false
            "chat" -> {
                check(update.getString("conversationId") == conversationId)
                val event = update.getJSONObject("event")
                val type = event.getString("type")
                if (processStartedAtMs == null && (type == "tool-call" || type == "tool-result" ||
                        (type == "reasoning" && event.getString("data").isNotBlank()))) {
                    processStartedAtMs = SystemClock.elapsedRealtime()
                    update.put("processStartedAtMs", processStartedAtMs)
                }
                if (type != "tool-turn") chatNotice = null
                when (type) {
                    "reasoning" -> {
                        progress = "正在思考"
                        thinking.append(event.getString("data"))
                    }
                    "token" -> {
                        progress = "正在生成内容"
                        val data = event.getString("data")
                        val start = processStartedAtMs
                        if (start != null && processElapsedMs == null && data.isNotBlank()) {
                            processElapsedMs = SystemClock.elapsedRealtime() - start
                            update.put("processElapsedMs", processElapsedMs)
                        }
                        text.append(data)
                    }
                    "tool-call" -> {
                        val toolName = event.optString("name", "web_search")
                        val query = event.optJSONObject("args")?.optString("query").orEmpty()
                        progress = if (query.isNotBlank()) "正在检索：$query" else "正在查询资料"
                        upsertToolStep(
                            id = event.optString("id").takeIf { it.isNotBlank() },
                            name = toolName,
                            query = query.takeIf { it.isNotBlank() },
                            status = event.optString("status", "searching"),
                            sources = null
                        )
                    }
                    "tool-result" -> {
                        val toolName = event.optString("name", "web_search")
                        val query = event.optString("query").orEmpty()
                        val status = event.optString("status", "done")
                        val sources = event.optJSONArray("sources")
                        val count = sources?.length() ?: event.optInt("resultCount", 0)
                        progress = chatToolResultProgress(status, count)
                        upsertToolStep(
                            id = event.optString("id").takeIf { it.isNotBlank() },
                            name = toolName,
                            query = query.takeIf { it.isNotBlank() },
                            status = status,
                            sources = sources
                        )
                    }
                    "tool-turn" -> {
                        val msgs = event.optJSONArray("messages")
                        if (msgs != null) {
                            for (i in 0 until msgs.length()) {
                                msgs.optJSONObject(i)?.let { toolTurnMessages.add(JSONObject(it.toString())) }
                            }
                        }
                    }
                    "notice" -> {
                        val msg = event.optString("data").trim()
                        if (msg.isNotEmpty()) {
                            chatNotice = msg
                            progress = msg
                        }
                    }
                    "stream-reset" -> {
                        if (toolSteps.isEmpty()) processStartedAtMs = null
                        processElapsedMs = null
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

    @Synchronized
    fun result(terminal: JSONObject): Any? = when {
        terminal.getString("type") == "failed" -> null
        kind == "overview" -> terminal.optJSONObject("analysis")
        else -> {
            val cancelled = terminal.getString("type") == "cancelled"
            val assistant = JSONObject().put("id", assistantMessageId(id))
                .put("role", "assistant").put("content", text.toString())
                .put("thinking", thinking.toString().ifEmpty { null })
                .put("processElapsedMs", processElapsedMs ?: processStartedAtMs?.let { SystemClock.elapsedRealtime() - it })
                .put("stopped", true.takeIf { cancelled })
            if (!cancelled) {
                terminal.optJSONObject("event")?.optJSONArray("questions")?.let { assistant.put("questions", it) }
            }
            if (toolSteps.isNotEmpty()) {
                assistant.put("toolSteps", JSONArray().apply {
                    for (step in toolSteps) {
                        val saved = JSONObject(step.toString())
                        if (cancelled && saved.optString("status") == "searching") saved.put("status", "cancelled")
                        put(saved)
                    }
                })
            }
            if (toolTurnMessages.isNotEmpty()) {
                JSONArray().apply {
                    toolTurnMessages.forEach { put(JSONObject(it.toString())) }
                    put(assistant)
                }
            } else {
                assistant
            }
        }
    }
}
