@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.biliscript.reader

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import com.biliscript.mobile.chat.ChatDictation
import com.biliscript.mobile.chat.DictationHost
import com.biliscript.mobile.chat.DictationPlatform
import com.biliscript.mobile.chat.DictationState
import com.biliscript.mobile.chat.RecordedSpeech
import kotlinx.cinterop.*
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.selects.select
import platform.AVFAudio.*
import platform.Foundation.NSNotificationCenter
import platform.Foundation.NSOperationQueue
import platform.UIKit.UIApplicationDidEnterBackgroundNotification
import platform.UIKit.UIApplicationWillResignActiveNotification
import platform.posix.memcpy
import kotlin.coroutines.resume
import kotlin.math.abs
import kotlin.math.sqrt

internal class AppleDictationHost(
    private val stopSpeech: () -> Unit,
    private val prepareService: suspend () -> DictationPlatform,
    private val confirmService: suspend (String) -> Unit,
    private val transcribePcm: suspend (String, ByteArray) -> String
) : DictationHost {
    override suspend fun prepare() = prepareService()
    override suspend fun confirm(key: String) = confirmService(key)
    override suspend fun transcribe(key: String, pcm: ByteArray) = transcribePcm(key, pcm)

    override fun hasPermission() =
        AVAudioApplication.sharedInstance.recordPermission == AVAudioApplicationRecordPermissionGranted

    override suspend fun record(
        maxSeconds: Int, released: Deferred<Unit>, onFrame: (Int, Float) -> Unit
    ): RecordedSpeech = withContext(Dispatchers.Main.immediate) {
        check(hasPermission() && !released.isCompleted)
        stopSpeech()
        recordMicrophone(maxSeconds, released, onFrame)
    }
}

@Composable
internal fun AppleDictationLifecycle(voice: ChatDictation) {
    val requesting = voice.state is DictationState.Permission
    LaunchedEffect(voice, requesting) {
        if (!requesting) return@LaunchedEffect
        val granted = suspendCancellableCoroutine { continuation ->
            AVAudioApplication.requestRecordPermissionWithCompletionHandler { continuation.resume(it) }
        }
        voice.permissionResult(granted)
    }
    DisposableEffect(voice) {
        val center = NSNotificationCenter.defaultCenter
        val inactive = center.addObserverForName(
            UIApplicationWillResignActiveNotification, null, NSOperationQueue.mainQueue
        ) {
            if (voice.state !is DictationState.Permission) voice.cancel()
        }
        val background = center.addObserverForName(
            UIApplicationDidEnterBackgroundNotification, null, NSOperationQueue.mainQueue
        ) { voice.cancel() }
        onDispose {
            center.removeObserver(inactive)
            center.removeObserver(background)
            voice.cancel()
        }
    }
}

private suspend fun recordMicrophone(
    maxSeconds: Int, released: Deferred<Unit>, onFrame: (Int, Float) -> Unit
): RecordedSpeech {
    val session = AVAudioSession.sharedInstance()
    val category = session.category
    val mode = session.mode
    val options = session.categoryOptions
    check(session.setCategory(AVAudioSessionCategoryRecord, AVAudioSessionModeMeasurement, 0uL, null))
    try {
        check(session.setActive(true, error = null))
        try {
            check(session.isInputAvailable() && !AVAudioApplication.sharedInstance.inputMuted)
            return capture(session, maxSeconds, released, onFrame)
        } finally {
            session.setActive(false, withOptions = AVAudioSessionSetActiveOptionNotifyOthersOnDeactivation, error = null)
        }
    } finally {
        session.setCategory(category, mode, options, null)
    }
}

private fun AVAudioSession.inputIds() = currentRoute.inputs.map { (it as AVAudioSessionPortDescription).UID }

private suspend fun capture(
    session: AVAudioSession, maxSeconds: Int, released: Deferred<Unit>, onFrame: (Int, Float) -> Unit
): RecordedSpeech {
    val engine = AVAudioEngine()
    val input = engine.inputNode
    val format = input.outputFormatForBus(0uL)
    val recorder = DictationPcm(format, maxSeconds)
    val devices = session.inputIds()
    check(devices.isNotEmpty())
    val frames = Channel<AVAudioPCMBuffer>(capacity = 4)
    val interrupted = CompletableDeferred<Unit>()
    val center = NSNotificationCenter.defaultCenter
    val interruption = center.addObserverForName(
        AVAudioSessionInterruptionNotification, session, NSOperationQueue.mainQueue
    ) { interrupted.complete(Unit) }
    val reset = center.addObserverForName(
        AVAudioSessionMediaServicesWereResetNotification, session, NSOperationQueue.mainQueue
    ) { interrupted.complete(Unit) }
    val muted = center.addObserverForName(
        AVAudioApplicationInputMuteStateChangeNotification, null, NSOperationQueue.mainQueue
    ) { if (AVAudioApplication.sharedInstance.inputMuted) interrupted.complete(Unit) }
    val reconfigured = center.addObserverForName(
        AVAudioEngineConfigurationChangeNotification, engine, NSOperationQueue.mainQueue
    ) { if (!engine.running) interrupted.complete(Unit) }
    val route = center.addObserverForName(
        AVAudioSessionRouteChangeNotification, session, NSOperationQueue.mainQueue
    ) { if (session.inputIds() != devices) interrupted.complete(Unit) }
    try {
        input.installTapOnBus(0uL, (format.sampleRate / 20).toUInt(), null) { buffer, _ ->
            // 音频回调结束后，系统可以立即复用原缓冲区。
            val copy = buffer?.mutableCopyWithZone(null) as? AVAudioPCMBuffer
            if (copy == null || frames.trySend(copy).isFailure) interrupted.complete(Unit)
        }
        try {
            engine.prepare()
            check(engine.startAndReturnError(null))
            val atLimit = withTimeoutOrNull(maxSeconds * 1000L) {
                while (!recorder.full) {
                    val buffer = select<AVAudioPCMBuffer?> {
                        interrupted.onAwait { error("录音中断") }
                        released.onAwait { null }
                        frames.onReceive { it }
                    } ?: return@withTimeoutOrNull false
                    check(engine.running && !AVAudioApplication.sharedInstance.inputMuted)
                    val level = withContext(Dispatchers.Default) { recorder.append(buffer) }
                    onFrame(recorder.seconds, level)
                }
                true
            } ?: true
            check(!interrupted.isCompleted && engine.running && session.inputIds() == devices)
            check(!AVAudioApplication.sharedInstance.inputMuted)
            return recorder.finish(atLimit)
        } finally {
            engine.stop()
            input.removeTapOnBus(0uL)
        }
    } finally {
        frames.cancel()
        center.removeObserver(interruption)
        center.removeObserver(reset)
        center.removeObserver(muted)
        center.removeObserver(reconfigured)
        center.removeObserver(route)
    }
}

private const val SAMPLE_RATE = 16_000
private const val SAMPLE_BYTES = 2

internal class DictationPcm(private val input: AVAudioFormat, maxSeconds: Int) {
    init {
        require(input.standard && input.sampleRate > 0.0 && input.channelCount > 0u)
        require(maxSeconds in 1..(Int.MAX_VALUE / SAMPLE_RATE / SAMPLE_BYTES))
    }
    private val mono = AVAudioFormat(AVAudioPCMFormatInt16, SAMPLE_RATE.toDouble(), 1u, false)
    private val converter = AVAudioConverter(input, mono).apply { downmix = true }
    private val source = AVAudioPCMBuffer(input, 4096u)
    private val output = AVAudioPCMBuffer(mono, (SAMPLE_RATE / 20).toUInt())
    private val pcm = ByteArray(maxSeconds * SAMPLE_RATE * SAMPLE_BYTES)
    private var size = 0
    val full get() = size == pcm.size
    val seconds get() = size / SAMPLE_BYTES / SAMPLE_RATE

    fun append(buffer: AVAudioPCMBuffer): Float {
        check(buffer.format == input && buffer.frameLength > 0u)
        return convert(buffer)
    }

    fun finish(atLimit: Boolean): RecordedSpeech {
        if (!full) convert(null)
        check(size > 0)
        return RecordedSpeech(pcm.copyOf(size), atLimit || full)
    }

    private fun convert(buffer: AVAudioPCMBuffer?): Float {
        val length = buffer?.frameLength?.toInt() ?: 0
        var offset = 0
        var peak = 0
        while (!full) {
            output.frameLength = 0u
            val status = converter.convertToBuffer(output, error = null) { requested, state ->
                val flag = checkNotNull(state).pointed
                if (offset == length) {
                    flag.value = if (buffer == null) AVAudioConverterInputStatus_EndOfStream
                        else AVAudioConverterInputStatus_NoDataNow
                    null
                } else {
                    val count = minOf(requested, source.frameCapacity, (length - offset).toUInt())
                    check(count > 0u)
                    val from = checkNotNull(buffer?.floatChannelData)
                    val to = checkNotNull(source.floatChannelData)
                    for (channel in 0 until input.channelCount.toInt()) {
                        memcpy(to[channel], from[channel]!! + offset, count.toULong() * Float.SIZE_BYTES.toULong())
                    }
                    source.frameLength = count
                    offset += count.toInt()
                    flag.value = AVAudioConverterInputStatus_HaveData
                    source
                }
            }
            check(status != AVAudioConverterOutputStatus_Error)
            val count = minOf(output.frameLength.toInt(), (pcm.size - size) / SAMPLE_BYTES)
            if (count > 0) {
                val samples = checkNotNull(output.int16ChannelData?.get(0))
                for (i in 0 until count) peak = maxOf(peak, abs(samples[i].toInt()))
                pcm.usePinned { memcpy(it.addressOf(size), samples, (count * SAMPLE_BYTES).toULong()) }
                size += count * SAMPLE_BYTES
            }
            if (status != AVAudioConverterOutputStatus_HaveData) break
            check(count > 0)
        }
        check(full || offset == length)
        return sqrt(peak / 32768f)
    }
}
