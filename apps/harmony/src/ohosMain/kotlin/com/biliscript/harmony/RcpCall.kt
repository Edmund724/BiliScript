@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.biliscript.harmony

import cnames.structs.Rcp_Headers
import cnames.structs.Rcp_Session
import kotlinx.cinterop.*
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.channels.trySendBlocking
import platform.RemoteCommunicationKit.RemoteCommunication.*
import platform.posix.RTLD_NOW
import platform.posix.dlclose
import platform.posix.dlopen
import platform.posix.dlsym

internal data class ResponseHead(
    val status: Int,
    val type: String?,
    val location: String?,
    val setCookies: List<String> = emptyList(),
    val contentRange: String? = null,
    val contentLength: Long? = null,
    val etag: String? = null,
    val contentEncoding: String? = null
)

// 状态码回调从 API 21 提供，旧系统仍可启动离线阅读器。
private typealias SetStatusCallback = CFunction<(CPointer<Rcp_Request>, CValue<Rcp_OnStatusCodeReceiveCallback>) -> UInt>

private fun CPointer<Rcp_Headers>?.header(name: String): String? =
    HMS_Rcp_GetHeaderValue(this, name)?.pointed?.value?.toKString()
        ?: HMS_Rcp_GetHeaderValue(this, name.lowercase())?.pointed?.value?.toKString()

private fun CPointer<Rcp_Headers>?.headerValues(name: String): List<String> {
    if (this == null) return emptyList()
    val values = mutableListOf<String>()
    fun collect(first: CPointer<Rcp_HeaderValue>?) {
        var current = first
        while (current != null) {
            val text = current.pointed.value?.toKString()
            if (!text.isNullOrEmpty()) values.add(text)
            current = current.pointed.next
        }
    }
    collect(HMS_Rcp_GetHeaderValue(this, name))
    if (values.isEmpty()) {
        collect(HMS_Rcp_GetHeaderValue(this, name.lowercase()))
    }
    return values
}

private data class ParsedResponseHeaders(
    val contentType: String?,
    val location: String?,
    val setCookies: List<String>,
    val contentRange: String?,
    val contentLength: Long?,
    val etag: String?,
    val contentEncoding: String?
)

internal val replayRequestGuard = kotlinx.coroutines.flow.MutableStateFlow<((String) -> Unit)?>(null)

internal class RcpCall(private val backpressure: Boolean = false) {
    val head = CompletableDeferred<ResponseHead>()
    private val status = CompletableDeferred<Int>()
    private val headers = CompletableDeferred<ParsedResponseHeaders>()
    private val chunks = Channel<ByteArray>(capacity = 64)
    private val finished = CompletableDeferred<UInt>()
    private var job: Job? = null

    fun start(scope: CoroutineScope, url: String, authorization: String?, body: ByteArray?, timeout: UInt) {
        val headers = if (authorization != null) mapOf("Authorization" to authorization) else emptyMap()
        val method = if (body != null) "POST" else "GET"
        start(scope, url, method, headers, body, timeout)
    }

    fun start(
        scope: CoroutineScope,
        url: String,
        method: String,
        headers: Map<String, String>,
        body: ByteArray?,
        timeout: UInt,
        connectTimeout: UInt = timeout
    ) {
        replayRequestGuard.value?.invoke(url)
        job = scope.launch {
            try {
                transfer(url, method, headers, body, timeout, connectTimeout)
                chunks.close()
            } catch (error: Throwable) {
                head.completeExceptionally(error)
                chunks.close(error)
            }
        }
    }

    suspend fun read(): ByteArray? {
        val result = chunks.receiveCatching()
        result.exceptionOrNull()?.let { throw it }
        return result.getOrNull()
    }

    fun cancel() {
        chunks.cancel()
        head.cancel()
        job?.cancel()
    }

    fun receive(bytes: ByteArray): Boolean =
        if (backpressure) chunks.trySendBlocking(bytes).isSuccess else chunks.trySend(bytes).isSuccess

    private fun onHeaders(raw: CPointer<Rcp_Headers>?) {
        headers.complete(
            ParsedResponseHeaders(
                contentType = raw.header("Content-Type"),
                location = raw.header("Location"),
                setCookies = raw.headerValues("Set-Cookie"),
                contentRange = raw.header("Content-Range"),
                contentLength = raw.header("Content-Length")?.toLongOrNull(),
                etag = raw.header("ETag"),
                contentEncoding = raw.header("Content-Encoding")
            )
        )
    }

    private fun complete(response: CPointer<Rcp_Response>?, code: UInt) {
        if (response != null && code == 0u) {
            status.complete(response.pointed.statusCode.toInt())
            onHeaders(response.pointed.headers)
        } else {
            val error = IllegalStateException("RCP $code")
            headers.completeExceptionally(error)
            status.completeExceptionally(error)
        }
        response?.pointed?.destroyResponse?.invoke(response)
        finished.complete(code)
    }

    private suspend fun transfer(
        url: String,
        method: String,
        requestHeaders: Map<String, String>,
        body: ByteArray?,
        timeout: UInt,
        connectTimeout: UInt
    ) = memScoped {
        val library = checkNotNull(dlopen("librcp_c.so", RTLD_NOW)) { "RCP library" }
        defer { dlclose(library) }
        val setStatus = checkNotNull(dlsym(library, "HMS_Rcp_SetRequestOnStatusCodeReceiveCallback")) {
            "流式请求需要 HarmonyOS API 21 或更高版本"
        }.reinterpret<SetStatusCallback>()
        val code = alloc<UIntVar>()
        val session = alloc<CPointerVar<Rcp_Session>>()
        session.value = checkNotNull(HMS_Rcp_CreateSession(null, code.ptr)) { "RCP session ${code.value}" }
        defer { HMS_Rcp_CloseSession(session.ptr) }
        val request = checkNotNull(HMS_Rcp_CreateRequest(url))
        defer { HMS_Rcp_DestroyRequest(request) }
        val fields = checkNotNull(HMS_Rcp_CreateHeaders())
        defer { HMS_Rcp_DestroyHeaders(fields) }
        request.pointed.headers = fields
        if (method != "GET") {
            request.pointed.method = method.cstr.ptr
        }
        var hasContentType = false
        for ((name, value) in requestHeaders) {
            if (name.equals("Content-Type", ignoreCase = true)) hasContentType = true
            check(HMS_Rcp_SetHeaderValue(fields, name, value) == 0u)
        }
        if (body != null) {
            if (!hasContentType) {
                check(HMS_Rcp_SetHeaderValue(fields, "Content-Type", "application/json") == 0u)
            }
            val pinned = body.pin()
            defer { pinned.unpin() }
            request.pointed.content = alloc<Rcp_RequestContent> {
                type = Rcp_ContentType.RCP_CONTENT_TYPE_STRING
                data.contentStr.buffer = if (body.isEmpty()) null else pinned.addressOf(0)
                data.contentStr.length = body.size.toUInt()
            }.ptr
        }
        val ref = StableRef.create(this@RcpCall)
        defer { ref.dispose() }
        request.pointed.configuration = alloc<Rcp_Configuration> {
            transferConfiguration.autoRedirect = false
            transferConfiguration.timeout.connectMs = connectTimeout
            transferConfiguration.timeout.transferMs = timeout
            proxyConfiguration.proxyType = Rcp_ProxyType.RCP_PROXY_NO_PROXY
            tracingConfiguration.httpEventsHandler.onHeaderReceive.apply {
                usrObject = ref.asCPointer()
                callback = staticCFunction { ctx, raw -> ctx!!.asStableRef<RcpCall>().get().onHeaders(raw) }
            }
        }.ptr
        check(setStatus(request, cValue {
            usrObject = ref.asCPointer()
            callback = staticCFunction { ctx, value ->
                if (value >= 200u) ctx!!.asStableRef<RcpCall>().get().status.complete(value.toInt())
            }
        }) == 0u) { "RCP status" }
        check(HMS_Rcp_SetRequestOnBinaryDataRecvCallback(request, cValue {
            usrObject = ref.asCPointer()
            callback = staticCFunction { ctx, data ->
                val buffer = data!!.pointed
                val size = buffer.length
                if (size == 0u || size > Int.MAX_VALUE.toUInt()) 0uL
                else if (ctx!!.asStableRef<RcpCall>().get().receive(buffer.buffer!!.readBytes(size.toInt()))) size.toULong()
                else 0uL
            }
        }) == 0u) { "RCP binary" }
        val completion = alloc<Rcp_ResponseCallbackObject> {
            usrCtx = ref.asCPointer()
            callback = staticCFunction { ctx, response, error ->
                ctx!!.asStableRef<RcpCall>().get().complete(response, error)
            }
        }
        val submitted = HMS_Rcp_Fetch(session.value, request, completion.ptr)
        check(submitted == 0u) { "RCP submit $submitted" }
        try {
            val parsed = headers.await()
            head.complete(ResponseHead(
                status.await(), parsed.contentType, parsed.location, parsed.setCookies, parsed.contentRange, parsed.contentLength,
                parsed.etag, parsed.contentEncoding
            ))
            val error = finished.await()
            check(error == 0u) { "RCP $error" }
        } finally {
            if (!finished.isCompleted) {
                HMS_Rcp_CancelRequest(session.value, request)
                // 直到最终回调才可释放请求配置、字节和 StableRef。
                withContext(NonCancellable) { finished.await() }
            }
        }
    }
}
