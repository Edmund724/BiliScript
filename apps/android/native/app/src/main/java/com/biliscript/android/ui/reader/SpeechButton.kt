package com.biliscript.android.ui.reader

import androidx.compose.runtime.Composable
import com.biliscript.android.ui.chat.ChatSpeech
import com.biliscript.mobile.reader.SpeechButton as SharedSpeechButton

@Composable
internal fun SpeechButton(speech: ChatSpeech, id: String, label: String, text: () -> String) {
    SharedSpeechButton(speech.activeMessageId, id, label, speech::toggle, text)
}
