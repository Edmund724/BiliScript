@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.biliscript.harmony

import cnames.structs.Rcp_Headers
import cnames.structs.Rcp_Session
import kotlinx.cinterop.*
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import platform.RemoteCommunicationKit.RemoteCommunication.*
import platform.posix.RTLD_DEFAULT
import platform.posix.dlsym

internal data class ResponseHead(val status: Int, val type: String?, val location: String?)

// 状态码回调从 API 21 提供，旧系统仍可启动离线阅读器。
private typealias SetStatusCallback = CFunction<(CPointer<Rcp_Request>, CValue<Rcp_OnStatusCodeReceiveCallback>) -> UInt>

private fun CPointer<Rcp_Headers>?.header(name: String): String? =
    HMS_Rcp_GetHeaderValue(this, name)?.pointed?.value?.toKString()

internal class RcpCall {
    val head = CompletableDeferred<ResponseHead>()
    private val status = CompletableDeferred<Int>()
    private val headers = CompletableDeferred<Pair<String?, String?>>()
    private val chunks = Channel<ByteArray>(capacity = 64)
    private val finished = CompletableDeferred<UInt>()
    private var job: Job? = null

    fun start(scope: CoroutineScope, url: String, authorization: String?, body: ByteArray?, timeout: UInt) {
        job = scope.launch {
            try {
                transfer(url, authorization, body, timeout)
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

    fun receive(bytes: ByteArray): Boolean = chunks.trySend(bytes).isSuccess

    private fun onHeaders(raw: CPointer<Rcp_Headers>?) {
        headers.complete(raw.header("content-type") to raw.header("location"))
    }

    private fun complete(response: CPointer<Rcp_Response>?, code: UInt) {
        if (code == 0u && response != null) {
            status.complete(response.pointed.statusCode.toInt())
            onHeaders(response.pointed.headers)
        }
        response?.pointed?.destroyResponse?.invoke(response)
        finished.complete(code)
    }

    private suspend fun transfer(url: String, authorization: String?, body: ByteArray?, timeout: UInt) = memScoped {
        val setStatus = checkNotNull(dlsym(RTLD_DEFAULT, "HMS_Rcp_SetRequestOnStatusCodeReceiveCallback")) {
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
        if (authorization != null) check(HMS_Rcp_SetHeaderValue(fields, "Authorization", authorization) == 0u)
        if (body != null) {
            request.pointed.method = "POST".cstr.ptr
            check(HMS_Rcp_SetHeaderValue(fields, "Content-Type", "application/json") == 0u)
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
            transferConfiguration.timeout.connectMs = timeout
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
        }) == 0u)
        check(HMS_Rcp_SetRequestOnBinaryDataRecvCallback(request, cValue {
            usrObject = ref.asCPointer()
            callback = staticCFunction { ctx, data ->
                val buffer = data!!.pointed
                val size = buffer.length
                if (size == 0u || size > Int.MAX_VALUE.toUInt()) 0uL
                else if (ctx!!.asStableRef<RcpCall>().get().receive(buffer.buffer!!.readBytes(size.toInt()))) size.toULong()
                else 0uL
            }
        }) == 0u)
        val completion = alloc<Rcp_ResponseCallbackObject> {
            usrCtx = ref.asCPointer()
            callback = staticCFunction { ctx, response, error ->
                ctx!!.asStableRef<RcpCall>().get().complete(response, error)
            }
        }
        val submitted = HMS_Rcp_Fetch(session.value, request, completion.ptr)
        check(submitted == 0u) { "RCP submit $submitted" }
        try {
            val response = asyncHead()
            head.complete(response)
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

    private suspend fun asyncHead(): ResponseHead = coroutineScope {
        val pending = async {
            val (type, location) = headers.await()
            ResponseHead(status.await(), type, location)
        }
        kotlinx.coroutines.selects.select {
            pending.onAwait { it }
            finished.onAwait {
                check(it == 0u) { "RCP $it" }
                pending.await()
            }
        }
    }
}
