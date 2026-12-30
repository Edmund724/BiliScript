package com.biliscript.harmony

import com.biliscript.mobile.core.*
import com.biliscript.mobile.settings.SpeechForm
import kotlin.uuid.Uuid
import kotlinx.coroutines.*
import kotlinx.serialization.json.*

private suspend fun checkPlayback(segment: SpeechSegment, expected: Double) = coroutineScope {
    val id = Uuid.random().toString()
    val playing = async { segment.play(id) }
    suspend fun control(operation: String): JsonObject {
        val result = speechHost(operation, id)
        check(result.ok)
        return Json.parseToJsonElement(checkNotNull(result.content)).jsonObject
    }
    withTimeout(15000) {
        do {
            val state = control("status")
            check(!playing.isCompleted)
            val ready = state.optRawString("state") == "playing" &&
                state.optFiniteDouble("speed") == expected &&
                state.optFiniteDouble("volume")?.let { kotlin.math.abs(it - segment.volume) < 0.01 } == true
            yield()
        } while (!ready)
        check(control("pause").optRawString("state") == "paused")
        check(control("resume").optRawString("state") == "playing")
        control("stop")
        check(playing.await().cancelled)
    }
}

private suspend fun seedSpeech(service: HarmonySpeechService) {
    service.configure().providers.forEach { row ->
        service.configure(buildJsonObject { put("remove", row.id) })
    }
    val form = SpeechForm(
        name = "语音样本", baseUrl = "https://speech.example.com/v1/audio/speech",
        model = "speech-test", voice = "fixture", instructions = "轻声", normalizeNumbers = true
    )
    val settings = service.configure(encodeSpeechProviderDraftEdit("", "openai", form), Uuid.random().toString())
    val row = settings.providers.single()
    check(row.hasKey)
    service.configure(buildJsonObject {
        put("activeId", row.id)
        put("rate", 1.5)
        put("volume", 0.4)
    })
}

private suspend fun verifySpeech(service: HarmonySpeechService): String {
    val settings = service.configure()
    val row = settings.providers.single()
    check(row.id == settings.activeId && row.hasKey && row.normalizeNumbers)
    check(row.voice == "fixture" && row.instructions == "轻声")
    check(settings.rate == 1.5 && settings.volume == 0.4)
    service.speak("拒绝发送", null, "", { false }) { error("未授权播放") }
    var completed = false
    service.speak("读到50%。", null, "", { it.contains("https://speech.example.com/v1/audio/speech") }) {
        check(it.speedApplied && it.rate == 1.5 && it.volume == 0.4)
        checkPlayback(it, 1.0)
        checkPlayback(it.copy(speedApplied = false), 1.5)
        completed = true
    }
    check(completed)
    val cleared = service.configure(buildJsonObject { put("remove", row.id) })
    check(cleared.activeId.isBlank() && cleared.providers.isEmpty())
    val response = speechHost("voices", "")
    check(response.ok)
    val voices = Json.parseToJsonElement(checkNotNull(response.content)).jsonArray
    var played = false
    service.speak("系统语音", null, "", { error("系统朗读不应访问云端平台") }) {
        check(it.text == "系统语音" && it.audio == null)
        played = withTimeoutOrNull(15000) { it.play(Uuid.random().toString()).ok } == true
    }
    check(voices.isEmpty() || played)
    return "voices=${voices.size} system=$played"
}

internal suspend fun replayHarmonySpeech(worker: String, directory: String, bundle: String, phase: String): String =
    ArkDatabase(directory, bundle, "speech-replay.db").use { db ->
        val service = HarmonySpeechService(
            HarmonyModelStore(db, assetPrefix = "replay.tts"), worker,
            replayUrl = "http://127.0.0.1:19285/v1/audio/speech"
        )
        when (phase) {
            "seed" -> {
                seedSpeech(service)
                "ok seed rate=1.5 volume=0.4"
            }
            "verify" -> {
                val system = verifySpeech(service)
                "ok verify restored=1 declined=1 backend=1 playback=1.5 pause=1 resume=1 stop=1 $system"
            }
            else -> error("speech phase")
        }
    }
