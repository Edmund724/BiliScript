package com.biliscript.reader

import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag

internal interface ReaderSpeech {
    val active: String?
    fun play(id: String, text: String)
    fun stop()
}

internal val LocalSpeech = staticCompositionLocalOf<ReaderSpeech?> { null }

@Composable
internal fun SpeechButton(id: String, text: String) {
    val speech = LocalSpeech.current ?: return
    if (text.isBlank()) return
    val playing = speech.active == id
    DisposableEffect(speech, id, text) {
        onDispose { if (speech.active == id) speech.stop() }
    }
    TextButton(onClick = {
        if (speech.active == id) speech.stop() else speech.play(id, text)
    }, modifier = Modifier.testTag("speak-" + id)) {
        Text(if (playing) "停止朗读" else "朗读")
    }
}
