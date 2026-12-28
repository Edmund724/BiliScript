@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class, kotlinx.cinterop.BetaInteropApi::class)

package com.biliscript.reader

import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import com.biliscript.mobile.theme.BiliConfirmDialog
import kotlinx.cinterop.addressOf
import kotlinx.cinterop.usePinned
import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import platform.AVFAudio.*
import platform.Foundation.*
import platform.darwin.NSObject

private val systemVoiceFields = listOf("voice", "rate", "volume")

private class SpeechPrompt(
    val title: String, val message: String, val confirm: String, val tag: String
) {
    val decision = CompletableDeferred<Boolean>()
}

internal class AppleSpeechHost(private val entry: VideoEntry, private val vault: SpeechVault) {
    private var prompt by mutableStateOf<SpeechPrompt?>(null)
    private var owner: AppleSpeech? = null

    fun select(player: AppleSpeech) {
        owner?.stop()
        owner = player
    }

    fun release(player: AppleSpeech) {
        if (player != owner) return
        prompt?.decision?.complete(false)
        prompt = null
        owner = null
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
                confirmModifier = Modifier.testTag(question.tag),
                onConfirm = { question.decision.complete(true) },
                onDismiss = { question.decision.complete(false) }
            )
        }
    }

    suspend fun systemFallback(notice: String) = ask(SpeechPrompt(
        "朗读失败", "$notice\n是否从头使用系统语音朗读？", "系统朗读", "tts_use_system"
    ))

    private suspend fun confirm(upload: SpeechConfirmation): Boolean {
        val message = "将分 ${upload.count} 段把本次朗读文字发送给${upload.name}，可能产生费用。\n" +
            "${upload.endpoint}\n${upload.quota}"
        return ask(SpeechPrompt("确认发送朗读文字", message, "发送并朗读", "tts_upload_confirm"))
    }

    private fun read(): JsonObject {
        val raw = vault.readSpeech() ?: throw SpeechFailure("无法读取朗读平台，请解锁设备后重试。")
        val preferences = VoiceSettings.read()
        return buildJsonObject {
            raw.asObject().forEach { (field, value) -> if (field !in systemVoiceFields) put(field, value) }
            put("voice", preferences.voice)
            put("rate", preferences.rate)
            put("volume", preferences.volume)
        }
    }

    private fun snapshot(data: JsonObject) = SpeechSnapshot(
        data, entry.models(false).readModels()?.items.orEmpty(), entry.models(true).readModels()?.items.orEmpty()
    )

    suspend fun settings(edit: JsonObject, key: String): JsonObject {
        val original = read()
        val service = SpeechService(snapshot(original), edit, key)
        val result = service.withWorker { settings(it) }
        val saved = result.saved ?: return result.view
        if (read() != original) throw SpeechFailure("朗读平台已变更，请重新加载后再保存。")
        val accounts = JsonObject(saved - systemVoiceFields)
        if (accounts != JsonObject(original - systemVoiceFields) && !vault.saveSpeech(accounts.toString())) {
            throw SpeechFailure("朗读平台未能保存，请重新加载后再试。")
        }
        VoiceSettings(
            saved.string("voice"), saved.getValue("rate").jsonPrimitive.double,
            saved.getValue("volume").jsonPrimitive.double
        ).save()
        return result.view
    }

    suspend fun start(
        text: String, edit: JsonObject, key: String,
        current: () -> Boolean, local: () -> Unit, audio: suspend (ByteArray) -> Unit
    ) {
        val data = read()
        if (edit.isEmpty() && data["activeId"]?.jsonPrimitive?.content.isNullOrEmpty()) {
            local()
            return
        }
        val selected = snapshot(data)
        SpeechService(selected, edit, key).withWorker { reader ->
            play(reader, text, { current() && confirm(it) }, { current() && selected.matches(snapshot(read())) }, audio)
        }
    }
}

@OptIn(DelicateCoroutinesApi::class, ExperimentalCoroutinesApi::class)
private suspend fun <T> SpeechService.withWorker(action: suspend SpeechService.(CoreReader) -> T): T {
    val source = PublicVideo()
    val thread = newSingleThreadContext("BiliScript-Speech")
    val reader = CoreReader(thread, source, { js ->
        installAppleBindings(js)
        bind(js, ::synthesizeSambert)
    })
    try {
        return source.withSpeech(::request) { action(reader) }
    } finally {
        source.close()
        try {
            withContext(NonCancellable) { reader.close() }
        } finally {
            thread.close()
        }
    }
}

internal class AppleSpeechClip(bytes: ByteArray, settings: VoiceSettings) : NSObject(), AVAudioPlayerDelegateProtocol {
    private val completed = CompletableDeferred<Boolean>()
    private val player = AVAudioPlayer(
        data = bytes.usePinned { NSData.create(bytes = it.addressOf(0), length = bytes.size.toULong()) },
        error = null
    ).apply {
        enableRate = true
        rate = settings.rate.toFloat()
        volume = settings.volume.toFloat()
    }

    override fun audioPlayerDidFinishPlaying(player: AVAudioPlayer, successfully: Boolean) {
        completed.complete(successfully)
    }

    override fun audioPlayerDecodeErrorDidOccur(player: AVAudioPlayer, error: NSError?) {
        completed.complete(false)
    }

    suspend fun play() {
        player.delegate = this
        try {
            if (!player.prepareToPlay() || !player.play() || !completed.await()) {
                throw SpeechFailure("无法播放语音，请检查音频格式。")
            }
        } finally {
            stop()
        }
    }

    fun stop() {
        player.delegate = null
        player.stop()
    }
}
