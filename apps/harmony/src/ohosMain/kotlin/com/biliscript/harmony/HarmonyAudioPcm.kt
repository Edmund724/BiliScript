@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class, kotlin.experimental.ExperimentalNativeApi::class)

package com.biliscript.harmony

import kotlinx.cinterop.*
import kotlin.math.*

internal const val ASR_SAMPLE_RATE = 16_000
private const val RADIUS = 32
private const val TAPS = RADIUS * 2
private tailrec fun gcd(a: Int, b: Int): Int = if (b == 0) a else gcd(b, a % b)

private typealias FillPcm = CFunction<(
    CPointer<ByteVar>?, Int, Int, Int, Int, Int, Int, CPointer<FloatVar>,
    CPointer<FloatVar>, CPointer<LongVar>, Long, Long, CPointer<ByteVar>, Int, CPointer<FloatVar>
) -> Int>

private var registeredFill: CPointer<FillPcm>? = null

@CName("HarmonyRegisterAudioPcm")
fun harmonyRegisterAudioPcm(fill: COpaquePointer) {
    registeredFill = fill.reinterpret()
}

internal class HarmonyAudioPcm(private val rate: Int, private val channels: Int) {
    init {
        if (rate !in 8000..192000 || channels !in 1..8) {
            throw HarmonyAudioFailure("音轨采样率 $rate 或声道数 $channels 不受支持。")
        }
    }

    // 与 Android 统一使用 64 抽头 Blackman 窗。时钟跨帧累积，避免 44.1 kHz 各块单独舍入造成时间漂移。
    private val step = gcd(rate, ASR_SAMPLE_RATE)
    private val fill = checkNotNull(registeredFill) { "音频重采样未初始化。" }
    private val kernels = FloatArray(ASR_SAMPLE_RATE / step * TAPS).also { table ->
        val cutoff = minOf(1.0, 14_000.0 / rate)
        val weights = DoubleArray(TAPS)
        repeat(ASR_SAMPLE_RATE / step) { phase ->
            for (tap in weights.indices) {
                val x = PI * (tap - RADIUS + 1 - phase.toDouble() * step / ASR_SAMPLE_RATE)
                val sinc = if (x == 0.0) cutoff else sin(cutoff * x) / x
                weights[tap] = sinc * (0.42 + 0.5 * cos(x / RADIUS) + 0.08 * cos(2 * x / RADIUS))
            }
            val sum = weights.sum()
            for (tap in weights.indices) table[phase * TAPS + tap] = (weights[tap] / sum).toFloat()
        }
    }
    private val history = FloatArray(TAPS)
    private var frames = 0L
    private var time = 0L
    private var out = ByteArray(ASR_SAMPLE_RATE * Float.SIZE_BYTES)
    private var count = 0
    private var peak = 0f

    suspend fun convert(input: CPointer<ShortVar>?, bytes: Int, emit: suspend (ByteArray, Double) -> Unit) {
        val frameBytes = channels * Short.SIZE_BYTES
        if (bytes < 0 || bytes % frameBytes != 0 || (input == null && bytes != 0)) {
            throw HarmonyAudioFailure("解码输出长度 $bytes 与声道数 $channels 不符。")
        }
        // 尾帧补零会推进 frames，输出截止时间须固定在真实音轨末尾。
        val limit = if (input == null) frames * ASR_SAMPLE_RATE else Long.MAX_VALUE
        val start = frames
        while (true) {
            val consumed = if (input == null) 0 else (frames - start).toInt()
            fillBlock(input?.reinterpret<ByteVar>()?.plus(consumed * frameBytes), bytes / frameBytes - consumed, limit)
            if (count < ASR_SAMPLE_RATE) break
            deliver(emit)
        }
        if (input == null && count > 0) deliver(emit)
    }

    private fun fillBlock(input: CPointer<ByteVar>?, inputFrames: Int, limit: Long) = memScoped {
        val position = alloc<LongVar> { value = frames }
        val maximum = alloc<FloatVar> { value = peak }
        val written = kernels.usePinned { table ->
            history.usePinned { samples ->
                out.usePinned { buffer ->
                    fill(
                        input, inputFrames, rate, channels, ASR_SAMPLE_RATE, step, TAPS, table.addressOf(0),
                        samples.addressOf(0), position.ptr, time, limit, buffer.addressOf(count * Float.SIZE_BYTES),
                        ASR_SAMPLE_RATE - count, maximum.ptr
                    )
                }
            }
        }
        frames = position.value
        peak = maximum.value
        count += written
        time += written.toLong() * rate
    }

    private suspend fun deliver(emit: suspend (ByteArray, Double) -> Unit) {
        // 消费端可能仍在向 JS 复制上一块，完整缓冲区交出后不再写入。
        val bytes = if (count == ASR_SAMPLE_RATE) {
            out.also { out = ByteArray(it.size) }
        } else out.copyOf(count * Float.SIZE_BYTES)
        emit(bytes, peak.toDouble())
        count = 0
        peak = 0f
    }
}
