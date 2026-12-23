package com.biliscript.android

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.dokar.quickjs.binding.function
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.ByteArrayOutputStream
import java.net.Proxy
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.file.Files
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.sin

@OptIn(ExperimentalUnsignedTypes::class)
@RunWith(AndroidJUnit4::class)
class NativeAudioTest {
    private class Capture {
        val requests = Collections.synchronizedList(mutableListOf<Request>())
        val sizes = mutableListOf<Int>()
        val pcm = ByteArrayOutputStream()

        // 取中间两秒跨过窗口边界，避开编码器延迟与尾部停顿。
        fun amplitude(hz: Int): Double {
            val samples = ByteBuffer.wrap(pcm.toByteArray()).order(ByteOrder.LITTLE_ENDIAN).asFloatBuffer()
            var real = 0.0
            var imaginary = 0.0
            for (frame in 8_000 until 40_000) {
                val angle = 2 * PI * hz * frame / 16_000
                real += samples[frame] * cos(angle)
                imaginary += samples[frame] * sin(angle)
            }
            return hypot(real, imaginary) / 16_000
        }

        fun checkSpectrum() {
            val signalTolerance = 800.0 / 32_768
            val aliasTolerance = 64.0 / 32_768
            assertEquals(0.2, amplitude(1000), signalTolerance)
            assertEquals(0.2, amplitude(2000), signalTolerance)
            assertEquals(0.0, amplitude(4000), aliasTolerance)
        }
    }

    private fun exercise(
        respond: Request.() -> Response,
        verify: suspend (CoreRuntime, Capture) -> Unit
    ) = runBlocking {
        val capture = Capture()
        val client = OkHttpClient.Builder().proxy(Proxy.NO_PROXY).addInterceptor {
            capture.requests += it.request()
            it.request().respond()
        }.build()
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val dir = Files.createTempDirectory(context.cacheDir.toPath(), "audio").toFile()
        NativeHttp(client).use { http ->
            NativeAudio(dir, http).use { audio ->
                val runtime = CoreRuntime(context) {
                    audio.bind(this)
                    function("__capture") {
                        val bytes = (it.single() as UByteArray).asByteArray()
                        capture.sizes += bytes.size
                        capture.pcm.write(bytes)
                    }
                }
                try {
                    verify(runtime, capture)
                } finally {
                    runtime.close()
                }
            }
        }
        assertTrue("音轨缓存目录应为空", dir.delete())
    }

    private suspend fun CoreRuntime.decode(vararg urls: String) = evaluate("""
        (async () => {
            try {
                await __audioOpen(JSON.stringify(${JSONArray(urls.toList())}));
                for (;;) {
                    await __audioRead();
                    const pcm = __audioTake();
                    if (!(pcm instanceof Uint8Array)) throw new Error("PCM 类型错误");
                    __capture(pcm);
                    if (!pcm.length) return "done";
                }
            } finally {
                __audioClose();
            }
        })()
    """)

    private fun Request.mediaPage(bytes: ByteArray, truncate: Boolean = false): Response {
        val range = checkNotNull(header("Range"))
        val (start, end) = requireNotNull(Regex("""bytes=(\d+)-(\d+)""").matchEntire(range)).destructured
        val first = start.toInt()
        val last = minOf(bytes.lastIndex, end.toInt())
        val page = bytes.copyOfRange(first, if (truncate) last else last + 1)
        return reply(206, page, "Content-Range", "bytes $first-$last/${bytes.size}")
    }

    @Test
    fun firstPcmArrivesBeforeTheEntireTrackIsFetched() {
        val bytes = aacFixture(seconds = 600)
        val served = AtomicLong()
        exercise({
            mediaPage(bytes).also { served.addAndGet(checkNotNull(it.body).contentLength()) }
        }) { runtime, _ ->
            val size = runtime.evaluate("""
                (async () => {
                    try {
                        await __audioOpen(JSON.stringify(["https://upos-a.bilivideo.com/audio.m4s"]));
                        await __audioRead();
                        return String(__audioTake().byteLength);
                    } finally {
                        __audioClose();
                    }
                })()
            """)
            assertEquals("256000", size)
            assertTrue("首秒 PCM 前已请求 ${served.get()} / ${bytes.size} 字节", served.get() in 1L until bytes.size.toLong())
        }
    }

    @Test
    fun prefetchesTheNextRangePageAfterTheFirstBlock() {
        val bytes = aacFixture(seconds = 600)
        val prefetchStarted = CountDownLatch(1)
        exercise({
            if (checkNotNull(header("Range")).startsWith("bytes=1048576-")) prefetchStarted.countDown()
            mediaPage(bytes)
        }) { runtime, _ ->
            val size = runtime.evaluate("""
                (async () => {
                    try {
                        await __audioOpen(JSON.stringify(["https://upos-a.bilivideo.com/audio.m4s"]));
                        await __audioRead();
                        return String(__audioTake().byteLength);
                    } finally {
                        __audioClose();
                    }
                })()
            """)
            assertEquals("256000", size)
            assertTrue("首块解码后未预取下一页", prefetchStarted.await(5, TimeUnit.SECONDS))
        }
    }

    @Test
    fun rejectsTruncatedMediaInsteadOfReportingSuccessfulEndOfStream() {
        val bytes = aacFixture(seconds = 90)
        exercise({
            mediaPage(bytes, truncate = !checkNotNull(header("Range")).startsWith("bytes=0-"))
        }) { runtime, capture ->
            val attempt = runCatching { runtime.decode("https://upos-a.bilivideo.com/audio.m4s?private-query") }
            assertTrue(attempt.isFailure)
            assertFalse(attempt.exceptionOrNull().toString().contains("private-query"))
            assertTrue(capture.requests.size > 1)
        }
    }

    private fun Request.redirectFixture(): Response =
        when (url.encodedPath) {
            "/offset" -> aacFixture().let { reply(206, it, "Content-Range", "bytes 1-${it.size}/${it.size + 1}") }
            "/redirect" -> reply(302, headers = arrayOf("Location", "https://b.akamaized.net/audio.m4s"))
            else -> mediaPage(aacFixture())
        }

    @Test
    fun rejectsWrongRangesAndPreservesTheRangeAcrossCdnRedirects() = exercise({ redirectFixture() }) { runtime, capture ->
        val result = runtime.decode("https://upos-a.bilivideo.com/offset", "https://upos-a.bilivideo.com/redirect")
        assertEquals("done", result)
        assertEquals(listOf("/offset", "/redirect", "/audio.m4s"), capture.requests.map { it.url.encodedPath })
        assertTrue(capture.requests.all { it.header("Accept-Encoding") == "identity" })
        assertEquals(1, capture.requests.map { it.header("Range") }.distinct().size)
        capture.checkSpectrum()
    }

    @Test
    fun resamples44100HzStereoWithNoPerPacketRoundingOrAliasing() = exercise({
        reply(200, aacFixture(44_100))
    }) { runtime, capture ->
        assertEquals("done", runtime.decode("https://upos-a.bilivideo.com/audio.m4s"))
        assertEquals(listOf(205_080, 0), capture.sizes)
        capture.checkSpectrum()
    }

    @Test
    fun retriesDeniedAndTruncatedSourcesBeforeDecoding48000HzStereo() = exercise({
        when (url.encodedPath) {
            "/denied" -> reply(403)
            "/short" -> reply(200, byteArrayOf(1, 2), "Content-Length", "65536")
            "/edge" -> reply(302, headers = arrayOf("Location", "https://a.mcdn.bilivideo.cn/peer"))
            "/redirect" -> reply(302, headers = arrayOf("Location", "https://b.akamaized.net/audio.m4s"))
            else -> reply(200, aacFixture())
        }
    }) { runtime, capture ->
        val result = runtime.decode(
            "https://upos-a.bilivideo.com/denied",
            "https://upos-b.bilivideo.cn/short",
            "https://upos-c.bilivideo.com/edge",
            "https://upos-d.bilivideo.com/redirect"
        )
        assertEquals("done", result)
        assertEquals(listOf("/denied", "/short", "/edge", "/redirect", "/audio.m4s"),
            capture.requests.map { it.url.encodedPath })
        assertTrue(capture.requests.all { it.header("Referer") == BILI_REFERER })
        assertTrue(capture.requests.all { it.header("User-Agent") == BILI_USER_AGENT })
        assertTrue(capture.requests.all { it.header("Origin") == BILI_ORIGIN })
        assertTrue(capture.requests.all { it.header("Cookie") == null })
        assertEquals(listOf(204_800, 0), capture.sizes)
        capture.checkSpectrum()
    }

    @Test
    fun rejectsUntrustedSourcesAndRedirectsWithoutDisclosingSignedUrls() = exercise({
        reply(302, headers = arrayOf("Location", "https://bilivideo.com.example.org/?private-redirect"))
    }) { runtime, capture ->
        val error = runtime.evaluate("""
            __audioOpen(JSON.stringify([
                "https://bilivideo.com.example.org/?private-host",
                "http://a.bilivideo.com/",
                "https://a.bilivideo.com:8443/",
                "https://name@a.bilivideo.com/",
                "https://a.bilivideo.com/?private-first"
            ])).then(() => "unexpected", e => String(e))
        """)
        assertTrue(error.contains("音轨"))
        assertFalse(error.contains("private-"))
        assertEquals(listOf("a.bilivideo.com"), capture.requests.map { it.url.host })
    }
}
