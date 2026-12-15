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
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.sin

@OptIn(ExperimentalUnsignedTypes::class)
@RunWith(AndroidJUnit4::class)
class NativeAudioTest {
    private class Capture {
        val requests = mutableListOf<Request>()
        val sizes = mutableListOf<Int>()
        val pcm = ByteArrayOutputStream()

        // 取中间两秒跨过窗口边界，避开编码器延迟与尾部停顿。
        fun amplitude(hz: Int): Double {
            val samples = ByteBuffer.wrap(pcm.toByteArray()).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer()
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
            assertEquals(6553.6, amplitude(1000), 800.0)
            assertEquals(6553.6, amplitude(2000), 800.0)
            assertEquals(0.0, amplitude(4000), 64.0)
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

    @Test
    fun resamples44100HzStereoWithNoPerPacketRoundingOrAliasing() = exercise({
        reply(200, aacFixture(44_100))
    }) { runtime, capture ->
        assertEquals("done", runtime.decode("https://upos-a.bilivideo.com/audio.m4s"))
        assertEquals(listOf(32_000, 32_000, 32_000, 6_540, 0), capture.sizes)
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
        assertEquals(listOf(32_000, 32_000, 32_000, 6_400, 0), capture.sizes)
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
