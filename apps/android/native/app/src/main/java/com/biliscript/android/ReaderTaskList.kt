package com.biliscript.android

import com.biliscript.android.model.GENERAL_CHAT_CONTEXT_KEY
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

internal data class ReaderTaskEntry(
    val clipKey: String,
    val requestId: String,
    val kind: String,
    val title: String,
    val input: String,
    val conversationId: String? = null,
    val progress: String = "处理中",
    val finished: Boolean = false,
    val segmentId: String? = null
) {
    val label get() = when (kind) {
        "asr" -> "语音转写"
        "translation" -> "字幕翻译"
        "overview" -> "章节概览"
        "chat" -> if (clipKey == GENERAL_CHAT_CONTEXT_KEY) "通用对话" else "视频对话"
        else -> kind
    }
}

internal class ReaderTaskList {
    private val state = MutableStateFlow<List<ReaderTaskEntry>>(emptyList())
    val entries = state.asStateFlow()

    fun start(task: ReaderTaskEntry) {
        state.update { rows ->
            listOf(task) + rows.filterNot { it.clipKey == task.clipKey && it.requestId == task.requestId }
        }
    }

    fun progress(clipKey: String, requestId: String, text: String) {
        if (text.isBlank()) return
        state.update { rows ->
            rows.map { row ->
                if (row.finished || row.clipKey != clipKey || row.requestId != requestId) row
                else row.copy(progress = text.lineSequence().first().take(160))
            }
        }
    }

    fun finish(event: ReaderEvent) {
        val outcome = when (event.type) {
            "failed" -> event.payload.optString("error").ifBlank { "处理失败，请打开原内容检查。" }
            "cancelled" -> "已取消"
            else -> "已完成"
        }
        state.update { rows ->
            val task = rows.find { !it.finished && it.clipKey == event.clipKey && it.requestId == event.requestId }
                ?: return@update rows
            val running = rows.filter { !it.finished && it !== task }
            running + task.copy(progress = outcome, finished = true) + rows.filter { it.finished }.take(19)
        }
    }
}
