package com.biliscript.android

import android.graphics.ImageFormat
import android.media.Image
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaCodecList
import android.media.MediaExtractor
import android.media.MediaFormat
import java.io.Closeable
import java.io.IOException
import org.json.JSONArray
import org.json.JSONObject

private const val SAMPLE_US = 125_000L
private const val BATCH_SIZE = 16

internal class OcrScanner(
    private val engine: OcrEngine,
    private val source: ProgressiveMediaSource,
    private val checkActive: () -> Unit
) : Closeable {
    private val extractor = MediaExtractor()
    private val info = MediaCodec.BufferInfo()
    private val codec: MediaCodec
    private var firstFrame: Frame? = null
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
            source.checkFailure()
            val format = extractor.getTrackFormat(track)
            format.setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Flexible)
            codec = startDecoder(format)
        } catch (error: Throwable) {
            extractor.release()
            throw error
        }
    }

    // 部分设备的首选解码器能启动，却在提交初始化数据或读取首帧时失败。
    private fun startDecoder(format: MediaFormat): MediaCodec {
        val mime = requireNotNull(format.getString(MediaFormat.KEY_MIME))
        val decoders = MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos
            .filter { !it.isEncoder && !it.isAlias && mime in it.supportedTypes }
            .sortedByDescending { decoder ->
                val capabilities = decoder.getCapabilitiesForType(mime)
                capabilities.isFormatSupported(format) &&
                    MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Flexible in capabilities.colorFormats
            }
        for ((index, decoder) in decoders.withIndex()) {
            checkActive()
            if (index > 0) {
                extractor.seekTo(0, MediaExtractor.SEEK_TO_PREVIOUS_SYNC)
                source.checkFailure()
                inputEnded = false
                outputEnded = false
            }
            val candidate = try {
                MediaCodec.createByCodecName(decoder.name)
            } catch (_: IOException) {
                continue
            }
            try {
                candidate.configure(format, null, null, 0)
                candidate.start()
                firstFrame = nextFrame(candidate)
                if (firstFrame != null) return candidate
            } catch (_: IllegalStateException) {
                checkActive()
            } catch (_: IllegalArgumentException) {
                checkActive()
            } finally {
                if (firstFrame == null) candidate.release()
            }
        }
        throw IOException("设备无法解码此视频，请确认视频编码受支持。")
    }

    fun next(): String {
        val ticks = JSONArray()
        while (ticks.length() < BATCH_SIZE) {
            checkActive()
            val sample = pending
            if (sample == null) {
                val frame = firstFrame ?: nextFrame(codec) ?: break
                firstFrame = null
                try {
                    pendingSampleUs = frame.timeUs - frame.timeUs % SAMPLE_US
                    frame.image.use { pending = engine.read(it, codec.outputFormat) }
                } finally {
                    codec.releaseOutputBuffer(frame.index, false)
                }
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

    private fun feed(codec: MediaCodec): Boolean {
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
            source.checkFailure()
        }
        return true
    }

    private class Frame(val image: Image, val index: Int, val timeUs: Long)

    private fun nextFrame(codec: MediaCodec): Frame? {
        while (!outputEnded) {
            checkActive()
            val index = codec.dequeueOutputBuffer(info, if (feed(codec)) 0L else 10_000L)
            if (index < 0) continue
            outputEnded = info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0
            if (info.size > 0 && info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG == 0 &&
                info.presentationTimeUs >= nextSampleUs
            ) {
                val image = checkNotNull(codec.getOutputImage(index))
                if (image.format == ImageFormat.YUV_420_888) return Frame(image, index, info.presentationTimeUs)
                image.close()
                error("设备无法输出 YUV 画面。")
            }
            codec.releaseOutputBuffer(index, false)
        }
        return null
    }

    override fun close() {
        try {
            firstFrame?.image?.close()
        } finally {
            try {
                codec.release()
            } finally {
                extractor.release()
            }
        }
    }
}
