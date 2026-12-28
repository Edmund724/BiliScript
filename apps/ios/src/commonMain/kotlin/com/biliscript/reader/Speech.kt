package com.biliscript.reader

import androidx.compose.runtime.*
import com.biliscript.mobile.chat.AutoReadMenuItem
import com.biliscript.mobile.chat.ChatDictation
import com.biliscript.mobile.chat.speechTextFromMarkdown
import com.biliscript.mobile.reader.SpeechButton
import kotlinx.coroutines.flow.Flow

internal interface ReaderSpeech {
    val active: String?
    val automatic: AutomaticSpeech? get() = null
    fun play(id: String, text: String)
    fun stop()
}

internal val LocalSpeech = staticCompositionLocalOf<ReaderSpeech?> { null }

internal fun ReaderSpeech.toggle(id: String, text: String) {
    automatic?.manual()
    if (active == id) stop() else play(id, text)
}

internal class AutomaticSpeech(
    private val speech: ReaderSpeech,
    preference: MutableState<Boolean>,
    val foreground: @Composable () -> State<Boolean>
) {
    var enabled by preference
        private set
    private var current: String? = null

    fun toggle() {
        enabled = !enabled
        if (!enabled) stop()
    }

    fun manual() {
        current = null
    }

    fun read(index: Int, turn: Turn) {
        if (!enabled || turn.stopped || speech.active != null && speech.active != current) return
        val text = speechTextFromMarkdown(turn.answer)
        if (text.isBlank()) return
        val id = "answer-$index"
        speech.play(id, text)
        current = id
    }

    fun stop() {
        val id = current ?: return
        current = null
        if (speech.active == id) speech.stop()
    }
}

internal fun ReaderSpeech.autoReadMenu(): (@Composable () -> Unit)? = automatic?.let { control ->
    { AutoReadMenuItem(control.enabled, control::toggle) }
}

@Composable
internal fun AutoReadReplies(
    speech: ReaderSpeech?, completedReplies: Flow<Pair<Int, Turn>>, voice: ChatDictation?
) {
    val control = speech?.automatic ?: return
    val foreground = control.foreground()
    if (!foreground.value || !control.enabled) return
    LaunchedEffect(control, completedReplies, voice) {
        try {
            completedReplies.collect { (index, turn) ->
                if (foreground.value && voice?.active != true) control.read(index, turn)
            }
        } finally {
            control.stop()
        }
    }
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
