package com.biliscript.reader

import com.biliscript.mobile.reader.formatNoSubtitleReason
import java.util.concurrent.Executors
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.junit.Assert.*
import org.junit.Test

class SubtitleOpeningTest {
    private suspend fun withVideo(
        blocked: String, verify: suspend (CoreReader, SubtitleUnavailable) -> Unit
    ) {
        var restored = false
        val source = Replay(::asset, fixture = { url, _ ->
            when {
                restored -> null
                "/x/player/" in url -> """{"code":0,"data":{$blocked"subtitle":{"subtitles":[]}}}"""
                "/x/v2/dm/" in url -> """{"code":0,"data":{"subtitle":{"subtitles":[]}}}"""
                else -> null
            }
        }) { yield() }
        Executors.newSingleThreadExecutor().asCoroutineDispatcher().use { dispatcher ->
            val reader = CoreReader(dispatcher, object : ReaderSource by source {}, ::installPlatform)
            try {
                val error = runCatching { reader.open() }.exceptionOrNull()
                require(error is SubtitleUnavailable)
                restored = true
                verify(reader, error)
                assertTrue(source.idle)
            } finally {
                reader.close()
            }
        }
    }

    @Test fun loginRequiredSurvivesTheAnonymousFallbackAndCanFetchTheSameVideoAgain() = runBlocking {
        withVideo(""""need_login_subtitle":true,""") { reader, unavailable ->
            assertEquals(formatNoSubtitleReason("bili-login-required"), unavailable.message)
            val clip = reader.clipKey
            val video = reader.open()
            assertEquals(clip, video.clipKey)
            assertTrue(video.tracks.first().cues.isNotEmpty())
        }
    }

    @Test fun supporterOnlyVideoDoesNotOfferTranscription() = runBlocking {
        withVideo(""""is_upower_exclusive":true,""") { _, unavailable ->
            assertEquals(formatNoSubtitleReason("upower-exclusive"), unavailable.message)
            assertFalse(unavailable.asrEligible)
        }
    }

    @Test fun missingPublicCaptionsRetainTheExplicitTranscriptionPath() = runBlocking {
        withVideo("") { _, unavailable ->
            assertTrue(unavailable.asrEligible)
        }
    }
}
