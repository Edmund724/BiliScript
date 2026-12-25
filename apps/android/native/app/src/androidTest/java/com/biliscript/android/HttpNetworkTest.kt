package com.biliscript.android

import androidx.test.ext.junit.runners.AndroidJUnit4
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.runBlocking
import okhttp3.Call
import okhttp3.Dns
import okhttp3.EventListener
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
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.IOException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.ServerSocket
import java.net.UnknownHostException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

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
    fun publicReadsAndRedirectsDoNotUseAccountAndWritesAreBlocked() {
        val requests = mutableListOf<Request>()
        val client = OkHttpClient.Builder().proxy(Proxy.NO_PROXY).addInterceptor {
            val request = it.request()
            requests += request
            when (request.url.encodedPath) {
                "/x/frontend/finger/spi" -> request.reply(200, """{"code":0,"data":{"b_3":"anon3","b_4":"anon4"}}""".toByteArray())
                "/x/web-interface/view" -> request.reply(302, headers = arrayOf("Location", "/x/player/v2"))
                else -> request.reply(200, """{"code":0}""".toByteArray())
            }
        }.build()
        val network = HttpNetwork(client, authCookies = {
            mapOf("SESSDATA" to "fixture", "bili_jct" to "write", "buvid3" to "account3", "buvid4" to "account4")
        })
        fun read(path: String, method: String = "GET") = HttpExchange().use {
            it.open(network, JSONObject().put("url", "https://api.bilibili.com$path")
                .put("method", method).put("credentials", "include"), null)
        }
        read("/x/web-interface/view")
        assertFalse(requests.any { it.header("Cookie").orEmpty().contains("SESSDATA") })
        read("/x/player/wbi/v2")
        val cookie = requests.last().header("Cookie").orEmpty()
        assertTrue(cookie.contains("SESSDATA=fixture"))
        assertFalse(cookie.contains("bili_jct"))
        assertTrue(runCatching { read("/x/web-interface/archive/like", "POST") }.isFailure)
        assertFalse(requests.any { it.method == "POST" })
    }

    @Test
    fun riskCodeStopsFallbackAndHistoryEvenWhenHttpSucceeded() {
        val server = ScriptedServer({ reply(200, """{"code":-352}""".toByteArray()) })
        val initial = runCatching { server.request("https://api.bilibili.com/x/player/wbi/v2") }
        assertEquals(BILI_RISK_MESSAGE, initial.exceptionOrNull()?.message)
        val fallback = runCatching { server.request("https://api.bilibili.com/x/player/v2") }
        val history = runCatching { server.request("https://api.bilibili.com/x/web-interface/history/cursor") }
        assertTrue(fallback.exceptionOrNull()?.message.orEmpty().contains("风控"))
        assertTrue(history.isFailure)
        assertEquals(1, server.requests.size)
    }

    @Test
    fun riskInterruptsStreamingReadsAndRequiresExplicitResume() {
        val requests = BiliRequests()
        val server = ScriptedServer(
            { reply(200, ByteArray(2 * 1024 * 1024)) },
            { reply(429) },
            { reply(200) }
        )
        val network = HttpNetwork(server.client, requests = requests)
        fun options(path: String) = JSONObject().put("url", "https://api.bilibili.com$path")
        val video = options("/x/web-interface/view")
        HttpExchange().use { stream ->
            stream.open(network, options("/x/v2/dm/web/seg.so"), null)
            val refusal = runCatching { HttpExchange().use { it.open(network, video, null) } }
            assertEquals(BILI_RISK_MESSAGE, refusal.exceptionOrNull()?.message)
            assertTrue(requests.notice.value)
            assertTrue(runCatching { stream.read() }.isFailure)
        }
        requests.dismiss()
        assertTrue(runCatching { HttpExchange().use { it.open(network, video, null) } }.isFailure)
        assertEquals(2, server.requests.size)
        requests.resume()
        val head = HttpExchange().use { it.open(network, video, null) }
        assertEquals(200, JSONObject(head).getInt("status"))
    }

    @Test
    fun signedSubtitleListsReuseResultsOnlyWithinTheCurrentSession() {
        val calls = mutableListOf<String>()
        val client = OkHttpClient.Builder().proxy(Proxy.NO_PROXY).addInterceptor {
            val request = it.request()
            calls += request.url.queryParameter("wts").orEmpty()
            request.reply(200, """{"code":0,"data":{"cid":7}}""".toByteArray())
        }.build()
        var session = "one"
        val network = HttpNetwork(client, authCookies = {
            mapOf("SESSDATA" to session, "buvid3" to "a", "buvid4" to "b")
        })
        fun read(stamp: Int) = HttpExchange().use {
            val url = "https://api.bilibili.com/x/player/wbi/v2?cid=7&wts=$stamp&w_rid=s$stamp"
            it.open(network, JSONObject().put("url", url).put("credentials", "include"), null)
            JSONObject(String(it.read()!!)).getJSONObject("data").getInt("cid")
        }
        assertEquals(7, read(1))
        assertEquals(7, read(2))
        session = "two"
        assertEquals(7, read(3))
        assertEquals(listOf("1", "3"), calls)
    }

    @Test
    fun parallelReadsShareIdenticalResultsAndLimitActiveApiCalls() = runBlocking {
        val active = AtomicInteger()
        val peak = AtomicInteger()
        val total = AtomicInteger()
        val firstBatch = CountDownLatch(3)
        val client = OkHttpClient.Builder().proxy(Proxy.NO_PROXY).addInterceptor {
            total.incrementAndGet()
            peak.accumulateAndGet(active.incrementAndGet(), ::maxOf)
            firstBatch.countDown()
            check(firstBatch.await(5, TimeUnit.SECONDS))
            active.decrementAndGet()
            it.request().reply(200, """{"code":0,"data":{"title":"视频"}}""".toByteArray())
        }.build()
        val network = HttpNetwork(client)
        fun read(id: Int) = async(Dispatchers.IO) {
            HttpExchange().use {
                val url = "https://api.bilibili.com/x/web-interface/view?aid=$id"
                it.open(network, JSONObject().put("url", url), null)
                JSONObject(String(it.read()!!)).getJSONObject("data").getString("title")
            }
        }
        val titles = awaitAll(read(1), read(1), read(2), read(3), read(4), read(5))
        assertEquals(listOf("视频", "视频", "视频", "视频", "视频", "视频"), titles)
        assertEquals(5, total.get())
        assertEquals(3, peak.get())
    }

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
    fun dualStackRequestAttemptsIpv4First() {
        val ipv4 = InetAddress.getByName("127.0.0.1")
        val ipv6 = InetAddress.getByName("::1")
        val first = AtomicReference<InetAddress>()
        val client = OkHttpClient.Builder()
            .proxy(Proxy.NO_PROXY)
            .dns { listOf(ipv6, ipv4) }
            .eventListener(object : EventListener() {
                override fun connectStart(call: Call, inetSocketAddress: InetSocketAddress, proxy: Proxy) {
                    first.compareAndSet(null, inetSocketAddress.address)
                    call.cancel()
                }
            }).build()
        ServerSocket(0, 1, ipv4).use { server ->
            val options = JSONObject().put("url", "https://dual.invalid:${server.localPort}/").put("timeoutMs", 3000)
            HttpExchange().use { exchange ->
                assertThrows(IOException::class.java) { exchange.open(HttpNetwork(client), options, null) }
            }
        }
        assertEquals(ipv4, first.get())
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
        assertEquals(BILI_RISK_MESSAGE, runCatching { proxied.request("https://bili2233.cn/link") }.exceptionOrNull()?.message)
        assertEquals(1, proxied.requests.size)
        assertEquals(412, proxied.request("https://api.bilibili.com.example.org/").getInt("status"))
        assertEquals(2, proxied.requests.size)
        assertNull(proxied.requests.last().header("Cookie"))
        assertNull(proxied.requests.last().header("Referer"))
        assertNull(proxied.requests.last().header("Origin"))
        assertNull(proxied.requests.last().header("User-Agent"))
        val direct = ScriptedServer({ reply(412) })
        assertEquals(BILI_RISK_MESSAGE, runCatching { direct.request("https://api.bilibili.com/") }.exceptionOrNull()?.message)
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
        network.prepareRequest(JSONObject().put("url", "https://api.bilibili.com/x/web-interface/view").put("credentials", "include"))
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
