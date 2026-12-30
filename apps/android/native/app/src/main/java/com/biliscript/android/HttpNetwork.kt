package com.biliscript.android

import android.os.Build
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.Call
import okhttp3.CookieJar
import okhttp3.Dns
import okhttp3.EventListener
import okhttp3.Headers
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONObject
import java.io.IOException
import java.net.Inet4Address
import java.net.Inet6Address
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLException

internal val sharedHttpClient by lazy { OkHttpClient() }

internal class Ipv4FirstDns(private val delegate: Dns) : Dns {
    override fun lookup(hostname: String) =
        delegate.lookup(hostname).sortedBy { it !is Inet4Address }
}

// OkHttp 5 默认在 DNS 排序后重新交错双栈地址，并优先尝试 IPv6。
internal fun OkHttpClient.newIpv4FirstBuilder() = newBuilder()
    .dns(Ipv4FirstDns(dns))
    .fastFallback(false)

// Android 17 的局域网限制通常表现为 TCP 建连超时。只看实际直连地址，排除代理和读超时。
internal class LocalConnection : EventListener() {
    private var timeout: IOException? = null
    private var connecting = false

    override fun connectStart(call: Call, inetSocketAddress: InetSocketAddress, proxy: Proxy) {
        connecting = true
    }

    override fun secureConnectStart(call: Call) {
        connecting = false
    }

    override fun connectFailed(
        call: Call, inetSocketAddress: InetSocketAddress, proxy: Proxy, protocol: Protocol?, ioe: IOException
    ) {
        val address = inetSocketAddress.address ?: return
        if (!connecting || proxy.type() != Proxy.Type.DIRECT || ioe !is SocketTimeoutException) return
        val uniqueLocal = address is Inet6Address && (address.address[0].toInt() and 0xfe) == 0xfc
        if (address.isSiteLocalAddress || address.isLinkLocalAddress || uniqueLocal) timeout = ioe
    }

    fun restricted(request: Request, error: IOException): Boolean =
        Build.VERSION.SDK_INT >= 37 && (error === timeout ||
            error is UnknownHostException && request.url.host.trimEnd('.').endsWith(".local"))
}

internal const val BILI_USER_AGENT =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36"
internal const val BILI_REFERER = "https://www.bilibili.com/"
internal const val BILI_ORIGIN = "https://www.bilibili.com"

private val strippedHeaders = setOf(
    "cookie", "cookie2", "referer", "host", "proxy-authorization", "content-length", "transfer-encoding"
)
private val redirects = setOf(301, 302, 303, 307, 308)
private val publicReads = setOf("GET", "HEAD")
private val bcutWrites = setOf(
    "/x/bcut/rubick-interface/resource/create",
    "/x/bcut/rubick-interface/resource/create/complete",
    "/x/bcut/rubick-interface/task"
)
private val shortLinks = setOf("b23.tv", "bili2233.cn")

internal fun HttpUrl.belongsTo(domain: String) =
    isHttps && port == 443 && (host == domain || host.endsWith(".$domain"))

private fun HttpUrl.isBiliSite() = belongsTo("bilibili.com") || belongsTo("hdslb.com")

internal fun HttpUrl.isMediaCdn() =
    belongsTo("bilivideo.com") || belongsTo("akamaized.net") ||
        (belongsTo("bilivideo.cn") && !belongsTo("mcdn.bilivideo.cn"))

private fun HttpUrl.isShortLink() = isHttps && port == 443 && host in shortLinks

internal fun HttpUrl.isBiliRoute() = isBiliSite() || isShortLink()

private fun HttpUrl.requireHttps(): HttpUrl {
    require(isHttps && username.isEmpty() && password.isEmpty())
    return this
}

private fun initialRequest(options: JSONObject, bytes: ByteArray?): Request {
    val method = options.optString("method", "GET")
    val body = bytes ?: when (method) {
        "POST", "PUT", "PATCH" -> ByteArray(0)
        else -> null
    }
    val request = Request.Builder()
        .url(options.getString("url").toHttpUrl().requireHttps())
        .method(method, body?.toRequestBody())
    options.optJSONObject("headers")?.let { headers ->
        for (name in headers.keys()) {
            if (name.lowercase() !in strippedHeaders) request.header(name, headers.getString(name))
        }
    }
    return request.build()
}

private fun Request.redirect(status: Int, location: String): Request {
    val next = requireNotNull(url.resolve(location)).requireHttps()
    val crossOrigin = url.host != next.host || url.port != next.port
    val toGet = (status == 303 && method != "HEAD") || (status in 301..302 && method == "POST")
    require(!crossOrigin || method in publicReads || toGet)
    val builder = newBuilder().url(next)
    if (crossOrigin) builder.headers(Headers.Builder().build())
    if (toGet) builder.method("GET", null).removeHeader("Content-Type").removeHeader("Content-Encoding")
    return builder.build()
}

private fun safeReferrer(value: String): String {
    val source = value.toHttpUrlOrNull()?.takeIf {
        it.belongsTo("bilibili.com") && it.username.isEmpty() && it.password.isEmpty()
    } ?: return BILI_REFERER
    return source.newBuilder().query(null).fragment(null).build().toString()
}

internal class HttpNetwork(
    base: OkHttpClient,
    private val authCookies: (() -> Map<String, String>)? = null,
    private val beforeBiliRequest: (suspend () -> Unit)? = null,
    private val requests: BiliRequests = BiliRequests()
) {
    private val client = base.newIpv4FirstBuilder()
        .apply { interceptors().add(0, requests) }
        .eventListenerFactory { call ->
            base.eventListenerFactory.create(call).takeUnless { it === EventListener.NONE }
                ?: call.request().tag(LocalConnection::class.java) ?: EventListener.NONE
        }
        .cookieJar(CookieJar.NO_COOKIES)
        .followRedirects(false)
        .followSslRedirects(false)
        .build()
    private val direct = client.newBuilder().proxy(Proxy.NO_PROXY).build()
    private val longLivedClient = client.newBuilder()
        .readTimeout(120, TimeUnit.SECONDS)
        .writeTimeout(60, TimeUnit.SECONDS)
        .build()
    private val cookies = AnonymousCookies { authCookies?.invoke().orEmpty() }

    fun hasBiliSession() = authCookies?.invoke().orEmpty().isNotEmpty()

    internal suspend fun prepareRequest(options: JSONObject) {
        if (options.optString("credentials") != "include") return
        val url = options.optString("url").toHttpUrlOrNull() ?: return
        if (!url.isSessionRead(options.optString("method", "GET"))) return
        requests.checkAllowed()
        val hook = beforeBiliRequest ?: return
        val timeoutMs = options.optLong("timeoutMs")
        val capMs = if (timeoutMs > 0L) minOf(timeoutMs, 10_000L) else 10_000L
        try {
            withTimeoutOrNull(capMs) { hook() }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            // 请求前续期失败不阻断实际网络请求。
        }
    }

    fun open(exchange: HttpExchange, options: JSONObject, body: ByteArray?, mediaRange: LongRange? = null): Response {
        var request = initialRequest(options, body)
        val shortLinksOnly = options.optBoolean("shortLinksOnly")
        if (shortLinksOnly) require(request.url.isShortLink())
        val referrer = safeReferrer(options.optString("referrer"))
        var include = options.optString("credentials") == "include" && request.url.isBiliRoute()
        var hops = 0
        while (true) {
            val url = request.url
            if (mediaRange != null) require(url.isMediaCdn())
            if (url.isBiliRoute()) {
                requests.checkAllowed()
                val bcutUpload = hops == 0 && url.host == "member.bilibili.com" && url.encodedPath in bcutWrites &&
                    request.method == "POST" && !include && request.header("Authorization") == null
                require(request.method in publicReads || bcutUpload ||
                    (url.host == "index-translate.bilibili.com" && url.encodedPath == "/v1/chat/completions" &&
                        request.method == "POST" && !include))
            }
            val session = hops == 0 && include && url.isSessionRead(request.method)
            if (include && url.belongsTo("bilibili.com")) {
                cookies.initialize(session) { send(exchange, it) }
            }
            val outgoing = request.newBuilder().apply {
                if (mediaRange != null) {
                    val last = if (mediaRange.last == Long.MAX_VALUE) "" else mediaRange.last.toString()
                    header("Range", "bytes=${mediaRange.first}-$last")
                    header("Accept-Encoding", "identity")
                }
                // Respect caller-provided User-Agent/Origin (e.g. Index-Translate on *.bilibili.com).
                if ((mediaRange != null || url.isBiliRoute()) && request.header("User-Agent") == null) {
                    header("User-Agent", BILI_USER_AGENT)
                }
                if (mediaRange != null || url.isBiliSite()) {
                    header("Referer", referrer)
                    if ((mediaRange != null || url.host != "www.bilibili.com" || request.method !in publicReads) &&
                        request.header("Origin") == null
                    ) {
                        header("Origin", BILI_ORIGIN)
                    }
                    if (include) cookies.header(url, session)?.let { header("Cookie", it) }
                }
            }.build()
            val response = send(exchange, outgoing)
            if (include && !session && url.isBiliSite()) cookies.accept(url, response.headers)
            val location = response.header("Location")
            if (location == null || response.code !in redirects) return response
            if (options.optString("redirect") == "error") return response
            if (shortLinksOnly && url.resolve(location)?.isShortLink() != true) return response

            response.close()
            require(++hops <= 10)
            request = request.redirect(response.code, location)
            include = include && request.url.isBiliRoute()
        }
    }

    private fun send(exchange: HttpExchange, request: Request): Response {
        val publicBiliRead = request.url.isBiliRoute() && request.method in publicReads
        val activeClient = if (publicBiliRead) client else longLivedClient
        val eligible = publicBiliRead && request.header("Authorization") == null
        if (!eligible) return exchange.execute(activeClient, request)
        val proxy = activeClient.proxy ?: activeClient.proxySelector.select(request.url.toUri()).firstOrNull()
        if (proxy == null || proxy.type() == Proxy.Type.DIRECT) return exchange.execute(direct, request)

        val proxied = activeClient.newBuilder().proxy(proxy).build()
        return try {
            exchange.execute(proxied, request)
        } catch (e: IOException) {
            if (e is SSLException || e is HttpFailure || requests.paused || exchange.cancelled) throw e
            exchange.execute(direct, request)
        }
    }
}
