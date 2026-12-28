package com.biliscript.reader

import androidx.compose.runtime.*
import com.biliscript.mobile.settings.VideoOpenMode
import com.biliscript.mobile.theme.BiliConfirmDialog
import kotlinx.coroutines.*

private val ChatState.operation: Job? get() = when {
    summarizing -> summaryJob
    translation.running -> translation.job
    busy || compacting -> reply
    else -> null
}

internal class VideoSwitch {
    private class Confirmation(val message: String, val answer: CompletableDeferred<Boolean> = CompletableDeferred())
    private var confirmation by mutableStateOf<Confirmation?>(null)
    val confirming get() = confirmation != null

    @Composable
    fun Dialog() {
        val prompt = confirmation ?: return
        BiliConfirmDialog(
            title = "切换视频？",
            message = prompt.message,
            confirmLabel = "停止并切换",
            onConfirm = { prompt.answer.complete(true) },
            onDismiss = { prompt.answer.complete(false) },
            destructive = true
        )
    }

    suspend fun open(
        page: ReaderSessionState,
        destination: VideoOpenMode,
        current: () -> Boolean,
        prepare: suspend () -> Video?,
        activate: (Video?) -> Unit
    ) {
        val target = prepare()
        currentCoroutineContext().ensureActive()
        if (!current()) return
        if (target == null || destination == VideoOpenMode.READER) {
            val active = page.chats.values.firstOrNull { it.generating }
            if (active != null && !stopAfterConfirmation(active, current, target == null)) return
            currentCoroutineContext().ensureActive()
            if (!current() || page.chats.values.any { it.generating }) return
        }
        activate(target)
    }

    private suspend fun stopAfterConfirmation(chat: ChatState, current: () -> Boolean, unavailable: Boolean): Boolean {
        val task = chat.operation ?: return false
        val message = if (unavailable) "目标视频暂无可用字幕。切换会停止当前视频的任务。"
            else "当前视频的任务还在进行。切换会停止此任务。"
        val prompt = Confirmation(message)
        if (confirmation != null) return false
        confirmation = prompt
        try {
            if (!prompt.answer.await() || !current()) return false
            // 上一条回答结束时，队列可能已在同一条字幕轨启动下一次请求。
            if (chat.operation !== task) return !chat.generating
            if (chat.translation.running) chat.translation.stop() else chat.stop()
            task.join()
            return true
        } finally {
            if (confirmation === prompt) confirmation = null
        }
    }
}
