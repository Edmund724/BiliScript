package com.biliscript.mobile.chat

import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.KeyboardActionHandler
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isAltPressed
import androidx.compose.ui.input.key.isCtrlPressed
import androidx.compose.ui.input.key.isMetaPressed
import androidx.compose.ui.input.key.isShiftPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.text.input.ImeAction

internal val LocalSendKeyModifier = staticCompositionLocalOf<(Boolean, () -> Unit) -> Modifier> {
    { sendOnEnter, send ->
        Modifier.onPreviewKeyEvent {
            if (!sendOnEnter || it.isShiftPressed || it.isAltPressed || it.isCtrlPressed || it.isMetaPressed ||
                (it.key != Key.Enter && it.key != Key.NumPadEnter)
            ) return@onPreviewKeyEvent false
            if (it.type == KeyEventType.KeyDown) send()
            true
        }
    }
}

@Composable
internal fun chatSendKeys(sendOnEnter: Boolean, onSend: () -> Unit) =
    ChatSendKeys(sendOnEnter, onSend, LocalSendKeyModifier.current(sendOnEnter, onSend))

internal class ChatSendKeys(sendOnEnter: Boolean, onSend: () -> Unit, val modifier: Modifier) {
    val options = KeyboardOptions(imeAction = if (sendOnEnter) ImeAction.Send else ImeAction.Default)
    val actions = KeyboardActions(onSend = { if (sendOnEnter) onSend() })
    val handler = if (sendOnEnter) KeyboardActionHandler { onSend() } else null
}

private data class PendingSend(val text: String, val steer: Boolean?)

@Composable
internal fun rememberChatSubmit(
    editor: TextFieldState, draftText: String, hasPayload: Boolean, enabled: Boolean,
    onSend: (steer: Boolean?) -> Unit
): (Boolean?) -> Unit {
    var pending by remember(editor) { mutableStateOf<PendingSend?>(null) }
    val send: (Boolean?) -> Unit = { steer ->
        if (enabled) {
            // 输入法可能在同一帧提交文字并发送，等宿主草稿接收最后一次编辑后再消费。
            if (!editor.text.contentEquals(draftText)) pending = PendingSend(editor.text.toString(), steer)
            else if (hasPayload) onSend(steer)
        }
    }
    pending?.let { request ->
        LaunchedEffect(request, editor.text, draftText) {
            if (!editor.text.contentEquals(request.text)) {
                pending = null
            } else if (draftText == request.text) {
                pending = null
                send(request.steer)
            }
        }
    }
    return send
}
