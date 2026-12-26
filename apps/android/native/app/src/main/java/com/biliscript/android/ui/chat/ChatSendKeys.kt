package com.biliscript.android.ui.chat

import android.view.KeyEvent
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.KeyboardActionHandler
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.text.input.ImeAction

internal class ChatSendKeys(sendOnEnter: Boolean, onSend: () -> Unit) {
    val options = KeyboardOptions(imeAction = if (sendOnEnter) ImeAction.Send else ImeAction.Default)
    val actions = KeyboardActions(onSend = { if (sendOnEnter) onSend() })
    val handler = if (sendOnEnter) KeyboardActionHandler { onSend() } else null

    // 多行输入框的实体回车键不会触发 IME 的 Send 动作。
    val modifier = Modifier.onPreviewKeyEvent {
        val event = it.nativeKeyEvent
        if (!sendOnEnter || !event.hasNoModifiers() ||
            (event.keyCode != KeyEvent.KEYCODE_ENTER && event.keyCode != KeyEvent.KEYCODE_NUMPAD_ENTER)
        ) return@onPreviewKeyEvent false
        if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) onSend()
        true
    }
}
