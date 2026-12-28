package com.biliscript.reader

import androidx.compose.runtime.*
import androidx.compose.ui.uikit.LocalUIViewController
import com.biliscript.mobile.settings.SPEECH_PREVIEW_TEXT
import com.biliscript.mobile.settings.SettingsOption
import com.biliscript.mobile.settings.SpeechPlaybackSettings
import com.biliscript.mobile.settings.SystemVoicePicker
import com.biliscript.mobile.settings.speechRates
import com.biliscript.mobile.settings.speechVolumes
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.cinterop.ObjCSignatureOverride
import platform.AVFAudio.*
import platform.Foundation.NSNotificationCenter
import platform.Foundation.NSOperationQueue
import platform.Foundation.NSUserDefaults
import platform.NaturalLanguage.NLLanguageRecognizer
import platform.UIKit.UIApplicationDidBecomeActiveNotification
import platform.UIKit.UIApplicationWillResignActiveNotification
import platform.UIKit.UISceneActivationStateForegroundActive
import platform.UIKit.UISceneDidActivateNotification
import platform.UIKit.UISceneWillDeactivateNotification
import platform.darwin.NSObject

private val autoReadEnabled = mutableStateOf(false)

@Composable
private fun rememberSpeechForeground(): State<Boolean> {
    val controller = LocalUIViewController.current
    val foreground = remember(controller) { mutableStateOf(false) }
    DisposableEffect(controller) {
        val center = NSNotificationCenter.defaultCenter
        fun refresh() {
            foreground.value = controller.view.window?.windowScene?.activationState ==
                UISceneActivationStateForegroundActive
        }
        val appActive = center.addObserverForName(
            UIApplicationDidBecomeActiveNotification, null, NSOperationQueue.mainQueue
        ) { refresh() }
        val appInactive = center.addObserverForName(
            UIApplicationWillResignActiveNotification, null, NSOperationQueue.mainQueue
        ) { foreground.value = false }
        val sceneActive = center.addObserverForName(
            UISceneDidActivateNotification, null, NSOperationQueue.mainQueue
        ) { refresh() }
        val sceneInactive = center.addObserverForName(
            UISceneWillDeactivateNotification, null, NSOperationQueue.mainQueue
        ) { if (it?.`object` == controller.view.window?.windowScene) foreground.value = false }
        refresh()
        onDispose {
            foreground.value = false
            center.removeObserver(appActive)
            center.removeObserver(appInactive)
            center.removeObserver(sceneActive)
            center.removeObserver(sceneInactive)
        }
    }
    return foreground
}

internal class AppleSpeech(allowAutoRead: Boolean = false) : ReaderSpeech {
    override val automatic = if (allowAutoRead) {
        AutomaticSpeech(this, autoReadEnabled) { rememberSpeechForeground() }
    } else null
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
        val settings = VoiceSettings.read()
        utterance.voice = settings.voice.takeIf { it.isNotBlank() }?.let { AVSpeechSynthesisVoice.voiceWithIdentifier(it) }
            ?: AVSpeechSynthesisVoice.voiceWithLanguage(NLLanguageRecognizer.dominantLanguageForString(text))
        utterance.rate = (AVSpeechUtteranceDefaultSpeechRate * settings.rate.toFloat())
            .coerceIn(AVSpeechUtteranceMinimumSpeechRate, AVSpeechUtteranceMaximumSpeechRate)
        utterance.volume = settings.volume.toFloat()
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

private data class VoiceSettings(val voice: String, val rate: Double, val volume: Double) {
    fun save() {
        val preferences = NSUserDefaults.standardUserDefaults
        preferences.setObject(voice, forKey = "readerVoice")
        preferences.setDouble(rate, forKey = "readerRate")
        preferences.setDouble(volume, forKey = "readerVolume")
    }

    companion object {
        fun read(): VoiceSettings {
            val preferences = NSUserDefaults.standardUserDefaults
            return VoiceSettings(
                preferences.stringForKey("readerVoice").orEmpty(),
                preferences.doubleForKey("readerRate").takeIf { it in speechRates } ?: 1.0,
                preferences.doubleForKey("readerVolume").takeIf { it in speechVolumes } ?: 1.0
            )
        }
    }
}

private fun availableVoices(): List<SettingsOption<String>> {
    val voices = AVSpeechSynthesisVoice.speechVoices().filterIsInstance<AVSpeechSynthesisVoice>()
    return listOf(SettingsOption("", "自动识别语言")) + voices.sortedWith(
        compareBy<AVSpeechSynthesisVoice>({ !it.language.startsWith("zh") }, { it.language }, { it.name })
    ).map { SettingsOption(it.identifier, it.name, it.language) }
}

@Composable
internal fun AppleSpeechSettings() {
    val preview = remember { AppleSpeech() }
    var preferences by remember { mutableStateOf(VoiceSettings.read()) }
    var revision by remember { mutableIntStateOf(0) }
    DisposableEffect(preview) {
        val center = NSNotificationCenter.defaultCenter
        val observer = center.addObserverForName(
            AVSpeechSynthesisAvailableVoicesDidChangeNotification, null, NSOperationQueue.mainQueue
        ) {
            preview.stop()
            revision++
        }
        onDispose {
            center.removeObserver(observer)
            preview.stop()
        }
    }
    val options by produceState<List<SettingsOption<String>>?>(null, revision) {
        value = withContext(Dispatchers.Default) { availableVoices() }
    }
    fun change(next: VoiceSettings) {
        preview.stop()
        preferences = next
        next.save()
    }
    SpeechPlaybackSettings(
        rate = preferences.rate, volume = preferences.volume, playing = preview.active != null,
        onRateChange = { change(preferences.copy(rate = it)) },
        onVolumeChange = { change(preferences.copy(volume = it)) },
        onTogglePreview = { preview.toggle("preview", SPEECH_PREVIEW_TEXT) }
    ) {
        SystemVoicePicker(
            selected = preferences.voice,
            options = options.orEmpty(),
            loading = options == null,
            notice = if (options?.none { it.value == preferences.voice } == true) {
                "当前音色已不可用，朗读时将自动识别语言。"
            } else null,
            onSelect = { change(preferences.copy(voice = it)) }
        )
    }
}
