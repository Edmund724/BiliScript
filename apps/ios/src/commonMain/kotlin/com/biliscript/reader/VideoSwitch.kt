package com.biliscript.reader

import androidx.compose.runtime.Composable
import androidx.compose.runtime.mutableStateOf
import com.biliscript.mobile.reader.ActiveSessionTask
import com.biliscript.mobile.reader.SessionSwitchCoordinator
import com.biliscript.mobile.reader.SwitchConfirmationPrompt
import com.biliscript.mobile.settings.VideoOpenMode
import com.biliscript.mobile.theme.BiliConfirmDialog
import kotlinx.coroutines.Job

private val ChatState.operation: Job? get() = when {
    summarizing -> summaryJob
    translation.running -> translation.job
    busy || compacting -> reply
    else -> null
}

internal fun ReaderSessionState.activeSessionTask(): ActiveSessionTask? {
    val chat = chats.values.firstOrNull { it.generating } ?: return null
    val task = chat.operation
    return object : ActiveSessionTask {
        override val identity: Any = task ?: Any()
        override fun stop() {
            if (task == null) return
            if (chat.translation.running) chat.translation.stop() else chat.stop()
        }
        override suspend fun join() {
            task?.join()
        }
    }
}

internal class VideoSwitch private constructor(
    private val coordinator: SessionSwitchCoordinator,
    private val currentPrompt: () -> SwitchConfirmationPrompt?
) {
    val confirming: Boolean get() = currentPrompt() != null

    @Composable
    fun Dialog() {
        val prompt = currentPrompt() ?: return
        BiliConfirmDialog(
            title = "切换视频？",
            message = prompt.message,
            confirmLabel = "停止并切换",
            onConfirm = prompt::confirm,
            onDismiss = prompt::dismiss,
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
        coordinator.open(
            destination = destination,
            current = current,
            activeTask = page::activeSessionTask,
            prepare = prepare,
            activate = activate
        )
    }

    companion object {
        operator fun invoke(): VideoSwitch {
            val prompt = mutableStateOf<SwitchConfirmationPrompt?>(null)
            val coordinator = SessionSwitchCoordinator { prompt.value = it }
            return VideoSwitch(coordinator) { prompt.value }
        }

        fun attached(
            coordinator: SessionSwitchCoordinator,
            prompt: () -> SwitchConfirmationPrompt?
        ): VideoSwitch = VideoSwitch(coordinator, prompt)
    }
}
