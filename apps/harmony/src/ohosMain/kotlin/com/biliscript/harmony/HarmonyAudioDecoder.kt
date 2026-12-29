@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.biliscript.harmony

import cnames.structs.*
import kotlinx.cinterop.*
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import platform.AVCodecKit.AVDemuxer.*
import platform.AVCodecKit.AVSource.*
import platform.AVCodecKit.AudioCodec.*
import platform.AVCodecKit.CodecBase.*
import platform.AVCodecKit.Core.*

private fun UInt.checkAudio(stage: String) {
    if (this != AV_ERR_OK) throw HarmonyAudioFailure("音轨" + stage + "失败，错误码为 " + this)
}

private fun CPointer<OH_AVFormat>.integer(key: CPointer<ByteVar>?): Int = memScoped {
    val result = alloc<IntVar>()
    if (!OH_AVFormat_GetIntValue(this@integer, key, result.ptr)) {
        throw HarmonyAudioFailure("音轨参数缺失 " + key?.toKString())
    }
    result.value
}

private data class AudioTrack(val index: UInt, val mime: String, val format: CPointer<OH_AVFormat>)

private fun CPointer<OH_AVSource>.audioTrack(): AudioTrack = memScoped {
    val source = OH_AVSource_GetSourceFormat(this@audioTrack) ?: throw HarmonyAudioFailure("无法获取音轨容器信息。")
    defer { OH_AVFormat_Destroy(source) }
    val count = source.integer(OH_MD_KEY_TRACK_COUNT)
    val value = alloc<CPointerVar<ByteVar>>()
    for (index in 0 until count) {
        val track = OH_AVSource_GetTrackFormat(this@audioTrack, index.toUInt()) ?: continue
        if (OH_AVFormat_GetStringValue(track, OH_MD_KEY_CODEC_MIME, value.ptr)) {
            val mime = value.value?.toKString().orEmpty()
            if (mime.startsWith("audio/")) return AudioTrack(index.toUInt(), mime, track)
        }
        OH_AVFormat_Destroy(track)
    }
    throw HarmonyAudioFailure("没有可解码的音轨，轨道数 $count。")
}

private data class AudioBuffer(val input: Boolean, val index: UInt, val value: CPointer<OH_AVBuffer>)

private class AudioBuffers {
    val queue = Channel<AudioBuffer>(64)

    fun push(input: Boolean, index: UInt, value: CPointer<OH_AVBuffer>?) {
        if (value == null || queue.trySend(AudioBuffer(input, index, value)).isFailure) {
            queue.close(HarmonyAudioFailure("音轨缓冲区不可用。"))
        }
    }
}

private val callbacks = cValue<OH_AVCodecCallback> {
    onError = staticCFunction { _, code, ctx ->
        ctx!!.asStableRef<AudioBuffers>().get().queue.close(HarmonyAudioFailure("音轨解码错误 " + code))
    }
    onStreamChanged = staticCFunction { _, _, _ -> }
    onNeedInputBuffer = staticCFunction { _, index, value, ctx ->
        ctx!!.asStableRef<AudioBuffers>().get().push(true, index, value)
    }
    onNewOutputBuffer = staticCFunction { _, index, value, ctx ->
        ctx!!.asStableRef<AudioBuffers>().get().push(false, index, value)
    }
}

private data class PcmPacket(val bytes: ByteArray, val peak: Double)

internal class HarmonyAudioDecoder(
    private val loopbackRoutes: Map<String, String> = emptyMap()
) : AutoCloseable {
    private val ready = CompletableDeferred<Unit>()
    private val output = Channel<PcmPacket>(Channel.RENDEZVOUS)
    private var producer: Job? = null
    private var source: HarmonyAudioSource? = null
    val ranges get() = source?.ranges ?: 0
    var peak = 0.0
        private set
    private val consumed = MutableStateFlow(0)
    val blocks get() = consumed.value
    private var produced = 0
    var maxInFlight = 0
        private set

    suspend fun open(urls: List<String>) {
        check(producer == null)
        producer = CoroutineScope(Dispatchers.Default).launch {
            try {
                val media = HarmonyAudioSource.open(urls, loopbackRoutes)
                source = media
                media.useSource { decode(it, media) }
                output.close()
            } catch (error: Throwable) {
                ready.completeExceptionally(error)
                output.close(error)
            }
        }.also { job ->
            job.invokeOnCompletion { error ->
                if (error != null) {
                    ready.completeExceptionally(error)
                    output.close(error)
                }
            }
        }
        try {
            ready.await()
        } catch (error: Throwable) {
            close()
            throw error
        }
    }

    suspend fun read(): ByteArray {
        check(producer != null)
        val next = output.receiveCatching()
        next.exceptionOrNull()?.let { throw it }
        val packet = next.getOrNull() ?: return byteArrayOf()
        peak = packet.peak
        consumed.value++
        return packet.bytes
    }

    override fun close() {
        producer?.cancel()
        output.cancel()
    }

    private suspend fun deliver(bytes: ByteArray, peak: Double) {
        // 由消费端确认取走。交接跨线程恢复时，上一块可能已经交付、尚未计入 consumed。
        maxInFlight = maxOf(maxInFlight, ++produced - consumed.value)
        output.send(PcmPacket(bytes, peak))
    }

    private suspend fun decode(input: CPointer<OH_AVSource>, media: HarmonyAudioSource) = memScoped {
        val track = input.audioTrack()
        defer { OH_AVFormat_Destroy(track.format) }
        val demuxer = OH_AVDemuxer_CreateWithSource(input) ?: throw HarmonyAudioFailure("音轨解封装失败。")
        defer { OH_AVDemuxer_Destroy(demuxer) }
        OH_AVDemuxer_SelectTrackByID(demuxer, track.index).checkAudio("选择")
        val buffers = AudioBuffers()
        val ref = StableRef.create(buffers)
        defer { ref.dispose() }
        val codec = OH_AudioCodec_CreateByMime(track.mime, false) ?: throw HarmonyAudioFailure("系统不支持此音轨编码。")
        defer { OH_AudioCodec_Destroy(codec) }
        OH_AudioCodec_RegisterCallback(codec, callbacks, ref.asCPointer()).checkAudio("注册回调")
        if (!OH_AVFormat_SetIntValue(track.format, OH_MD_KEY_AUDIO_SAMPLE_FORMAT, SAMPLE_S16LE)) {
            throw HarmonyAudioFailure("无法指定音轨解码采样格式。")
        }
        OH_AudioCodec_Configure(codec, track.format).checkAudio("配置")
        OH_AudioCodec_Prepare(codec).checkAudio("准备")
        OH_AudioCodec_Start(codec).checkAudio("启动")
        defer { OH_AudioCodec_Stop(codec) }
        ready.complete(Unit)
        var eos = false
        var pcm: HarmonyAudioPcm? = null
        val attr = alloc<OH_AVCodecBufferAttr>()
        while (true) {
            currentCoroutineContext().ensureActive()
            val buffer = withTimeout(30_000L) { buffers.queue.receive() }
            val value = buffer.value
            if (buffer.input) {
                if (eos) continue
                val status = OH_AVDemuxer_ReadSampleBuffer(demuxer, track.index, value)
                media.failure?.let { throw it }
                status.checkAudio("读取")
                OH_AVBuffer_GetBufferAttr(value, attr.ptr).checkAudio("读取帧属性")
                if (attr.flags and AVCODEC_BUFFER_FLAGS_INCOMPLETE_FRAME != 0u) throw HarmonyAudioFailure("音轨帧不完整。")
                eos = attr.flags and AVCODEC_BUFFER_FLAGS_EOS != 0u
                OH_AudioCodec_PushInputBuffer(codec, buffer.index).checkAudio("提交")
                continue
            }
            try {
                OH_AVBuffer_GetBufferAttr(value, attr.ptr).checkAudio("读取采样属性")
                if (attr.size > 0) {
                    val capacity = OH_AVBuffer_GetCapacity(value)
                    if (attr.offset < 0 || attr.offset > capacity - attr.size) {
                        throw HarmonyAudioFailure("音频缓冲区异常，偏移 " + attr.offset + "，大小 " + attr.size + "，容量 $capacity。")
                    }
                    if (pcm == null) {
                        val format = OH_AudioCodec_GetOutputDescription(codec)
                            ?: throw HarmonyAudioFailure("无法获取音频解码输出格式。")
                        try {
                            val sampleFormat = format.integer(OH_MD_KEY_AUDIO_SAMPLE_FORMAT)
                            if (sampleFormat != SAMPLE_S16LE) throw HarmonyAudioFailure("系统返回了不支持的音频采样格式 $sampleFormat。")
                            pcm = HarmonyAudioPcm(
                                format.integer(OH_MD_KEY_AUD_SAMPLE_RATE),
                                format.integer(OH_MD_KEY_AUD_CHANNEL_COUNT)
                            )
                        } finally {
                            OH_AVFormat_Destroy(format)
                        }
                    }
                    val addr = OH_AVBuffer_GetAddr(value)?.plus(attr.offset)
                        ?: throw HarmonyAudioFailure("无法访问解码后的音频采样。")
                    pcm.convert(addr.reinterpret(), attr.size, ::deliver)
                }
                if (attr.flags and AVCODEC_BUFFER_FLAGS_EOS != 0u) {
                    val converter = pcm ?: throw HarmonyAudioFailure("未读到有效的音频数据。")
                    converter.convert(null, 0, ::deliver)
                    break
                }
            } finally {
                OH_AudioCodec_FreeOutputBuffer(codec, buffer.index).checkAudio("释放采样")
            }
        }
    }
}
