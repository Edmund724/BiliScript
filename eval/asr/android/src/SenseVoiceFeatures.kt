package com.biliscript.android

import java.nio.FloatBuffer
import kotlin.math.PI
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

internal class SenseVoiceFeatures(mvn: String) {
    private fun String.vector(tag: String) = substringAfter(tag).substringAfter('[').substringBefore(']')
        .trim().split(Regex("\\s+")).map(String::toFloat).toFloatArray().also { require(it.size == 560) }

    private val shift = mvn.vector("<AddShift>")
    private val scale = mvn.vector("<Rescale>")
    private val window = FloatArray(400) { (0.54 - 0.46 * cos(2 * PI * it / 399)).toFloat() }
    private val reverse = IntArray(512) { Integer.reverse(it) ushr 23 }
    private val cosine = DoubleArray(256) { cos(-2 * PI * it / 512) }
    private val sine = DoubleArray(256) { sin(-2 * PI * it / 512) }
    private val real = DoubleArray(512)
    private val imag = DoubleArray(512)
    private val power = DoubleArray(257)

    private fun mel(hz: Double) = 1127 * ln(1 + hz / 700)
    private val filters = Array(80) { index ->
        val step = (mel(8000.0) - mel(20.0)) / 81
        val left = mel(20.0) + index * step
        val right = left + step + step
        val weights = FloatArray(257) {
            val bin = mel(it * 16000.0 / 512)
            max(0.0, min((bin - left) / step, (right - bin) / step)).toFloat()
        }
        val first = weights.indexOfFirst { it > 0 }
        first to weights.copyOfRange(first, weights.indexOfLast { it > 0 } + 1)
    }

    private fun spectrum(pcm: FloatBuffer, offset: Int) {
        var mean = 0.0
        for (i in window.indices) mean += pcm[offset + i] * 32768.0
        mean /= window.size
        real.fill(0.0)
        imag.fill(0.0)
        var previous = pcm[offset] * 32768.0 - mean
        for (i in window.indices) {
            val sample = pcm[offset + i] * 32768.0 - mean
            real[reverse[i]] = (sample - 0.97 * previous) * window[i]
            previous = sample
        }
        var size = 2
        while (size <= 512) {
            val half = size / 2
            for (base in 0 until 512 step size) {
                for (i in 0 until half) {
                    val k = i * (512 / size)
                    val e = base + i
                    val o = e + half
                    val x = real[o] * cosine[k] - imag[o] * sine[k]
                    val y = real[o] * sine[k] + imag[o] * cosine[k]
                    real[o] = real[e] - x
                    imag[o] = imag[e] - y
                    real[e] += x
                    imag[e] += y
                }
            }
            size *= 2
        }
        for (i in power.indices) power[i] = real[i] * real[i] + imag[i] * imag[i]
    }

    fun extract(pcm: FloatBuffer): FloatArray {
        require(pcm.remaining() >= 400)
        val frames = (pcm.remaining() - 400) / 160 + 1
        val bank = FloatArray(frames * 80)
        for (frame in 0 until frames) {
            spectrum(pcm, frame * 160)
            for (i in filters.indices) {
                val (first, weights) = filters[i]
                var energy = 0.0
                for (j in weights.indices) energy += power[first + j] * weights[j]
                bank[frame * 80 + i] = ln(max(1.1920928955078125e-7, energy)).toFloat()
            }
        }
        // SenseVoice 每 6 帧拼接相邻 7 帧，首尾复制边界帧后再做 CMVN。
        return FloatArray(ceil(frames / 6.0).toInt() * 560) { i ->
            val d = i % 560
            val frame = (i / 560 * 6 + d / 80 - 3).coerceIn(0, frames - 1)
            ((bank[frame * 80 + d % 80].toDouble() + shift[d]) * scale[d]).toFloat()
        }
    }
}
