package com.biliscript.android

import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaExtractor
import android.media.MediaFormat
import java.io.Closeable
import java.io.File
import org.json.JSONArray
import org.json.JSONObject

private const val SAMPLE_US = 125_000L
private const val BATCH_SIZE = 16

internal class OcrScanner(
    modelDir: File,
    private val source: ProgressiveMediaSource,
    private val checkActive: () -> Unit
) : Closeable {
    private val extractor = MediaExtractor()
    private val info = MediaCodec.BufferInfo()
    private val codec: MediaCodec
    private val engine: OcrEngine
    private var inputEnded = false
    private var outputEnded = false
    private var nextSampleUs = 0L
    private var pendingSampleUs = 0L
    private var pending: JSONArray? = null
    private var previous = JSONArray()

    init {
        try {
            checkActive()
            extractor.setDataSource(source)
            val track = (0 until extractor.trackCount).first {
                extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("video/") == true
            }
            extractor.selectTrack(track)
            val format = extractor.getTrackFormat(track)
            format.setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Flexible)
            codec = MediaCodec.createDecoderByType(requireNotNull(format.getString(MediaFormat.KEY_MIME)))
            try {
                codec.configure(format, null, null, 0)
                codec.start()
                checkActive()
                engine = OcrEngine(modelDir, checkActive)
            } catch (error: Throwable) {
                codec.release()
                throw error
            }
        } catch (error: Throwable) {
            extractor.release()
            throw error
        }
    }

    fun next(): String {
        val ticks = JSONArray()
        while (ticks.length() < BATCH_SIZE) {
            checkActive()
            val sample = pending
            if (sample == null) {
                if (outputEnded) break
                decode()
                continue
            }
            // 低帧率或可变帧率视频的时间戳可能跨过多个采样点。间隔内仍显示上一帧。
            if (nextSampleUs == pendingSampleUs) {
                previous = sample
                pending = null
            }
            ticks.put(previous)
            nextSampleUs += SAMPLE_US
        }
        val done = outputEnded && pending == null
        if (done) {
            source.checkFailure()
            check(nextSampleUs > 0) { "未解码出视频画面，请重新打开视频后重试。" }
        }
        return JSONObject().put("ticks", ticks).put("done", done).toString()
    }

    private fun feed(): Boolean {
        if (inputEnded) return false
        val index = codec.dequeueInputBuffer(0)
        if (index < 0) return false
        val size = extractor.readSampleData(checkNotNull(codec.getInputBuffer(index)), 0)
        if (size < 0) {
            source.checkFailure()
            codec.queueInputBuffer(index, 0, 0, 0L, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
            inputEnded = true
        } else {
            codec.queueInputBuffer(index, 0, size, extractor.sampleTime, 0)
            extractor.advance()
        }
        return true
    }

    private fun decode() {
        val index = codec.dequeueOutputBuffer(info, if (feed()) 0L else 10_000L)
        if (index < 0) return
        try {
            outputEnded = info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0
            if (info.size == 0 || info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG != 0) return
            val pts = info.presentationTimeUs
            if (pts < nextSampleUs) return
            pendingSampleUs = pts - pts % SAMPLE_US
            val image = checkNotNull(codec.getOutputImage(index)) { "设备无法读取解码画面，请更换设备后重试。" }
            image.use { pending = engine.read(it, codec.outputFormat) }
        } finally {
            codec.releaseOutputBuffer(index, false)
        }
    }

    override fun close() {
        try {
            engine.close()
        } finally {
            try {
                codec.release()
            } finally {
                extractor.release()
            }
        }
    }
}
