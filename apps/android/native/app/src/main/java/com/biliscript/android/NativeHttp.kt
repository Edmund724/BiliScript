package com.biliscript.android

import com.dokar.quickjs.QuickJs
import com.dokar.quickjs.binding.asyncFunction
import com.dokar.quickjs.binding.function
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.job
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import org.json.JSONObject
import java.io.Closeable
import java.io.IOException
import java.io.InterruptedIOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

internal class HttpFailure(message: String) : IOException(message)

internal fun localNetworkNotice(service: String) =
    "${service}连接失败。Android 17 及以上系统可能限制了局域网访问，请在平台设置中改用可信的公网 HTTPS 地址。"

internal class HttpExchange : Closeable {
    @Volatile var cancelled = false
        private set
    @Volatile private var call: Call? = null
    private var response: Response? = null
    private var deadline: Long? = null
    var localConnectionFailed = false
        private set

    fun open(network: HttpNetwork, options: JSONObject, body: ByteArray?): String {
        val timeout = options.optLong("timeoutMs")
        if (timeout > 0) deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeout)
        val result = network.open(this, options, body)
        synchronized(this) {
            if (cancelled) {
                result.close()
                throw IOException()
            }
            response = result
        }
        val headers = JSONObject()
        for (name in result.headers.names()) {
            val key = name.lowercase()
            if (key != "set-cookie" && key != "set-cookie2") {
                headers.put(key, result.headers(name).joinToString(", "))
            }
        }
        return JSONObject()
            .put("url", result.request.url.toString())
            .put("status", result.code)
            .put("headers", headers)
            .toString()
    }

    fun execute(client: OkHttpClient, request: Request): Response {
        val connection = LocalConnection()
        val next = client.newCall(request.newBuilder().tag(LocalConnection::class.java, connection).build())
        call = next
        if (cancelled) throw IOException()
        deadline?.let {
            if (it - System.nanoTime() <= 0L) throw InterruptedIOException()
            next.timeout().deadlineNanoTime(it)
        }
        return try {
            next.execute()
        } catch (e: IOException) {
            localConnectionFailed = !cancelled && connection.restricted(request, e)
            throw e
        }
    }

    @Synchronized
    fun read(): ByteArray? {
        val bytes = ByteArray(16 * 1024)
        val n = checkNotNull(response).body.byteStream().read(bytes)
        return when (n) {
            -1 -> {
                response?.close()
                response = null
                call = null
                null
            }
            bytes.size -> bytes
            else -> bytes.copyOf(n)
        }
    }

    fun cancelCall() {
        cancelled = true
        call?.cancel()
    }

    override fun close() {
        cancelCall()
        synchronized(this) {
            response?.close()
            response = null
        }
    }
}

@OptIn(ExperimentalUnsignedTypes::class)
internal class NativeHttp private constructor(private val network: HttpNetwork) : Closeable {
    constructor(
        client: OkHttpClient = sharedHttpClient,
        authCookies: (() -> Map<String, String>)? = null,
        beforeBiliRequest: (suspend () -> Unit)? = null,
        requests: BiliRequests = BiliRequests()
    ) : this(HttpNetwork(client, authCookies, beforeBiliRequest, requests))

    private val active = ConcurrentHashMap<String, HttpExchange>()
    private var nextId = 0L
    private var closed = false
    private val localConnectionFailed = AtomicBoolean()
    private var request: Job? = null

    // 每个端口一次只执行一个命令，调用方取消时中止该命令的所有请求。
    suspend fun <T> runSessionCommand(block: suspend () -> T): T {
        val caller = currentCoroutineContext()
        caller.ensureActive()
        val owner = Job(caller.job)
        request = owner
        try {
            return block()
        } finally {
            request = null
            owner.complete()
            caller.ensureActive()
        }
    }

    fun fork() = NativeHttp(network)

    fun failureMessage(service: String, fallback: String) =
        if (localConnectionFailed.get()) localNetworkNotice(service) else fallback

    fun openModel(exchange: HttpExchange, url: String): Response =
        network.open(exchange, JSONObject().put("url", url).put("redirect", "error"), null)

    fun openMedia(exchange: HttpExchange, url: String, range: LongRange): Response =
        network.open(exchange, JSONObject().put("url", url), null, mediaRange = range)

    data class RawResponse(val status: Int, val headers: Map<String, String>, val body: ByteArray)

    suspend fun requestRaw(
        url: String,
        method: String = "GET",
        headers: Map<String, String> = emptyMap(),
        credentials: String = "omit",
        redirect: String = "follow",
        timeoutMs: Long = 10_000L,
        readBody: Boolean = true,
        maxBytes: Int = 2 * 1024 * 1024
    ): RawResponse = withContext(Dispatchers.IO) {
        val options = JSONObject()
            .put("url", url)
            .put("method", method)
            .put("credentials", credentials)
            .put("redirect", redirect)
            .put("timeoutMs", timeoutMs)
        if (headers.isNotEmpty()) {
            val headerObj = JSONObject()
            for ((k, v) in headers) headerObj.put(k, v)
            options.put("headers", headerObj)
        }
        network.prepareRequest(options)
        HttpExchange().use { exchange ->
            val head = JSONObject(exchange.open(network, options, null))
            val status = head.getInt("status")
            val responseHeaders = mutableMapOf<String, String>()
            val rawHeaders = head.optJSONObject("headers")
            if (rawHeaders != null) {
                for (name in rawHeaders.keys()) responseHeaders[name] = rawHeaders.optString(name)
            }
            if (!readBody) return@withContext RawResponse(status, responseHeaders, ByteArray(0))
            val buffer = java.io.ByteArrayOutputStream()
            while (true) {
                currentCoroutineContext().ensureActive()
                val chunk = exchange.read() ?: break
                if (buffer.size() + chunk.size > maxBytes) {
                    throw HttpFailure("响应内容过大，请稍后重试。")
                }
                buffer.write(chunk)
            }
            RawResponse(status, responseHeaders, buffer.toByteArray())
        }
    }

    suspend fun fetchBiliJson(
        url: String,
        referrer: String = "",
        credentials: String = "include",
        maxBytes: Int = 2 * 1024 * 1024
    ): JSONObject = withContext(Dispatchers.IO) {
        val options = JSONObject()
            .put("url", url)
            .put("method", "GET")
            .put("credentials", credentials)
            .put("timeoutMs", 15_000L)
        if (referrer.isNotBlank()) options.put("referrer", referrer)
        network.prepareRequest(options)
        HttpExchange().use { exchange ->
            val head = JSONObject(exchange.open(network, options, null))
            val status = head.getInt("status")
            if (status !in 200..299) {
                throw HttpFailure("请求失败，HTTP $status，请稍后重试。")
            }
            val buffer = java.io.ByteArrayOutputStream()
            while (true) {
                currentCoroutineContext().ensureActive()
                val chunk = exchange.read() ?: break
                if (buffer.size() + chunk.size > maxBytes) {
                    throw HttpFailure("响应内容过大，请稍后重试。")
                }
                buffer.write(chunk)
            }
            JSONObject(buffer.toString(Charsets.UTF_8.name()))
        }
    }

    fun bind(js: QuickJs) = Companion.bind(js) { this }

    companion object {
        fun bind(js: QuickJs, current: () -> NativeHttp) {
            js.function("__httpHasBiliSession") { current().network.hasBiliSession() }
            js.function("__httpTakeLocalFailure") { current().localConnectionFailed.getAndSet(false) }
            js.function("__httpLocalNotice") { args -> localNetworkNotice(args.single() as String) }
            js.function("__httpReserve") { current().reserve() }
            js.asyncFunction("__httpOpen") { args ->
                val http = current()
                http.withExchange(args[0] as String) { exchange ->
                    val options = JSONObject(args[1] as String)
                    val bytes = when (val body = args[2]) {
                        null -> null
                        is UByteArray -> body.asByteArray()
                        is ByteArray -> body
                        else -> throw IllegalArgumentException()
                    }
                    if (exchange.cancelled) throw IOException()
                    http.network.prepareRequest(options)
                    if (exchange.cancelled) throw IOException()
                    try {
                        exchange.open(http.network, options, bytes)
                    } catch (error: IOException) {
                        if (!exchange.localConnectionFailed) throw error
                        null
                    } finally {
                        if (!exchange.cancelled) http.localConnectionFailed.set(exchange.localConnectionFailed)
                    }
                }
            }
            js.asyncFunction("__httpRead") { args ->
                current().withExchange(args[0] as String) { it.read()?.asUByteArray() }
            }
            js.function("__httpCancel") { args ->
                current().active.remove(args[0] as String)?.close()
                Unit
            }
        }
    }

    @Synchronized
    private fun reserve(): String {
        check(!closed) { "HTTP 端口已关闭" }
        val id = (++nextId).toString()
        val exchange = HttpExchange()
        request?.invokeOnCompletion { cause -> if (cause != null) exchange.cancelCall() }
        active[id] = exchange
        return id
    }

    private suspend fun <T> withExchange(id: String, block: suspend (HttpExchange) -> T): T =
        withContext(Dispatchers.IO) {
            try {
                block(checkNotNull(active[id]))
            } catch (e: CancellationException) {
                throw e
            } catch (e: HttpFailure) {
                throw e
            } catch (_: InterruptedIOException) {
                throw HttpFailure("网络请求超时，请检查连接后重试")
            } catch (_: Exception) {
                throw HttpFailure("网络请求失败，请检查 HTTPS 地址与网络连接")
            }
        }

    @Synchronized
    override fun close() {
        closed = true
        active.keys.forEach { active.remove(it)?.close() }
    }
}
