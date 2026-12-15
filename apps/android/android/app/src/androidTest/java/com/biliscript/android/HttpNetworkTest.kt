package com.biliscript.android

import androidx.test.ext.junit.runners.AndroidJUnit4
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.runBlocking
import okhttp3.Dns
import okhttp3.Headers.Companion.headersOf
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.UnknownHostException

internal fun Request.reply(
    status: Int,
    body: ByteArray = ByteArray(0),
    vararg headers: String
): Response = Response.Builder().request(this).code(status)
    .protocol(Protocol.HTTP_1_1).message("test").headers(headersOf(*headers))
    .body(body.toResponseBody()).build()

private class ScriptedServer(
    vararg replies: Request.() -> Response,
    proxy: Proxy = Proxy.NO_PROXY
) {
    private val queue = ArrayDeque(replies.toList())
    val requests = mutableListOf<Request>()
    val client = OkHttpClient.Builder().proxy(proxy).addInterceptor {
        val request = it.request()
        requests += request
        queue.removeFirst().invoke(request)
    }.build()
    private val network = HttpNetwork(client)

    fun request(url: String, credentials: String = "omit"): JSONObject = HttpExchange().use {
        val options = JSONObject()
            .put("url", url)
            .put("credentials", credentials)
            .put("referrer", "https://www.bilibili.com/video/BVexample?private=1#fragment")
            .put("headers", JSONObject().put("CoOkIe", "unsafe=fixture").put("Referer", "unsafe"))
        JSONObject(it.open(network, options, null))
    }
}

@RunWith(AndroidJUnit4::class)
class HttpNetworkTest {
    private val proxy = Proxy(Proxy.Type.HTTP, InetSocketAddress.createUnresolved("proxy.test", 8443))

    @Test
    fun ipv4FirstRetainsIpv6AndTheResolverOrderWithinEachFamily() {
        val ipv4 = InetAddress.getByName("192.0.2.1")
        val ipv6 = InetAddress.getByName("2001:db8::1")
        val ipv6b = InetAddress.getByName("2001:db8::2")
        val answers = mapOf("v6.test" to listOf(ipv6, ipv6b), "dual.test" to listOf(ipv6, ipv4, ipv6b))
        val dns = Ipv4FirstDns(object : Dns {
            override fun lookup(hostname: String) = answers.getValue(hostname)
        })
        assertEquals(listOf(ipv4, ipv6, ipv6b), dns.lookup("dual.test"))
        assertEquals(listOf(ipv6, ipv6b), dns.lookup("v6.test"))
    }

    @Test
    fun proxyResolutionFailureTriesTheTargetDirectlyOnce() {
        val hosts = mutableListOf<String>()
        val client = OkHttpClient.Builder().proxy(proxy).dns(object : Dns {
            override fun lookup(hostname: String): List<InetAddress> {
                hosts += hostname
                throw UnknownHostException()
            }
        }).build()
        val error = runCatching {
            HttpExchange().use {
                it.open(HttpNetwork(client), JSONObject().put("url", "https://b23.tv/link"), null)
            }
        }.exceptionOrNull()
        assertTrue(error is UnknownHostException)
        assertEquals(listOf("proxy.test", "b23.tv"), hosts)
    }

    @Test
    fun http412StopsProxiedAndDirectRequestsWithoutRetry() {
        val proxied = ScriptedServer({ reply(412) }, { reply(412) }, proxy = proxy)
        assertEquals(412, proxied.request("https://bili2233.cn/link").getInt("status"))
        assertEquals(1, proxied.requests.size)
        assertEquals(412, proxied.request("https://api.bilibili.com.example.org/").getInt("status"))
        assertEquals(2, proxied.requests.size)
        assertNull(proxied.requests.last().header("Cookie"))
        assertNull(proxied.requests.last().header("Referer"))
        assertNull(proxied.requests.last().header("Origin"))
        assertNull(proxied.requests.last().header("User-Agent"))
        val direct = ScriptedServer({ reply(412) })
        assertEquals(412, direct.request("https://api.bilibili.com/").getInt("status"))
        assertEquals(1, direct.requests.size)
    }

    @Test
    fun anonymousCookiesFollowTheirScopeAndNeverReachShortLinksOrOtherOrigins() {
        val server = ScriptedServer(
            { reply(302, headers = arrayOf("Location", "https://www.bilibili.com/video/BVexample")) },
            { reply(200, """{"code":0,"data":{"b_3":"first","b_4":"second"}}""".toByteArray()) },
            {
                reply(302, headers = arrayOf(
                    "Location", "https://api.bilibili.com/data",
                    "Set-Cookie", "bili_ticket=fixture; Domain=bilibili.com; Secure; Path=/data",
                    "Set-Cookie", "login=ignored; Domain=bilibili.com"
                ))
            },
            { reply(302, headers = arrayOf("Location", "https://api.bilibili.com.example.org/")) },
            { reply(200, headers = arrayOf("Set-Cookie", "private=ignored")) },
            { reply(200) },
            { reply(200) }
        )
        val head = server.request("https://b23.tv/link", "include")
        assertEquals("https://api.bilibili.com.example.org/", head.getString("url"))
        assertFalse(head.getJSONObject("headers").has("set-cookie"))
        val (short, init, video, api, other) = server.requests
        assertNull(short.header("Cookie"))
        assertNull(short.header("Referer"))
        assertNull(short.header("Origin"))
        assertEquals(BILI_USER_AGENT, short.header("User-Agent"))
        assertEquals("/x/frontend/finger/spi", init.url.encodedPath)
        assertEquals(BILI_USER_AGENT, init.header("User-Agent"))
        assertEquals(BILI_REFERER, init.header("Referer"))
        assertEquals(BILI_ORIGIN, init.header("Origin"))
        assertEquals("buvid3=first; buvid4=second", video.header("Cookie"))
        assertEquals("https://www.bilibili.com/video/BVexample", video.header("Referer"))
        assertEquals(BILI_USER_AGENT, video.header("User-Agent"))
        assertNull(video.header("Origin"))
        assertEquals("buvid3=first; buvid4=second; bili_ticket=fixture", api.header("Cookie"))
        assertEquals(BILI_USER_AGENT, api.header("User-Agent"))
        assertEquals(BILI_ORIGIN, api.header("Origin"))
        assertNull(other.header("Cookie"))
        assertNull(other.header("Referer"))
        assertNull(other.header("Origin"))
        assertNull(other.header("User-Agent"))
        server.request("https://api.bilibili.com/data", "omit")
        assertNull(server.requests.last().header("Cookie"))
        assertEquals(BILI_USER_AGENT, server.requests.last().header("User-Agent"))
        assertEquals(BILI_ORIGIN, server.requests.last().header("Origin"))
        server.request("https://i.hdslb.com/media", "include")
        assertNull(server.requests.last().header("Cookie"))
        assertEquals("https://www.bilibili.com/video/BVexample", server.requests.last().header("Referer"))
        assertEquals(BILI_USER_AGENT, server.requests.last().header("User-Agent"))
        assertEquals(BILI_ORIGIN, server.requests.last().header("Origin"))
    }

    @Test
    fun explicitCallerUserAgentAndOriginOnBiliSubdomainArePreserved() {
        val captured = mutableListOf<Request>()
        val client = OkHttpClient.Builder().proxy(Proxy.NO_PROXY).addInterceptor {
            val req = it.request()
            captured += req
            req.reply(200)
        }.build()
        val network = HttpNetwork(client)
        HttpExchange().use {
            val options = JSONObject()
                .put("url", "https://index-translate.bilibili.com/v1/chat/completions")
                .put("method", "POST")
                .put(
                    "headers",
                    JSONObject()
                        .put("User-Agent", "Index-Translate-Client/1.0")
                        .put("Origin", "https://index-translate.bilibili.com")
                )
            it.open(network, options, ByteArray(0))
        }
        assertEquals(1, captured.size)
        assertEquals("Index-Translate-Client/1.0", captured.single().header("User-Agent"))
        assertEquals("https://index-translate.bilibili.com", captured.single().header("Origin"))
        assertNull(captured.single().header("Cookie"))
    }

    @Test
    fun downgradeStopsBeforeAnyPlaintextRequest() {
        val server = ScriptedServer({ reply(307, headers = arrayOf("Location", "http://api.bilibili.com/")) })
        assertTrue(runCatching { server.request("https://b23.tv/link") }.isFailure)
        assertEquals(1, server.requests.size)
    }

    @Test
    fun prepareRequestRunsBeforeBiliHookOnlyForIncludedBiliUrlsAndHonorsTimeout() = runBlocking {
        var hookCalls = 0
        val neverCompletes = CompletableDeferred<Unit>()
        val network = HttpNetwork(
            base = OkHttpClient.Builder().proxy(Proxy.NO_PROXY).build(),
            beforeBiliRequest = {
                hookCalls++
                neverCompletes.await()
            }
        )
        // Non-bilibili or credentials=omit must not invoke hook.
        network.prepareRequest(JSONObject().put("url", "https://api.bilibili.com/x/web-interface/nav").put("credentials", "omit"))
        network.prepareRequest(JSONObject().put("url", "https://example.org/data").put("credentials", "include"))
        assertEquals(0, hookCalls)

        // Included bilibili.com URL invokes hook and aborts cleanly on timeoutMs cap.
        network.prepareRequest(
            JSONObject()
                .put("url", "https://api.bilibili.com/x/web-interface/nav")
                .put("credentials", "include")
                .put("timeoutMs", 50L)
        )
        assertEquals(1, hookCalls)
    }
}
