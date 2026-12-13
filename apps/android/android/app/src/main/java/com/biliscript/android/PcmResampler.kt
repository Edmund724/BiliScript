package com.biliscript.android

import java.nio.ByteBuffer
import java.nio.ShortBuffer
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.roundToInt
import kotlin.math.sin

internal const val PCM_RATE = 16_000
private const val RADIUS = 64
private const val TAPS = RADIUS * 2

private tailrec fun gcd(a: Int, b: Int): Int = if (b == 0) a else gcd(b, a % b)

internal class PcmResampler(val rate: Int, val channels: Int) {
    init {
        require(rate > 0 && channels in 1..2)
    }

    private val phaseStep = gcd(rate, PCM_RATE)
    private val kernels = Array(PCM_RATE / phaseStep) { phase ->
        kernel(phase.toDouble() * phaseStep / PCM_RATE)
    }
    private val samples = FloatArray(TAPS)
    private var frames = 0L
    private var next = 0L
    private var end: Long? = null

    // Blackman 窗的过渡带需在 8 kHz 奈奎斯特频率之前开始。
    private fun kernel(phase: Double): FloatArray {
        val cutoff = minOf(1.0, 14_000.0 / rate)
        val weights = DoubleArray(TAPS) { tap ->
            val x = PI * (tap - RADIUS + 1 - phase)
            val sinc = if (x == 0.0) cutoff else sin(cutoff * x) / x
            sinc * (0.42 + 0.5 * cos(x / RADIUS) + 0.08 * cos(2 * x / RADIUS))
        }
        val sum = weights.sum()
        return FloatArray(TAPS) { (weights[it] / sum).toFloat() }
    }

    // next 以 1/16000 个输入帧为单位跨块累加，尾部补零只用于滤波，不增加输出时长。
    fun write(input: ShortBuffer?, output: ByteBuffer) {
        if (input == null && end == null) end = frames * PCM_RATE
        while (output.hasRemaining() && next + (rate + 1) / 2 <= (end ?: Long.MAX_VALUE)) {
            val last = next / PCM_RATE + RADIUS
            while (frames <= last) {
                if (input != null && !input.hasRemaining()) return
                val sample = when {
                    input == null -> 0f
                    channels == 1 -> input.get().toFloat()
                    else -> (input.get() + input.get()) * 0.5f
                }
                samples[frames.toInt() and (TAPS - 1)] = sample
                frames++
            }

            val weights = kernels[(next % PCM_RATE).toInt() / phaseStep]
            var value = 0f
            for (tap in weights.indices) {
                value += weights[tap] * samples[(frames.toInt() + tap) and (TAPS - 1)]
            }
            output.putShort(value.roundToInt().coerceIn(-32768, 32767).toShort())
            next += rate
        }
    }
}
