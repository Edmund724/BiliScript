package com.biliscript.android

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioPlaybackCaptureConfiguration
import android.media.AudioRecord
import android.media.projection.MediaProjection
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.buffer
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

private const val SAMPLE_RATE = 16_000
private const val BYTES_PER_SECOND = SAMPLE_RATE * 2
private const val FRAMES_PER_SECOND = 20
private const val FRAME_BYTES = BYTES_PER_SECOND / FRAMES_PER_SECOND
private const val LEAD_FRAMES = FRAMES_PER_SECOND * 300 / 1000

@SuppressLint("MissingPermission")
internal fun playbackRecorder(projection: MediaProjection, uid: Int, rate: Int): AudioRecord {
    val config = AudioPlaybackCaptureConfiguration.Builder(projection).addMatchingUid(uid).build()
    val mono = AudioFormat.CHANNEL_IN_MONO
    val pcm = AudioFormat.ENCODING_PCM_16BIT
    val minBytes = AudioRecord.getMinBufferSize(rate, mono, pcm)
    check(minBytes > 0) { "设备不支持 $rate Hz 单声道 PCM16" }
    return AudioRecord.Builder()
        .setAudioFormat(AudioFormat.Builder().setSampleRate(rate).setChannelMask(mono).setEncoding(pcm).build())
        .setBufferSizeInBytes(maxOf(minBytes * 2, rate / 2))
        .setAudioPlaybackCaptureConfig(config)
        .build()
}

internal fun playbackFrames(projection: MediaProjection, uid: Int) = flow {
    val input = playbackRecorder(projection, uid, SAMPLE_RATE)
    try {
        check(input.state == AudioRecord.STATE_INITIALIZED)
        input.startRecording()
        check(input.recordingState == AudioRecord.RECORDSTATE_RECORDING)
        while (currentCoroutineContext().isActive) {
            val frame = ByteArray(FRAME_BYTES)
            val count = input.read(frame, 0, frame.size)
            check(count > 0)
            emit(if (count == frame.size) frame else frame.copyOf(count))
        }
    } finally {
        input.release()
    }
}.flowOn(Dispatchers.IO).buffer(0)

internal suspend fun runCaptionPlayback(
    frames: Flow<ByteArray>,
    onStatus: (String) -> Unit,
    clearDraft: () -> Unit,
    onText: (String, Boolean) -> Unit,
    feedback: FeedbackLog,
    stream: suspend (FeedbackLog.Task, Flow<ByteArray>, () -> Unit, (String, Boolean, String?) -> Unit) -> Unit
) = coroutineScope {
    var silentBytes = 0L
    var attempt: Job? = null
    var outgoing: Channel<ByteArray>? = null
    val lead = ArrayDeque<ByteArray>()
    fun idle() {
        attempt?.cancel()
        attempt = null
        outgoing?.cancel()
        outgoing = null
        clearDraft()
        onStatus("等待播放音频")
    }
    fun connect() = launch(start = CoroutineStart.UNDISPATCHED) {
        var retries = 0
        var diagnostic = feedback.task("live").apply { signal("stage", "connect") }
        while (isActive) {
            val queue = Channel<ByteArray>(FRAMES_PER_SECOND)
            outgoing = queue
            while (lead.isNotEmpty()) queue.trySend(lead.removeFirst())
            if (retries == 0) onStatus("正在连接")
            // 服务商可能在每次建连后从头编号，旧连接的回调不能修改新草稿。
            val finalized = mutableSetOf<String>()
            try {
                coroutineScope {
                    stream(diagnostic, queue.receiveAsFlow(), {
                        val connected = diagnostic
                        diagnostic = connected.nextConnection()
                        launch {
                            onStatus("识别中")
                            connected.finish(failed = false)
                        }
                    }) { text, final, id ->
                        launch update@{
                            if (!id.isNullOrBlank() && id in finalized) return@update
                            if (final && !id.isNullOrBlank()) finalized.add(id)
                            onText(text, final)
                        }
                    }
                }
                return@launch
            } catch (error: CaptionStreamException) {
                if (!error.retryable || retries >= 2) {
                    diagnostic.reason(error.code)
                    diagnostic.finish(failed = true)
                    throw error
                }
                diagnostic.retry(error.code)
                retries++
                clearDraft()
                onStatus("正在重连（$retries/2）")
            } finally {
                queue.cancel()
                if (outgoing === queue) outgoing = null
            }
            delay(400L * retries)
        }
    }

    idle()
    try {
        frames.collect { frame ->
            // 只检测采集通道的数字静音。音乐和低音量对白也应交给流式平台断句。
            if (frame.any { it != 0.toByte() }) {
                silentBytes = 0
                if (attempt == null) attempt = connect()
            } else {
                val previous = silentBytes
                silentBytes += frame.size
                if (previous < BYTES_PER_SECOND * 5 && silentBytes >= BYTES_PER_SECOND * 5) idle()
                if (previous < BYTES_PER_SECOND * 30 && silentBytes >= BYTES_PER_SECOND * 30) {
                    onStatus("未收到声音，请检查播放和采集限制")
                }
            }
            val queue = outgoing
            if (queue != null) {
                if (queue.trySend(frame).isFailure) {
                    queue.tryReceive()
                    queue.trySend(frame)
                }
            } else if (attempt == null) {
                if (lead.size == LEAD_FRAMES) lead.removeFirst()
                lead.addLast(frame)
            }
        }
    } finally {
        attempt?.cancel()
        outgoing?.cancel()
        lead.clear()
    }
}
