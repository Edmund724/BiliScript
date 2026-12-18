package com.biliscript.android

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import okhttp3.Call
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okio.Buffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.IOException
import java.net.Proxy

@RunWith(AndroidJUnit4::class)
class HttpPortTest {
    private fun exercise(
        respond: Request.() -> Response,
        verify: suspend (CoreRuntime, List<Call>) -> Unit
    ) = runBlocking {
        val calls = mutableListOf<Call>()
        val client = OkHttpClient.Builder().proxy(Proxy.NO_PROXY).addInterceptor {
            calls += it.call()
            it.request().respond()
        }.build()
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        NativeHttp(client).use { http ->
            val runtime = CoreRuntime(context) { http.bind(this) }
            try {
                verify(runtime, calls)
            } finally {
                runtime.close()
            }
        }
    }

    @Test
    fun binaryPayloadStreamsInBoundedChunksAndPreservesUnsignedBytes() = exercise({
        val buffer = Buffer()
        body!!.writeTo(buffer)
        reply(200, buffer.readByteArray(), "Content-Type", "application/octet-stream")
    }) { runtime, _ ->
        val result = runtime.evaluate("""
            (async () => {
                const body = new Uint8Array(32769).fill(255);
                body[32768] = 128;
                const response = await biliscriptCore.http.request({
                    url: "https://service.test/", method: "POST", body
                });
                const reader = response.stream[Symbol.asyncIterator]();
                const first = await reader.next();
                await reader.return();
                const copy = await biliscriptCore.http.request({
                    url: "https://service.test/", method: "POST", body
                });
                const bytes = await copy.bytes();
                return JSON.stringify([
                    response.ok, response.headers["content-type"], first.value instanceof Uint8Array,
                    first.value.length < body.length, first.value[0],
                    bytes.length, bytes[32768]
                ]);
            })()
        """)
        assertEquals("""[true,"application/octet-stream",true,true,255,32769,128]""", result)
    }

    @Test
    fun cancelledAndAbortedReadersReleaseNativeCalls() = exercise({
        reply(200, ByteArray(32769))
    }) { runtime, calls ->
        val result = runtime.evaluate("""
            (async () => {
                const url = "https://service.test/";
                const manual = await biliscriptCore.http.request({ url });
                await manual.cancel();
                const controller = new AbortController();
                const response = await biliscriptCore.http.request({ url, signal: controller.signal });
                const reader = response.stream[Symbol.asyncIterator]();
                await reader.next();
                controller.abort("stopped");
                return reader.next().then(() => "unexpected", error => String(error));
            })()
        """)
        assertEquals("stopped", result)
        assertTrue(calls[0].isCanceled())
        assertTrue(calls[1].isCanceled())
    }

    @Test
    fun networkErrorsExcludeQueryAndHeaderValues() = exercise({
        throw IOException("$url ${header("Authorization")}")
    }) { runtime, _ ->
        val safe = runtime.evaluate("""
            biliscriptCore.http.request({
                url: "https://service.test/?key=private-query",
                headers: { Authorization: "private-header" }
            }).then(() => "unexpected", error => String(!String(error).includes("private-")))
        """)
        assertEquals("true", safe)
    }
}
