package com.biliscript.android

import android.media.AudioFormat
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaExtractor
import android.media.MediaFormat
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import java.io.Closeable
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.ShortBuffer
import java.util.ArrayDeque
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

private const val PCM_READ_SECONDS = 4
// 16 帧 48 kHz 双声道 AAC-LC 通常对应 64 KiB PCM，限制单次预读和取消前的工作量。
private const val MAX_INPUT_FRAMES = 16
private const val MAX_OUTPUT_BYTES = 64 * 1024

internal class AudioDecoder(private val source: ProgressiveAudioSource) : Closeable {
    private val extractor = MediaExtractor()
    private val codec: MediaCodec
    private val callbacks = HandlerThread("biliscript-audio-codec")
    // 回调只移交缓冲区索引。读线程按需处理，未归还的缓冲区限制了解码器预读。
    private val events = LinkedBlockingQueue<() -> Unit>()
    private val batch: Boolean
    private var inputEnded = false
    private var outputEnded = false
    private var pending = ShortBuffer.allocate(0)
    private var resampler: PcmResampler? = null
    private var lastPeak = 0f

    private val callback = object : MediaCodec.Callback() {
        override fun onInputBufferAvailable(codec: MediaCodec, index: Int) {
            events.add { if (!inputEnded) feed(index) }
        }

        override fun onOutputBufferAvailable(codec: MediaCodec, index: Int, info: MediaCodec.BufferInfo) {
            events.add { drain(index, info.size, info.flags) }
        }

        override fun onOutputBuffersAvailable(codec: MediaCodec, index: Int, infos: ArrayDeque<MediaCodec.BufferInfo>) {
            val size = infos.sumOf { it.size }
            val flags = infos.last.flags
            events.add { drain(index, size, flags) }
        }

        override fun onOutputFormatChanged(codec: MediaCodec, format: MediaFormat) {
            events.add { configureOutput(format) }
        }

        override fun onError(codec: MediaCodec, error: MediaCodec.CodecException) {
            events.add { throw error }
        }
    }

    init {
        try {
            extractor.setDataSource(source)
            val track = (0 until extractor.trackCount).first {
                extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true
            }
            extractor.selectTrack(track)
            source.checkFailure()
            val format = extractor.getTrackFormat(track)
            val mime = requireNotNull(format.getString(MediaFormat.KEY_MIME))
            codec = MediaCodec.createDecoderByType(mime)
            try {
                callbacks.start()
                codec.setCallback(callback, Handler(callbacks.looper))
                batch = Build.VERSION.SDK_INT >= 35 &&
                    codec.codecInfo.getCapabilitiesForType(mime)
                        .isFeatureSupported(MediaCodecInfo.CodecCapabilities.FEATURE_MultipleFrames)
                if (batch) {
                    format.setInteger(MediaFormat.KEY_BUFFER_BATCH_MAX_OUTPUT_SIZE, MAX_OUTPUT_BYTES)
                    format.setInteger(MediaFormat.KEY_BUFFER_BATCH_THRESHOLD_OUTPUT_SIZE, MAX_OUTPUT_BYTES)
                }
                codec.configure(format, null, null, 0)
                codec.start()
            } catch (error: Throwable) {
                callbacks.quit()
                codec.release()
                throw error
            }
        } catch (error: Throwable) {
            extractor.release()
            throw error
        }
    }

    fun read(checkActive: () -> Unit): ByteArray {
        val output = ByteBuffer.allocate(PCM_RATE * Float.SIZE_BYTES * PCM_READ_SECONDS)
            .order(ByteOrder.LITTLE_ENDIAN)
        var peak = 0f
        while (output.hasRemaining()) {
            checkActive()
            if (!pending.hasRemaining() && !outputEnded) {
                events.poll(10, TimeUnit.MILLISECONDS)?.invoke()
                continue
            }
            val input = pending.takeIf { it.hasRemaining() }
            val writePeak = checkNotNull(resampler).write(input, output)
            if (writePeak > peak) peak = writePeak
            if (input == null) break
        }
        lastPeak = peak
        return if (output.hasRemaining()) output.array().copyOf(output.position()) else output.array()
    }

    fun takePeak(): Float {
        val peak = lastPeak
        lastPeak = 0f
        return peak
    }

    private fun readSample(buffer: ByteBuffer, offset: Int): Int {
        // MediaExtractor 每次读取后都会重设 position 和 limit。
        buffer.clear()
        return extractor.readSampleData(buffer, offset).also { source.checkFailure() }
    }

    private fun advance(): Boolean = extractor.advance().also { source.checkFailure() }

    private fun feed(index: Int) {
        val buffer = checkNotNull(codec.getInputBuffer(index))
        var size = readSample(buffer, 0)
        if (size < 0) {
            inputEnded = true
            codec.queueInputBuffer(index, 0, 0, 0L, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
            return
        }
        if (Build.VERSION.SDK_INT >= 35 && batch) {
            val infos = ArrayDeque<MediaCodec.BufferInfo>()
            var offset = 0
            do {
                infos.add(MediaCodec.BufferInfo().also { it.set(offset, size, extractor.sampleTime, 0) })
                offset += size
                if (!advance() || infos.size == MAX_INPUT_FRAMES || extractor.sampleSize > buffer.capacity() - offset) break
                size = readSample(buffer, offset)
            } while (size >= 0)
            codec.queueInputBuffers(index, infos)
        } else {
            codec.queueInputBuffer(index, 0, size, extractor.sampleTime, 0)
            advance()
        }
    }

    private fun configureOutput(format: MediaFormat) {
        val rate = format.getInteger(MediaFormat.KEY_SAMPLE_RATE)
        val channels = format.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
        require(format.getInteger(MediaFormat.KEY_PCM_ENCODING, AudioFormat.ENCODING_PCM_16BIT)
            == AudioFormat.ENCODING_PCM_16BIT)
        val current = resampler
        if (current == null) resampler = PcmResampler(rate, channels)
        else require(current.rate == rate && current.channels == channels)
    }

    private fun drain(index: Int, size: Int, flags: Int) {
        try {
            outputEnded = flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0
            if (size == 0 || flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG != 0) return
            val samples = checkNotNull(codec.getOutputBuffer(index)).order(ByteOrder.nativeOrder()).asShortBuffer()
            if (pending.capacity() < samples.remaining()) pending = ShortBuffer.allocate(samples.remaining())
            pending.clear()
            pending.put(samples)
            pending.flip()
        } finally {
            codec.releaseOutputBuffer(index, false)
        }
    }

    override fun close() {
        try {
            codec.release()
        } finally {
            callbacks.quit()
            extractor.release()
        }
    }
}
