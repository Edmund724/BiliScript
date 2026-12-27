package com.biliscript.reader

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.cinterop.ObjCSignatureOverride
import platform.AVFAudio.*
import platform.NaturalLanguage.NLLanguageRecognizer
import platform.darwin.NSObject

internal class AppleSpeech : ReaderSpeech {
    private val playback = Playback()
    private val engine by lazy {
        AVSpeechSynthesizer().apply {
            delegate = playback
            usesApplicationAudioSession = false
        }
    }
    override val active get() = playback.active

    override fun play(id: String, text: String) {
        stop()
        val utterance = AVSpeechUtterance.speechUtteranceWithString(text)
        val language = NLLanguageRecognizer.dominantLanguageForString(text)
        utterance.voice = AVSpeechSynthesisVoice.voiceWithLanguage(language)
        playback.current = utterance
        playback.active = id
        engine.speakUtterance(utterance)
    }

    override fun stop() {
        val current = playback.current ?: return
        playback.finish(current)
        engine.stopSpeakingAtBoundary(AVSpeechBoundary.AVSpeechBoundaryImmediate)
    }
}

private class Playback : NSObject(), AVSpeechSynthesizerDelegateProtocol {
    var current: AVSpeechUtterance? = null
    var active by mutableStateOf<String?>(null)

    // 切换朗读内容时，上一条的取消回调可能晚于新一条的开始。
    fun finish(utterance: AVSpeechUtterance) {
        if (current !== utterance) return
        current = null
        active = null
    }

    @ObjCSignatureOverride
    override fun speechSynthesizer(synthesizer: AVSpeechSynthesizer, didFinishSpeechUtterance: AVSpeechUtterance) =
        finish(didFinishSpeechUtterance)

    @ObjCSignatureOverride
    override fun speechSynthesizer(synthesizer: AVSpeechSynthesizer, didCancelSpeechUtterance: AVSpeechUtterance) =
        finish(didCancelSpeechUtterance)
}
