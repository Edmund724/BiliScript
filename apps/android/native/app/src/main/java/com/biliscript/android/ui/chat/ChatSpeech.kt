package com.biliscript.android.ui.chat

import android.content.Context
import android.os.Bundle
import android.widget.Toast
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.rememberCoroutineScope
import com.biliscript.android.ReaderHost
import com.biliscript.mobile.theme.BiliConfirmDialog
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.biliscript.android.model.ChatMessageRecord
import com.biliscript.mobile.chat.ChatDictation
import com.biliscript.mobile.chat.speechTextFromMarkdown
import kotlinx.coroutines.flow.Flow

internal interface ChatSpeechEngine {
    fun speak(chunks: List<String>, onDone: () -> Unit, onError: () -> Unit)
    fun stop()
    fun release()
}

internal class AndroidChatSpeechEngine(
    context: Context,
    private val rate: Float = 1f,
    private val volume: Float = 1f,
    private val voiceName: String = ""
) : ChatSpeechEngine {
    private val mainHandler = Handler(Looper.getMainLooper())
    private var tts: TextToSpeech? = null
    private var ready = false
    private var failed = false
    private var released = false
    private var pending: PendingSpeech? = null
    private var currentDone: (() -> Unit)? = null
    private var currentError: (() -> Unit)? = null
    private var lastUtteranceId: String? = null
    private var utteranceSeq = 0L

    private data class PendingSpeech(
        val chunks: List<String>,
        val onDone: () -> Unit,
        val onError: () -> Unit
    )

    private val progressListener = object : UtteranceProgressListener() {
        override fun onStart(utteranceId: String?) = Unit

        override fun onDone(utteranceId: String?) {
            mainHandler.post {
                if (utteranceId != null && utteranceId == lastUtteranceId) {
                    lastUtteranceId = null
                    val done = currentDone
                    currentDone = null
                    currentError = null
                    done?.invoke()
                }
            }
        }

        @Deprecated("Deprecated in Java")
        override fun onError(utteranceId: String?) {
            failIfCurrent(utteranceId)
        }

        override fun onError(utteranceId: String?, errorCode: Int) {
            failIfCurrent(utteranceId)
        }

        override fun onStop(utteranceId: String?, interrupted: Boolean) = Unit
    }

    init {
        val created = runCatching {
            TextToSpeech(context.applicationContext) { status ->
                mainHandler.post { onInit(status) }
            }
        }.getOrNull()
        if (created == null) {
            failed = true
        } else {
            tts = created
        }
    }

    private fun onInit(status: Int) {
        if (released) return
        val engine = tts
        if (status == TextToSpeech.SUCCESS && engine != null) {
            ready = true
            engine.setOnUtteranceProgressListener(progressListener)
            val request = pending
            pending = null
            if (request != null) start(request)
        } else {
            failed = true
            val request = pending
            pending = null
            request?.onError?.invoke()
        }
    }

    override fun speak(chunks: List<String>, onDone: () -> Unit, onError: () -> Unit) {
        if (released) return
        if (failed) {
            onError()
            return
        }
        val request = PendingSpeech(chunks, onDone, onError)
        if (!ready) {
            pending = request
            return
        }
        start(request)
    }

    private fun start(request: PendingSpeech) {
        val engine = tts
        if (engine == null || request.chunks.isEmpty()) {
            request.onError()
            return
        }
        engine.setSpeechRate(rate)
        if (voiceName.isNotBlank()) engine.voices?.firstOrNull { it.name == voiceName }?.let { engine.voice = it }
        val options = Bundle().apply { putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, volume) }
        currentDone = request.onDone
        currentError = request.onError
        lastUtteranceId = null
        val seq = ++utteranceSeq
        var finalId = ""
        request.chunks.forEachIndexed { index, chunk ->
            val id = "chat-$seq-$index"
            if (index == request.chunks.lastIndex) finalId = id
            val queueMode = if (index == 0) TextToSpeech.QUEUE_FLUSH else TextToSpeech.QUEUE_ADD
            val result = engine.speak(chunk, queueMode, options, id)
            if (result == TextToSpeech.ERROR) {
                lastUtteranceId = null
                val error = currentError
                currentDone = null
                currentError = null
                error?.invoke()
                return
            }
        }
        lastUtteranceId = finalId
    }

    private fun failIfCurrent(utteranceId: String?) {
        mainHandler.post {
            if (utteranceId != null && utteranceId == lastUtteranceId) {
                lastUtteranceId = null
                val error = currentError
                currentDone = null
                currentError = null
                error?.invoke()
            }
        }
    }

    override fun stop() {
        pending = null
        lastUtteranceId = null
        currentDone = null
        currentError = null
        val _ = runCatching { tts?.stop() }
    }

    override fun release() {
        if (released) return
        released = true
        stop()
        val _ = runCatching { tts?.shutdown() }
        tts = null
    }
}

internal class ChatSpeech(private val engine: ChatSpeechEngine) {
    var activeMessageId by mutableStateOf<String?>(null)
        private set
    var errorMessage by mutableStateOf<String?>(null)
        private set

    private var generation = 0
    private var released = false
    private var automatic = false

    companion object {
        private var active: ChatSpeech? = null
        fun stopActive() = active?.stop()

        var autoReadEnabled by mutableStateOf(false)
            private set

        fun toggleAutoRead() {
            autoReadEnabled = !autoReadEnabled
            if (!autoReadEnabled) active?.stopAutomatic()
        }
    }

    fun stopAutomatic() {
        if (active === this && automatic) stop()
    }

    fun readReply(reply: ChatMessageRecord) {
        if (!autoReadEnabled || active?.automatic == false) return
        val text = speechTextFromMarkdown(reply.content)
        if (text.isNotBlank()) speak(reply.id, text, automatic = true)
    }

    fun toggle(messageId: String, text: String) {
        if (activeMessageId == messageId) stop() else speak(messageId, text)
    }

    fun speak(messageId: String, text: String, automatic: Boolean = false) {
        if (released) return
        val clean = text.trim()
        if (clean.isEmpty()) {
            stop()
            errorMessage = "当前设备无法朗读"
            return
        }
        if (active !== this) stopActive()
        active = this
        this.automatic = automatic
        generation += 1
        val token = generation
        engine.stop()
        activeMessageId = messageId
        errorMessage = null
        engine.speak(
            chunks = splitSpeechText(clean),
            onDone = {
                if (token == generation && !released) {
                    if (active === this) active = null
                    activeMessageId = null
                }
            },
            onError = {
                if (token == generation && !released) {
                    if (active === this) active = null
                    activeMessageId = null
                    errorMessage = "当前设备无法朗读"
                }
            }
        )
    }

    fun stop() {
        if (active === this) active = null
        generation += 1
        activeMessageId = null
        if (!released) engine.stop()
    }

    fun clearError() {
        errorMessage = null
    }

    fun release() {
        if (released) return
        if (active === this) active = null
        released = true
        generation += 1
        activeMessageId = null
        engine.stop()
        engine.release()
    }
}

@Composable
internal fun ChatSpeech.AutoReadReplies(replies: Flow<ChatMessageRecord>, voice: ChatDictation?) {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(this, replies, voice, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            try {
                replies.collect { reply ->
                    if (voice?.active != true) readReply(reply)
                }
            } finally {
                stopAutomatic()
            }
        }
    }
}

@Composable
internal fun rememberChatSpeech(
    conversationKey: Any?,
    engineFactory: ((Context) -> ChatSpeechEngine)? = null,
    host: ReaderHost? = null
): ChatSpeech {
    val context = LocalContext.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val factory by rememberUpdatedState(engineFactory)
    val scope = rememberCoroutineScope()
    val engine = remember(conversationKey, host) {
        factory?.invoke(context) ?: host?.let { ProviderSpeechEngine(context.applicationContext, it, scope) }
            ?: AndroidChatSpeechEngine(context)
    }
    val speech = remember(engine) { ChatSpeech(engine) }
    val speechError = speech.errorMessage
    LaunchedEffect(speechError) {
        if (!speechError.isNullOrBlank()) {
            Toast.makeText(context, speechError, Toast.LENGTH_SHORT).show()
            speech.clearError()
        }
    }
    (engine as? ProviderSpeechEngine)?.fallback?.let { retry ->
        BiliConfirmDialog(
            title = "朗读中断",
            message = retry.message + " 要改用系统语音从头朗读吗？",
            confirmLabel = "系统朗读",
            onConfirm = retry.useSystem,
            onDismiss = speech::stop
        )
    }
    DisposableEffect(speech, lifecycle) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_STOP) speech.stop()
        }
        lifecycle.addObserver(observer)
        onDispose {
            lifecycle.removeObserver(observer)
            speech.release()
        }
    }
    return speech
}
internal fun splitSpeechText(text: String, maxChunkChars: Int = 3500): List<String> {
    val limit = maxOf(1, maxChunkChars)
    var remaining = text.trim()
    val chunks = mutableListOf<String>()
    while (remaining.length > limit) {
        var cut = -1
        for (separator in listOf("\n\n", "\n", "。", "！", "？", "! ", "? ", "；", "; ", ". ")) {
            val index = remaining.lastIndexOf(separator, limit - 1)
            if (index >= 0) cut = maxOf(cut, index + separator.length)
        }
        if (cut < limit / 2) cut = limit
        val chunk = remaining.substring(0, cut).trim()
        if (chunk.isNotEmpty()) chunks.add(chunk)
        remaining = remaining.substring(cut).trim()
    }
    if (remaining.isNotEmpty()) chunks.add(remaining)
    return chunks
}
