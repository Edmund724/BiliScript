package com.biliscript.mobile.chat

import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.KeyboardActionHandler
import androidx.compose.runtime.Composable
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
