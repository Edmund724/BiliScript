package com.biliscript.android

import android.media.AudioFormat
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import java.io.Closeable
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.ShortBuffer

private const val PCM_READ_SECONDS = 4

internal class AudioDecoder(private val source: ProgressiveMediaSource) : Closeable {
    private val extractor = MediaExtractor()
    private val codec: MediaCodec
    private val info = MediaCodec.BufferInfo()
    private var inputEnded = false
    private var outputEnded = false
    private var pending = ShortBuffer.allocate(0)
    private var resampler: PcmResampler? = null
    private var lastPeak = 0f

    init {
        try {
            extractor.setDataSource(source)
            val track = (0 until extractor.trackCount).first {
                extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true
            }
            extractor.selectTrack(track)
            source.checkFailure()
            val format = extractor.getTrackFormat(track)
            codec = MediaCodec.createDecoderByType(requireNotNull(format.getString(MediaFormat.KEY_MIME)))
            try {
                codec.configure(format, null, null, 0)
                codec.start()
            } catch (error: Throwable) {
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
                decode()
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

    private fun feed(): Boolean {
        if (inputEnded) return false
        val index = codec.dequeueInputBuffer(0)
        if (index < 0) return false
        val size = extractor.readSampleData(checkNotNull(codec.getInputBuffer(index)), 0)
        source.checkFailure()
        if (size < 0) {
            codec.queueInputBuffer(index, 0, 0, 0L, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
            inputEnded = true
        } else {
            codec.queueInputBuffer(index, 0, size, extractor.sampleTime, 0)
            extractor.advance()
            source.checkFailure()
        }
        return true
    }

    private fun decode() {
        val index = codec.dequeueOutputBuffer(info, if (feed()) 0L else 10_000L)
        if (index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
            val format = codec.outputFormat
            val rate = format.getInteger(MediaFormat.KEY_SAMPLE_RATE)
            val channels = format.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
            require(format.getInteger(MediaFormat.KEY_PCM_ENCODING, AudioFormat.ENCODING_PCM_16BIT)
                == AudioFormat.ENCODING_PCM_16BIT)
            val current = resampler
            if (current == null) resampler = PcmResampler(rate, channels)
            else require(current.rate == rate && current.channels == channels)
        }
        if (index < 0) return
        try {
            outputEnded = info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0
            if (info.size == 0 || info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG != 0) return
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
            extractor.release()
        }
    }
}
