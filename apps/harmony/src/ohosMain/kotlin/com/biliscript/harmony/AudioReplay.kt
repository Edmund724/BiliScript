@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.biliscript.harmony

import kotlinx.cinterop.*
import platform.PerformanceAnalysisKit.HiDebug.HiDebug_NativeMemInfo
import platform.PerformanceAnalysisKit.HiDebug.OH_HiDebug_GetAppNativeMemInfo
import kotlin.math.abs

private fun audioRssKb(): UInt = memScoped {
    val info = alloc<HiDebug_NativeMemInfo>()
    OH_HiDebug_GetAppNativeMemInfo(info.ptr)
    info.rss
}

private suspend fun measureAudio(name: String, seconds: Int): String {
    val origin = "https://audio.bilivideo.com"
    val routes = mapOf(origin to "http://127.0.0.1:19284")
    return HarmonyAudioDecoder(routes).use { decoder ->
        var peakRss = audioRssKb()
        decoder.open(listOf("$origin/$name.m4a"))
        var samples = 0
        var crossings = 0
        var previous = 0f
        var firstBlockRanges = 0
        while (true) {
            val bytes = decoder.read()
            if (bytes.isEmpty()) break
            if (samples == 0) firstBlockRanges = decoder.ranges
            peakRss = maxOf(peakRss, audioRssKb())
            check(bytes.size % 4 == 0 && bytes.size <= ASR_SAMPLE_RATE * 4)
            bytes.usePinned {
                val values = it.addressOf(0).reinterpret<FloatVar>()
                var peak = 0f
                repeat(bytes.size / 4) { index ->
                    val value = values[index]
                    check(value in -1f..1f)
                    peak = maxOf(peak, abs(value))
                    if (previous <= 0f && value > 0f) crossings++
                    previous = value
                }
                check(peak.toDouble() == decoder.peak && peak in 0.32f..0.51f) { "声道混合异常 $peak" }
            }
            samples += bytes.size / 4
        }
        check(abs(samples - ASR_SAMPLE_RATE * seconds) < 1024) { "16 kHz 采样数不符 $samples" }
        check(abs(crossings - 375 * seconds) < seconds * 2) { "采样频率异常 $crossings" }
        check(decoder.maxInFlight in 1..2 && peakRss > 0u)
        if (name == "long") check(firstBlockRanges < decoder.ranges) { "没有渐进读取音轨" }
        listOf(
            "samples=$samples", "blocks=" + decoder.blocks, "inflight=" + decoder.maxInFlight,
            "peak_kb=$peakRss", "ranges=" + decoder.ranges, "first_ranges=$firstBlockRanges"
        ).joinToString(" ") { name + "_" + it }
    }
}

internal suspend fun replayAudio(): String = measureAudio("short", 8) + " " + measureAudio("long", 240)
