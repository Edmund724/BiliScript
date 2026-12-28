package com.biliscript.reader

import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import com.biliscript.mobile.theme.BiliConfirmDialog
import kotlinx.coroutines.CompletableDeferred

private class SpeechPrompt(
    val title: String, val message: String, val confirm: String, val tag: String
) {
    val decision = CompletableDeferred<Boolean>()
}

internal class SpeechConsent {
    private var prompt by mutableStateOf<SpeechPrompt?>(null)

    fun cancel() {
        prompt?.decision?.complete(false)
        prompt = null
    }

    private suspend fun ask(question: SpeechPrompt): Boolean {
        prompt = question
        return try {
            question.decision.await()
        } finally {
            if (prompt == question) prompt = null
        }
    }

    @Composable
    fun Dialogs() {
        prompt?.let { question ->
            BiliConfirmDialog(
                title = question.title, message = question.message, confirmLabel = question.confirm,
                modifier = Modifier.testTag("tts_decision"),
                confirmModifier = Modifier.testTag(question.tag),
                onConfirm = { question.decision.complete(true) },
                onDismiss = { question.decision.complete(false) }
            )
        }
    }

    suspend fun systemFallback(notice: String) = ask(SpeechPrompt(
        "朗读失败", "$notice\n是否从头使用系统语音朗读？", "系统朗读", "tts_use_system"
    ))

    suspend fun confirm(upload: SpeechConfirmation): Boolean {
        val message = "将分 ${upload.count} 段把本次朗读文字发送给${upload.name}，可能产生费用。\n" +
            "${upload.endpoint}\n${upload.quota}"
        return ask(SpeechPrompt("确认发送朗读文字", message, "发送并朗读", "tts_upload_confirm"))
    }
}
