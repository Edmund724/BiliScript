package com.biliscript.reader

import androidx.compose.runtime.*
import com.biliscript.mobile.reader.SpeechButton

internal interface ReaderSpeech {
    val active: String?
    fun play(id: String, text: String)
    fun stop()
}

internal val LocalSpeech = staticCompositionLocalOf<ReaderSpeech?> { null }

internal fun ReaderSpeech.toggle(id: String, text: String) {
    if (active == id) stop() else play(id, text)
}

@Composable
internal fun ReadSelection(text: String) {
    val speech = LocalSpeech.current ?: return
    if (text.isBlank()) return
    DisposableEffect(speech, text) {
        onDispose { if (speech.active == "quote") speech.stop() }
    }
    SpeechButton(speech.active, "quote", "朗读", speech::toggle) { text }
}
