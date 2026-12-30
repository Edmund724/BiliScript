package com.biliscript.reader

import androidx.compose.runtime.*
import androidx.compose.ui.uikit.LocalUIViewController
import com.biliscript.mobile.settings.SPEECH_PREVIEW_TEXT
import com.biliscript.mobile.settings.SettingsOption
import com.biliscript.mobile.settings.SpeechPlaybackSettings
import com.biliscript.mobile.settings.SystemVoicePicker
import com.biliscript.mobile.settings.speechRates
import com.biliscript.mobile.settings.speechVolumes
import kotlinx.coroutines.*
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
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

private val LocalAppleSpeech = staticCompositionLocalOf<AppleSpeechHost?> { null }

@Composable
internal fun AppleSpeechProvider(entry: VideoEntry, enabled: Boolean, content: @Composable () -> Unit) {
    val host = remember(entry, enabled) {
        if (enabled && entry is SpeechEntry) AppleSpeechHost(entry, entry.speechVault()) else null
    }
    CompositionLocalProvider(LocalAppleSpeech provides host, content = content)
}

@Composable
internal fun AppleSpeechDialogs() {
    LocalAppleSpeech.current?.consent?.Dialogs()
}

@Composable
internal fun rememberAppleSpeech(allowAutoRead: Boolean): AppleSpeech {
    val scope = rememberCoroutineScope()
    val host = LocalAppleSpeech.current
    val player = remember(scope, host, allowAutoRead) { AppleSpeech(allowAutoRead, host, scope) }
    val controller = LocalUIViewController.current
    DisposableEffect(controller, player) {
        val center = NSNotificationCenter.defaultCenter
        fun refresh() {
            player.foreground.value = controller.view.window?.windowScene?.activationState ==
                UISceneActivationStateForegroundActive
        }
        fun deactivate() {
            player.foreground.value = false
            player.stop()
        }
        val interruption = center.addObserverForName(
            AVAudioSessionInterruptionNotification, null, NSOperationQueue.mainQueue
        ) { player.stop() }
        val reset = center.addObserverForName(
            AVAudioSessionMediaServicesWereResetNotification, null, NSOperationQueue.mainQueue
        ) { player.stop() }
        val appActive = center.addObserverForName(
            UIApplicationDidBecomeActiveNotification, null, NSOperationQueue.mainQueue
        ) { refresh() }
        val appInactive = center.addObserverForName(
            UIApplicationWillResignActiveNotification, null, NSOperationQueue.mainQueue
        ) { deactivate() }
        val sceneActive = center.addObserverForName(
            UISceneDidActivateNotification, null, NSOperationQueue.mainQueue
        ) { refresh() }
        val sceneInactive = center.addObserverForName(
            UISceneWillDeactivateNotification, null, NSOperationQueue.mainQueue
        ) { if (it?.`object` == controller.view.window?.windowScene) deactivate() }
        refresh()
        onDispose {
            deactivate()
            center.removeObserver(interruption)
            center.removeObserver(reset)
            center.removeObserver(appActive)
            center.removeObserver(appInactive)
            center.removeObserver(sceneActive)
            center.removeObserver(sceneInactive)
        }
    }
    return player
}

internal class AppleSpeech(
    allowAutoRead: Boolean = false,
    private val host: AppleSpeechHost? = null,
    private val scope: CoroutineScope? = null
) : ReaderSpeech {
    val foreground = mutableStateOf(false)
    override val automatic = if (allowAutoRead) {
        AutomaticSpeech(this, autoReadEnabled) { foreground }
    } else null
    private var session: Job? = null
    private var audio: AppleSpeechClip? = null
    private var remote by mutableStateOf<String?>(null)
    var previewError by mutableStateOf("")
        private set
    private val playback = Playback { host?.release(this) }
    private val engine by lazy {
        AVSpeechSynthesizer().apply {
            delegate = playback
            usesApplicationAudioSession = false
        }
    }
    override val active get() = remote ?: playback.active

    override fun play(id: String, text: String) = start(id, text, buildJsonObject {}, "")

    fun preview(draft: JsonObject, key: String) = start("draft", SPEECH_PREVIEW_TEXT, draft, key)

    private fun start(id: String, text: String, edit: JsonObject, key: String) {
        stop()
        if (scope != null && !foreground.value) return
        if (host == null) {
            system(id, text)
            return
        }
        host.select(this)
        remote = id
        val work = checkNotNull(scope).launch(start = CoroutineStart.LAZY) {
            val job = coroutineContext.job
            fun current() = job == session && job.isActive && foreground.value
            try {
                host.start(text, edit, key, ::current, { system(id, text) }) { bytes ->
                    if (!current()) throw CancellationException()
                    val clip = AppleSpeechClip(bytes, VoiceSettings.read())
                    audio = clip
                    try {
                        clip.play()
                    } finally {
                        if (audio == clip) audio = null
                    }
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                if (!current()) return@launch
                val notice = (error as? SpeechFailure)?.notice ?: "语音合成失败，请检查平台设置与网络。"
                if (edit.isNotEmpty()) previewError = notice
                else if (host.consent.systemFallback(notice) && current()) system(id, text)
            } finally {
                if (job == session) {
                    session = null
                    remote = null
                    if (playback.active == null) host.release(this@AppleSpeech)
                }
            }
        }
        session = work
        work.start()
    }

    private fun system(id: String, text: String) {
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
        val work = session
        session = null
        work?.cancel()
        audio?.stop()
        audio = null
        remote = null
        previewError = ""
        host?.release(this)
        val current = playback.current ?: return
        playback.finish(current)
        engine.stopSpeakingAtBoundary(AVSpeechBoundary.AVSpeechBoundaryImmediate)
    }
}

private class Playback(private val onFinish: () -> Unit) : NSObject(), AVSpeechSynthesizerDelegateProtocol {
    var current: AVSpeechUtterance? = null
    var active by mutableStateOf<String?>(null)

    // 切换朗读内容时，上一条的取消回调可能晚于新一条的开始。
    fun finish(utterance: AVSpeechUtterance) {
        if (current !== utterance) return
        current = null
        active = null
        onFinish()
    }

    @ObjCSignatureOverride
    override fun speechSynthesizer(synthesizer: AVSpeechSynthesizer, didFinishSpeechUtterance: AVSpeechUtterance) =
        finish(didFinishSpeechUtterance)

    @ObjCSignatureOverride
    override fun speechSynthesizer(synthesizer: AVSpeechSynthesizer, didCancelSpeechUtterance: AVSpeechUtterance) =
        finish(didCancelSpeechUtterance)
}

internal data class VoiceSettings(val voice: String, val rate: Double, val volume: Double) {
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
    val preview = rememberAppleSpeech(allowAutoRead = false)
    val host = LocalAppleSpeech.current
    var revision by remember { mutableIntStateOf(0) }
    DisposableEffect(preview) {
        val center = NSNotificationCenter.defaultCenter
        val observer = center.addObserverForName(
            AVSpeechSynthesisAvailableVoicesDidChangeNotification, null, NSOperationQueue.mainQueue
        ) {
            preview.stop()
            revision++
        }
        onDispose { center.removeObserver(observer) }
    }
    val options by produceState<List<SettingsOption<String>>?>(null, revision) {
        value = withContext(Dispatchers.Default) { availableVoices() }
    }
    @Composable
    fun voice(selected: String, onSelect: (String) -> Unit) {
        SystemVoicePicker(
            selected = selected,
            options = options.orEmpty(),
            loading = options == null,
            notice = if (options?.none { it.value == selected } == true) {
                "当前音色已不可用，朗读时将自动识别语言。"
            } else null,
            onSelect = onSelect
        )
    }
    if (host != null) {
        AppleSpeechPreferences(host::settings, preview, preview::preview, preview.previewError, host::voices) { selected, onSelect ->
            voice(selected, onSelect)
        }
        return
    }

    var preferences by remember { mutableStateOf(VoiceSettings.read()) }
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
        voice(preferences.voice) { change(preferences.copy(voice = it)) }
    }
}
