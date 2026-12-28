package com.biliscript.mobile.chat

import androidx.compose.runtime.Immutable
import com.biliscript.mobile.reader.ActiveTaskItem
import com.biliscript.mobile.reader.OverviewChapter
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

private const val STREAM_FRAME_MS = 40L

@Immutable
internal data class ChatFrame(
    val requestId: String,
    val conversationId: String,
    val eventType: String,
    val data: String = "",
    val toolName: String? = null,
    val toolQuery: String? = null,
    val code: String? = null,
    val toolId: String? = null,
    val toolStatus: String? = null,
    val processStartedAtMs: Long? = null,
    val processElapsedMs: Long? = null,
    val toolSources: List<ChatSearchSourceItem> = emptyList(),
    val questions: List<String> = emptyList()
)

@Immutable
internal data class OverviewFrame(
    val requestId: String,
    val text: String,
    val reset: Boolean,
    val chapter: OverviewChapter? = null,
    val hasConclusion: Boolean = false
)

internal fun chatToolResultProgress(status: String, sourceCount: Int): String = when {
    status == "failed" -> "工具调用失败"
    status == "cancelled" -> "工具调用已取消"
    sourceCount > 0 -> "已检索 ${sourceCount} 条资料"
    else -> "正在整理资料"
}

internal class GenerationStream(private val scope: CoroutineScope) {
    private val preview = MutableStateFlow<ActiveTaskItem?>(null)
    val state = preview.asStateFlow()

    private val text = StringBuilder()
    private val thinking = StringBuilder()
    private var pendingProgress: String? = null
    private var frameJob: Job? = null

    private val hasPendingFrame: Boolean
        get() = text.isNotEmpty() || thinking.isNotEmpty() || pendingProgress != null

    fun replace(task: ActiveTaskItem?) {
        frameJob?.cancel()
        frameJob = null
        text.clear()
        thinking.clear()
        pendingProgress = null
        preview.value = task
    }

    fun flush() {
        val task = preview.value ?: return
        if (!hasPendingFrame) return
        preview.value = task.copy(
            partialText = if (text.isEmpty()) task.partialText else task.partialText + text,
            partialThinking = if (thinking.isEmpty()) task.partialThinking else task.partialThinking + thinking,
            chatNotice = null,
            progress = pendingProgress ?: task.progress
        )
        text.clear()
        thinking.clear()
        pendingProgress = null
    }

    private fun scheduleFrame() {
        if (frameJob != null) return
        flush()
        frameJob = scope.launch {
            delay(STREAM_FRAME_MS)
            while (hasPendingFrame) {
                flush()
                delay(STREAM_FRAME_MS)
            }
            frameJob = null
        }
    }

    fun progress(message: String) {
        pendingProgress = message
        flush()
    }

    fun appendOverview(event: OverviewFrame) {
        if (preview.value == null) replace(ActiveTaskItem(event.requestId, "overview"))
        if (preview.value?.requestId != event.requestId) return
        if (event.reset) replace(preview.value?.copy(partialText = "", partialChapters = emptyList(), hasConclusion = false))
        text.append(event.text)
        if (event.chapter != null || event.hasConclusion) {
            flush()
            val task = preview.value ?: return
            preview.value = task.copy(
                partialChapters = event.chapter?.let { task.partialChapters + it } ?: task.partialChapters,
                hasConclusion = task.hasConclusion || event.hasConclusion
            )
            return
        }
        scheduleFrame()
    }

    fun acceptChat(event: ChatFrame, toolLabel: (String, String?) -> String) {
        if (preview.value == null) {
            replace(ActiveTaskItem(event.requestId, "chat", conversationId = event.conversationId))
        }
        val task = preview.value ?: return
        if (task.requestId != event.requestId) return
        if (event.processStartedAtMs != null || event.processElapsedMs != null) {
            preview.value = task.copy(
                processStartedAtMs = event.processStartedAtMs ?: task.processStartedAtMs,
                processElapsedMs = event.processElapsedMs
            )
        }
        when (event.eventType) {
            "reasoning" -> {
                pendingProgress = "正在思考"
                thinking.append(event.data)
                scheduleFrame()
            }
            "token" -> {
                pendingProgress = "正在生成内容"
                text.append(event.data)
                scheduleFrame()
            }
            "tool-call", "tool-result" -> updateTool(event, toolLabel)
            "notice" -> if (event.data.isNotBlank()) {
                flush()
                preview.value = preview.value?.copy(chatNotice = event.data, progress = event.data)
            }
            "stream-reset" -> replace(
                task.copy(
                    partialText = "", partialThinking = "", chatNotice = null,
                    processStartedAtMs = task.processStartedAtMs.takeIf { task.partialToolSteps.isNotEmpty() },
                    processElapsedMs = null, progress = pendingProgress ?: task.progress
                )
            )
        }
    }

    private fun updateTool(event: ChatFrame, toolLabel: (String, String?) -> String) {
        flush()
        val task = preview.value ?: return
        val name = event.toolName ?: "web_search"
        val query = event.toolQuery?.takeIf { it.isNotBlank() }
        val starting = event.eventType == "tool-call"
        val status = event.toolStatus ?: if (starting) "searching" else "done"
        val sources = if (starting) emptyList() else event.toolSources
        val label = if (starting) toolLabel(name, query) else chatToolResultProgress(status, sources.size)
        val steps = task.partialToolSteps.toMutableList()
        val index = steps.indexOfFirst {
            if (!event.toolId.isNullOrBlank()) it.id == event.toolId
            else it.name == name && it.query == query && it.status == "searching"
        }
        if (index >= 0) {
            val current = steps[index]
            steps[index] = current.copy(
                status = status,
                query = query ?: current.query,
                sources = sources.ifEmpty { current.sources }
            )
        } else {
            steps.add(ChatToolStep(
                id = event.toolId?.takeIf { it.isNotBlank() } ?: "live_tool_${steps.size}_$name",
                name = name,
                query = query,
                status = status,
                sources = sources
            ))
        }
        preview.value = task.copy(progress = label, chatNotice = null, partialToolSteps = steps)
    }
}
