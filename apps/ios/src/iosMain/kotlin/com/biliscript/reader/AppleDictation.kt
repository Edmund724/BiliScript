package com.biliscript.reader

import androidx.compose.runtime.*
import com.biliscript.mobile.chat.ChatDictation
import com.biliscript.mobile.chat.DictationNotice
import com.biliscript.mobile.chat.DictationPlatform
import kotlinx.coroutines.*
import platform.Foundation.NSUserDefaults

private const val CONSENT = "dictationConsent"

private class AppleDictation(private val entry: VideoEntry) {
    private val preferences = NSUserDefaults.standardUserDefaults
    private val consent get() = preferences.stringForKey(CONSENT)
    private var target: RecognitionSnapshot? = null

    suspend fun prepare(): DictationPlatform {
        target = null
        val snapshot = entry.recognitionSnapshot()
        val platform = command(snapshot) { prepare(consent) }
        currentCoroutineContext().ensureActive()
        target = snapshot
        return platform
    }

    private fun current(): RecognitionSnapshot {
        val snapshot = checkNotNull(target)
        if (!snapshot.matches(entry.recognitionSnapshot())) {
            throw DictationNotice("语音识别服务已变更，请重新确认后录音。")
        }
        return snapshot
    }

    suspend fun confirm(key: String) {
        command(current()) { confirm(key) }
        currentCoroutineContext().ensureActive()
        current()
        preferences.setObject(key, forKey = CONSENT)
    }

    suspend fun transcribe(key: String, pcm: ByteArray): String {
        val snapshot = current()
        val text = command(snapshot, key) { transcribe(key, consent, pcm) }
        current()
        return text
    }

    // 录音及其凭据不进入当前视频或对话的引擎。只有上传命令拥有网络授权。
    @OptIn(DelicateCoroutinesApi::class, ExperimentalCoroutinesApi::class)
    private suspend fun <T> command(
        snapshot: RecognitionSnapshot, upload: String? = null,
        action: suspend DictationCommands.() -> T
    ): T {
        val source = PublicVideo(entry = entry)
        val thread = newSingleThreadContext("BiliScript-Dictation")
        val reader = CoreReader(thread, source, ::installAppleBindings)
        try {
            val commands = DictationCommands(reader, snapshot)
            return if (upload == null) commands.action() else {
                source.withRecognition(snapshot, upload) { commands.action() }
            }
        } finally {
            source.close()
            try {
                withContext(NonCancellable) { reader.close() }
            } finally {
                thread.close()
            }
        }
    }
}

@Composable
internal fun VideoEntry.rememberDictation(chat: ConversationState, speech: ReaderSpeech?): ChatDictation {
    val scope = rememberCoroutineScope()
    val voice = remember(this, chat, speech) {
        val service = AppleDictation(this)
        val host = AppleDictationHost(
            stopSpeech = { speech?.stop() }, prepareService = service::prepare,
            confirmService = service::confirm, transcribePcm = service::transcribe
        )
        ChatDictation(
            scope, host, currentText = { chat.draft.takeUnless { chat.generating || chat.selectingAttachments } },
            insert = { chat.draft = it }
        )
    }
    AppleDictationLifecycle(voice)
    return voice
}
