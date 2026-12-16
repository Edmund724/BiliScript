package com.biliscript.android

import android.os.SystemClock
import android.util.LruCache
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import okhttp3.Call
import okhttp3.Headers
import okhttp3.HttpUrl
import okhttp3.Interceptor
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.asResponseBody
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import okio.ByteString
import okio.ByteString.Companion.encodeUtf8
import okio.ForwardingSource
import okio.buffer
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutionException
import java.util.concurrent.Semaphore

internal const val BILI_RISK_MESSAGE = "B 站触发风控，已暂停请求。请稍后或完成官方验证后再手动恢复。"
private const val MAX_SHARED_BYTES = 1024 * 1024
private const val CACHE_TTL_MS = 30_000L

private val sessionReads = setOf(
    "/x/player/wbi/v2", "/x/player/v2", "/x/player/playurl", "/pgc/player/web/playurl", "/pugv/player/web/playurl",
    "/x/web-interface/nav", "/x/web-interface/history/cursor", "/x/v2/history/toview/web",
    "/x/v3/fav/folder/created/list-all", "/x/v3/fav/folder/collected/list", "/x/v3/fav/resource/list",
    "/x/space/fav/season/list"
)

internal fun HttpUrl.isSessionRead(method: String) =
    method == "GET" && isHttps && port == 443 && host == "api.bilibili.com" && encodedPath in sessionReads

private val reusablePaths = setOf(
    "/x/web-interface/view", "/x/tag/archive/tags", "/pgc/view/web/season", "/pugv/view/web/season",
    "/x/player/wbi/v2", "/x/player/v2", "/x/web-interface/nav"
)

internal class BiliRequests : Interceptor {
    private val permits = Semaphore(3, true)
    private val active = mutableSetOf<Call>()
    @Volatile private var blocked = false
    private val showNotice = MutableStateFlow(false)
    val notice = showNotice.asStateFlow()
    val paused get() = blocked
    private var generation = 0L

    private data class Key(val url: HttpUrl, val identity: ByteString?, val generation: Long)
    private data class Snapshot(
        val bytes: ByteArray, val time: Long, val protocol: Protocol, val headers: Headers, val status: Int
    ) {
        fun response(request: Request) = Response.Builder().request(request)
            .protocol(protocol).headers(headers).code(status).message("")
            .body(bytes.toResponseBody()).build()
    }

    private val cache = object : LruCache<Key, Snapshot>(4 * 1024 * 1024) {
        override fun sizeOf(key: Key, value: Snapshot) = value.bytes.size
    }
    private val pending = ConcurrentHashMap<Key, CompletableFuture<Snapshot?>>()

    @Synchronized
    fun invalidateSession() {
        generation++
        cache.evictAll()
    }

    @Synchronized
    fun pause() {
        if (blocked) return
        blocked = true
        showNotice.value = true
        invalidateSession()
        active.forEach { it.cancel() }
    }

    @Synchronized
    fun resume() {
        blocked = false
        dismiss()
    }

    fun dismiss() {
        showNotice.value = false
    }

    fun checkAllowed() {
        if (blocked) {
            showNotice.value = true
            throw HttpFailure(BILI_RISK_MESSAGE)
        }
    }

    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        val url = request.url
        if (!url.isBiliRoute() && !url.isMediaCdn()) return chain.proceed(request)
        val epoch = synchronized(this) {
            checkAllowed()
            generation
        }
        val api = url.host == "api.bilibili.com" || url.host == "passport.bilibili.com"
        if (request.method != "GET" || url.host != "api.bilibili.com" ||
            request.header("Authorization") != null || request.cacheControl.noStore
        ) {
            return execute(chain, epoch, api)
        }
        val normalized = if (url.encodedPath == "/x/player/wbi/v2") {
            url.newBuilder().removeAllQueryParameters("wts").removeAllQueryParameters("w_rid").build()
        } else url
        val key = Key(normalized, request.header("Cookie")?.encodeUtf8()?.sha256(), epoch)
        val reusable = url.encodedPath in reusablePaths
        val result = CompletableFuture<Snapshot?>()
        val other = pending.putIfAbsent(key, result)
        if (other != null) {
            val shared = try {
                other.get()
            } catch (error: ExecutionException) {
                throw error.cause as? IOException ?: IOException(error.cause)
            }
            verify(epoch)
            if (shared != null) return shared.response(request)
            return execute(chain, epoch, api)
        }
        try {
            val cached = if (reusable) cache.get(key) else null
            if (cached != null && SystemClock.elapsedRealtime() - cached.time < CACHE_TTL_MS) {
                verify(epoch)
                result.complete(cached)
                return cached.response(request)
            }
            return execute(chain, epoch, api) { snapshot, success ->
                if (reusable && success) cache.put(key, snapshot)
                result.complete(snapshot)
            }
        } catch (e: Exception) {
            result.completeExceptionally(e)
            throw e
        } finally {
            result.complete(null)
            pending.remove(key, result)
        }
    }

    @Synchronized
    private fun verify(epoch: Long) {
        checkAllowed()
        if (epoch != generation) throw HttpFailure("请求已失效，请重新打开。")
    }

    private fun rejectRisk(): Nothing {
        pause()
        throw HttpFailure(BILI_RISK_MESSAGE)
    }

    private fun inspectApi(
        response: Response,
        epoch: Long,
        share: ((Snapshot, Boolean) -> Unit)?
    ) {
        val bytes = response.peekBody(MAX_SHARED_BYTES.toLong()).bytes()
        val payload = if (bytes.firstOrNull { it > 32 } == '{'.code.toByte()) {
            runCatching { JSONObject(String(bytes, Charsets.UTF_8)) }.getOrNull()
        } else null
        val code = payload?.optInt("code", Int.MIN_VALUE)
        val voucher = payload?.optJSONObject("data")?.opt("v_voucher") as? String
        if (code == -352 || code == -412 || code == -509 || !voucher.isNullOrBlank()) rejectRisk()
        synchronized(this) {
            verify(epoch)
            if (share == null) return
            val headers = response.headers.newBuilder().removeAll("Set-Cookie").removeAll("Set-Cookie2").build()
            val snapshot = Snapshot(bytes, SystemClock.elapsedRealtime(), response.protocol, headers, response.code)
            share(snapshot, response.code == 200 && code == 0 && !response.cacheControl.noStore)
        }
    }

    private fun Response.releaseAfterReading(epoch: Long, release: () -> Unit): Response {
        val original = checkNotNull(body)
        val source = object : ForwardingSource(original.source()) {
            override fun read(sink: Buffer, byteCount: Long): Long = try {
                verify(epoch)
                super.read(sink, byteCount).also { if (it == -1L) release() }
            } catch (e: IOException) {
                release()
                throw e
            }

            override fun close() = try {
                super.close()
            } finally {
                release()
            }
        }
        return newBuilder().body(source.buffer().asResponseBody(original.contentType(), original.contentLength())).build()
    }

    private fun execute(
        chain: Interceptor.Chain,
        epoch: Long,
        api: Boolean,
        share: ((Snapshot, Boolean) -> Unit)? = null
    ): Response {
        val call = chain.call()
        if (api) permits.acquireUninterruptibly()
        var streaming = false
        fun release() {
            if (synchronized(this) { active.remove(call) } && api) permits.release()
        }
        try {
            synchronized(this) {
                active.add(call)
                verify(epoch)
                if (call.isCanceled()) throw HttpFailure("请求已取消，请重新打开。")
            }
            val response = chain.proceed(chain.request())
            try {
                if (response.code == 412 || response.code == 429) rejectRisk()
                val body = response.body
                if (body != null && (!api || body.source().request(MAX_SHARED_BYTES + 1L))) {
                    return response.releaseAfterReading(epoch, ::release).also { streaming = true }
                }
                if (api && response.code !in 300..399) inspectApi(response, epoch, share)
                return response
            } catch (e: Exception) {
                response.close()
                throw e
            }
        } finally {
            if (!streaming) release()
        }
    }
}
