package com.biliscript.android.ui.chat

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.SystemClock
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.abs
import kotlin.math.sqrt
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext

private const val SAMPLE_RATE = 16_000
private const val FRAME_SAMPLES = SAMPLE_RATE / 20

internal typealias RecordedSpeech = com.biliscript.mobile.chat.RecordedSpeech

internal interface DictationMicrophone {
    fun hasPermission(context: Context): Boolean
    suspend fun record(
        context: Context,
        maxSeconds: Int,
        released: Deferred<Unit>,
        onFrame: (Int, Float) -> Unit
    ): RecordedSpeech
}

internal object AndroidMicrophone : DictationMicrophone {
    override fun hasPermission(context: Context) =
        context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    override suspend fun record(
        context: Context,
        maxSeconds: Int,
        released: Deferred<Unit>,
        onFrame: (Int, Float) -> Unit
    ): RecordedSpeech = withContext(Dispatchers.IO) {
        check(hasPermission(context))
        val audio = context.getSystemService(AudioManager::class.java)
        val channel = AudioFormat.CHANNEL_IN_MONO
        val encoding = AudioFormat.ENCODING_PCM_16BIT
        val minBuffer = AudioRecord.getMinBufferSize(SAMPLE_RATE, channel, encoding)
        check(minBuffer > 0)
        val samples = ShortArray(maxSeconds * SAMPLE_RATE)
        val recorder = AudioRecord.Builder()
            .setAudioSource(MediaRecorder.AudioSource.MIC)
            .setAudioFormat(AudioFormat.Builder().setSampleRate(SAMPLE_RATE).setEncoding(encoding).setChannelMask(channel).build())
            .setBufferSizeInBytes(maxOf(minBuffer, FRAME_SAMPLES * 2 * 4))
            .build()
        var count = 0
        var atLimit = false
        try {
            ensureActive()
            check(!released.isCompleted)
            recorder.startRecording()
            val start = SystemClock.elapsedRealtime()
            var device: Int? = null
            while (!released.isCompleted && !atLimit) {
                ensureActive()
                val size = recorder.read(samples, count, minOf(FRAME_SAMPLES, samples.size - count))
                check(size > 0 && recorder.recordingState == AudioRecord.RECORDSTATE_RECORDING)
                check(audio?.isMicrophoneMute != true && recorder.activeRecordingConfiguration?.isClientSilenced != true)
                val routed = recorder.routedDevice?.id
                check(device == null || routed == device)
                device = routed
                var peak = 0
                for (i in count until count + size) peak = maxOf(peak, abs(samples[i].toInt()))
                count += size
                val seconds = ((SystemClock.elapsedRealtime() - start) / 1000).toInt()
                atLimit = count == samples.size || seconds >= maxSeconds
                withContext(Dispatchers.Main.immediate) {
                    onFrame(seconds, sqrt(peak / 32768f))
                }
            }
        } finally {
            recorder.release()
        }
        ensureActive()
        check(count > 0)
        val pcm = ByteBuffer.allocate(count * 2).order(ByteOrder.LITTLE_ENDIAN)
        pcm.asShortBuffer().put(samples, 0, count)
        RecordedSpeech(pcm.array(), atLimit)
    }
}
