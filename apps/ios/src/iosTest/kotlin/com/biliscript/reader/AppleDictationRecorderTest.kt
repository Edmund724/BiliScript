@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.biliscript.reader

import kotlinx.cinterop.*
import platform.AVFAudio.AVAudioFormat
import platform.AVFAudio.AVAudioPCMBuffer
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class AppleDictationRecorderTest {
    private fun signal(format: AVAudioFormat, frames: Int): AVAudioPCMBuffer {
        val buffer = AVAudioPCMBuffer(format, frames.toUInt())
        buffer.frameLength = frames.toUInt()
        val data = checkNotNull(buffer.floatChannelData)
        for (channel in 0 until format.channelCount.toInt()) {
            val samples = checkNotNull(data[channel])
            for (index in 0 until frames) samples[index] = if (index < frames / 2) 0.25f else -0.25f
        }
        return buffer
    }

    private fun ByteArray.pcm16(frame: Int): Int =
        (get(frame * 2).toInt() and 255) or (get(frame * 2 + 1).toInt() shl 8)

    @Test
    fun resamplesStereoAndStopsAtTheServiceLimit() {
        val input = AVAudioFormat(standardFormatWithSampleRate = 48_000.0, channels = 2u)
        val capture = DictationPcm(input, maxSeconds = 1)
        val peak = capture.append(signal(input, 60_000))
        val recording = capture.finish(atLimit = false)
        assertTrue(peak in 0.1f..1f)
        assertEquals(1, capture.seconds)
        assertTrue(recording.atLimit)
        assertEquals(32_000, recording.pcm.size)
        assertTrue(recording.pcm.pcm16(4000) > 0)
        assertTrue(recording.pcm.pcm16(14000) < 0)
    }

    @Test
    fun releaseFlushesAnIncompleteFrameWithoutPaddingOrDuplicatingIt() {
        val input = AVAudioFormat(standardFormatWithSampleRate = 16_000.0, channels = 1u)
        val capture = DictationPcm(input, maxSeconds = 2)
        capture.append(signal(input, 1024))
        capture.append(signal(input, 315))
        val recording = capture.finish(atLimit = false)
        assertFalse(recording.atLimit)
        assertEquals((1024 + 315) * 2, recording.pcm.size)
        assertTrue(recording.pcm.pcm16(900) < 0)
        assertTrue(recording.pcm.pcm16(1040) > 0)
        assertTrue(recording.pcm.pcm16(1300) < 0)
    }
}
