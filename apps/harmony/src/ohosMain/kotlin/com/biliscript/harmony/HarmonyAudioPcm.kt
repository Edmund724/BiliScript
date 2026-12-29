@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.biliscript.harmony

import kotlinx.cinterop.*
import kotlin.math.*

internal const val ASR_SAMPLE_RATE = 16_000
private const val RADIUS = 32
private const val TAPS = RADIUS * 2
private tailrec fun gcd(a: Int, b: Int): Int = if (b == 0) a else gcd(b, a % b)

internal class HarmonyAudioPcm(private val rate: Int, private val channels: Int) {
    init {
        if (rate !in 8000..192000 || channels !in 1..8) {
            throw HarmonyAudioFailure("音轨采样率 $rate 或声道数 $channels 不受支持。")
        }
    }

    // 与 Android 统一使用 64 抽头 Blackman 窗。时钟跨帧累积，避免 44.1 kHz 各块单独舍入造成时间漂移。
    private val step = gcd(rate, ASR_SAMPLE_RATE)
    private val kernels = Array(ASR_SAMPLE_RATE / step) { phase ->
        val cutoff = minOf(1.0, 14_000.0 / rate)
        val weights = DoubleArray(TAPS) { tap ->
            val x = PI * (tap - RADIUS + 1 - phase.toDouble() * step / ASR_SAMPLE_RATE)
            val sinc = if (x == 0.0) cutoff else sin(cutoff * x) / x
            sinc * (0.42 + 0.5 * cos(x / RADIUS) + 0.08 * cos(2 * x / RADIUS))
        }
        val sum = weights.sum()
        FloatArray(TAPS) { (weights[it] / sum).toFloat() }
    }
    private val history = FloatArray(TAPS)
    private var cursor = 0
    private var frames = 0L
    private var time = 0L
    private val out = FloatArray(ASR_SAMPLE_RATE)
    private var count = 0

    suspend fun convert(input: CPointer<ShortVar>?, bytes: Int, emit: suspend (ByteArray, Double) -> Unit) {
        val limit = if (input == null) frames * ASR_SAMPLE_RATE else Long.MAX_VALUE
        if (bytes % (channels * 2) != 0) throw HarmonyAudioFailure("解码输出长度 $bytes 与声道数 $channels 不符。")
        var index = 0
        while (time + (rate + 1) / 2 <= limit) {
            val last = time / ASR_SAMPLE_RATE + RADIUS
            while (frames <= last) {
                var sum = 0
                if (input != null) {
                    if (index >= bytes / 2) return
                    repeat(channels) { sum += input[index++] }
                }
                history[cursor] = sum.toFloat() / channels
                cursor = (cursor + 1) and (TAPS - 1)
                frames++
            }
            val kernel = kernels[(time % ASR_SAMPLE_RATE).toInt() / step]
            var sample = 0f
            for (i in kernel.indices) sample += kernel[i] * history[(cursor + i) and (TAPS - 1)]
            out[count++] = (sample / 32768f).coerceIn(-1f, 1f)
            time += rate
            if (count == out.size) deliver(emit)
        }
        if (count > 0) deliver(emit)
    }

    private suspend fun deliver(emit: suspend (ByteArray, Double) -> Unit) {
        val bytes = out.usePinned { it.addressOf(0).reinterpret<ByteVar>().readBytes(count * 4) }
        val peak = (0 until count).maxOf { abs(out[it]) }.toDouble()
        count = 0
        emit(bytes, peak)
    }
}
