@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class, kotlinx.cinterop.BetaInteropApi::class)

package com.biliscript.reader

import kotlinx.cinterop.addressOf
import kotlinx.cinterop.usePinned
import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import platform.AVFAudio.*
import platform.Foundation.*
import platform.darwin.NSObject
import kotlin.uuid.Uuid

private val systemVoiceFields = listOf("voice", "rate", "volume")

internal class AppleSpeechHost(private val entry: VideoEntry, private val vault: SpeechVault) {
    val consent = SpeechConsent()
    private var owner: AppleSpeech? = null

    fun select(player: AppleSpeech) {
        owner?.stop()
        owner = player
    }

    fun release(player: AppleSpeech) {
        if (player != owner) return
        consent.cancel()
        owner = null
    }

    private fun read(raw: String?): JsonObject {
        if (raw == null) throw SpeechFailure("无法读取朗读平台，请解锁设备后重试。")
        val preferences = VoiceSettings.read()
        return buildJsonObject {
            raw.asObject().forEach { (field, value) -> if (field !in systemVoiceFields) put(field, value) }
            put("voice", preferences.voice)
            put("rate", preferences.rate)
            put("volume", preferences.volume)
        }
    }

    private fun snapshot(data: JsonObject) = SpeechSnapshot(
        data, entry.models(false).requestModels()?.items.orEmpty(), entry.models(true).requestModels()?.items.orEmpty()
    )

    suspend fun settings(edit: JsonObject, key: String): JsonObject {
        val original = read(vault.readSpeech())
        val service = SpeechService(snapshot(original), edit, key)
        val result = service.withWorker { settings(it) }
        val saved = result.saved ?: return result.view
        if (read(vault.requestSpeech()) != original) throw SpeechFailure("朗读平台已变更，请重新加载后再保存。")
        val accounts = JsonObject(saved - systemVoiceFields)
        if (accounts != JsonObject(original - systemVoiceFields - "revision")) {
            val updated = JsonObject(accounts + ("revision" to JsonPrimitive(Uuid.random().toString())))
            if (!vault.saveSpeech(updated.toString())) {
                throw SpeechFailure("朗读平台未能保存，请重新加载后再试。")
            }
        }
        VoiceSettings(
            saved.string("voice"), saved.getValue("rate").jsonPrimitive.double,
            saved.getValue("volume").jsonPrimitive.double
        ).save()
        return result.view
    }

    suspend fun voices(edit: JsonObject, key: String): JsonArray {
        val original = read(vault.readSpeech())
        return SpeechService(snapshot(original), edit, key).withWorker { voices(it) }
    }

    suspend fun start(
        text: String, edit: JsonObject, key: String,
        current: () -> Boolean, local: () -> Unit, audio: suspend (ByteArray) -> Unit
    ) {
        val data = read(vault.requestSpeech())
        if (edit.isEmpty() && data["activeId"]?.jsonPrimitive?.content.isNullOrEmpty()) {
            local()
            return
        }
        val selected = snapshot(data)
        SpeechService(selected, edit, key).withWorker { reader ->
            play(reader, text, { current() && consent.confirm(it) }, {
                current() && selected.matches(snapshot(read(vault.requestSpeech())))
            }, audio)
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
