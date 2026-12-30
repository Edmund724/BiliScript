@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.biliscript.harmony

import kotlinx.cinterop.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.coroutineScope
import platform.PerformanceAnalysisKit.HiDebug.HiDebug_NativeMemInfo
import platform.PerformanceAnalysisKit.HiDebug.OH_HiDebug_GetAppNativeMemInfo
import kotlin.math.abs

internal class AudioReplayFailure(reason: String) : IllegalStateException(reason)

private suspend fun <T> HarmonyAudioDecoder.measureStep(name: String, operation: suspend () -> T): T = try {
    operation()
} catch (cancelled: CancellationException) {
    throw cancelled
} catch (error: Throwable) {
    // 仅暴露本地解码阶段和系统错误码。网络层异常消息可能含请求参数。
    val cause = error.cause ?: error
    val detail = when {
        cause is HarmonyAudioFailure -> cause.message
        cause.message.orEmpty().matches(Regex("RCP [0-9]+")) -> cause.message
        else -> cause::class.simpleName
    }
    throw AudioReplayFailure("$name ranges=$ranges blocks=$blocks $detail")
}

private inline fun verifyAudio(valid: Boolean, detail: () -> String) {
    if (!valid) throw AudioReplayFailure(detail())
}

private fun audioRssKb(): UInt = memScoped {
    val info = alloc<HiDebug_NativeMemInfo>()
    OH_HiDebug_GetAppNativeMemInfo(info.ptr)
    info.rss
}

private suspend fun releaseAudio() = coroutineScope {
    val call = RcpCall()
    try {
        call.start(this, "http://127.0.0.1:19284/first-pcm", null, null, 10_000u)
        check(call.head.await().status == 204)
    } finally {
        call.cancel()
    }
}

private suspend fun measureAudio(name: String, seconds: Int): String {
    val origin = "https://audio.bilivideo.com"
    val routes = mapOf(origin to "http://127.0.0.1:19284")
    return HarmonyAudioDecoder(routes).use { decoder ->
        var peakRss = audioRssKb()
        decoder.measureStep("$name open") { decoder.open(listOf("$origin/$name.m4a")) }
        var samples = 0
        var crossings = 0
        var cycles = 0
        var below = false
        var previous = 0f
        var firstBlockRanges = 0
        while (true) {
            val bytes = decoder.measureStep("$name read") { decoder.read() }
            if (bytes.isEmpty()) break
            if (samples == 0) {
                firstBlockRanges = decoder.ranges
                if (name == "long") releaseAudio()
            }
            peakRss = maxOf(peakRss, audioRssKb())
            verifyAudio(bytes.size % 4 == 0 && bytes.size <= ASR_SAMPLE_RATE * 4) { "$name PCM bytes=" + bytes.size }
            bytes.usePinned {
                val values = it.addressOf(0).reinterpret<FloatVar>()
                var peak = 0f
                repeat(bytes.size / 4) { index ->
                    val value = values[index]
                    verifyAudio(value in -1f..1f) { "$name PCM sample=$value" }
                    peak = maxOf(peak, abs(value))
                    if (previous <= 0f && value > 0f) crossings++
                    // AAC 起始窗和近零处的量化噪声会反复过零。越过两侧阈值才算一个周期。
                    if (value < -0.05f) below = true
                    if (below && value > 0.05f) {
                        cycles++
                        below = false
                    }
                    previous = value
                }
                // AAC 末帧可能在样本时长之后留下不足一秒的补齐数据。
                val inSignal = samples < ASR_SAMPLE_RATE * seconds
                verifyAudio(peak.toDouble() == decoder.peak && (!inSignal || peak in 0.32f..0.51f)) {
                    "$name peak=$peak expected=" + decoder.peak + " block=" + decoder.blocks
                }
            }
            samples += bytes.size / 4
        }
        verifyAudio(abs(samples - ASR_SAMPLE_RATE * seconds) < 1024) { "$name samples=$samples" }
        verifyAudio(abs(cycles - 375 * seconds) < seconds * 2) { "$name cycles=$cycles crossings=$crossings" }
        verifyAudio(decoder.maxInFlight in 1..2 && peakRss > 0u) { "$name rss=$peakRss inflight=" + decoder.maxInFlight }
        verifyAudio(decoder.ranges == if (name == "long") 3 else 1) {
            "$name first_ranges=$firstBlockRanges ranges=" + decoder.ranges
        }
        listOf(
            "samples=$samples", "blocks=" + decoder.blocks, "inflight=" + decoder.maxInFlight,
            "peak_kb=$peakRss", "ranges=" + decoder.ranges, "first_ranges=$firstBlockRanges",
            "cycles=$cycles", "crossings=$crossings"
        ).joinToString(" ") { name + "_" + it }
    }
}

internal suspend fun replayAudio(): String = measureAudio("short", 8) + " " + measureAudio("long", 240)
