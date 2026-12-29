package com.biliscript.harmony

import com.biliscript.mobile.core.JsRuntimePort
import kotlinx.coroutines.CoroutineScope
import kotlinx.serialization.json.*

internal const val sampleOrigin = "http://127.0.0.1:19271"
internal const val sampleService = "$sampleOrigin/v1"
private const val redirected = "http://127.0.0.1:19272/target"
private val publicPaths = setOf("/anonymous", "/advance", "/timeout", "/destroy")

// 样本只接受固定的回环地址。每次重新建头，禁止把 worker 提供的 Cookie 或任意认证头带上网。
internal class HarmonyHttp(
    private val scope: CoroutineScope,
    private val asset: ServiceAsset
) {
    private var serial = 0
    private val calls = mutableMapOf<String, RcpCall>()

    fun install(js: JsRuntimePort) {
        js.function("__httpReserve") {
            (++serial).toString().also { calls[it] = RcpCall() }
        }
        js.asyncFunction("__httpOpen") {
            open(it[0] as String, Json.parseToJsonElement(it[1] as String).jsonObject, it[2] as ByteArray?)
        }
        js.asyncFunction("__httpRead") { calls[it.single() as String]?.read() }
        js.function("__httpCancel") {
            calls.remove(it.single() as String)?.cancel()
        }
    }

    private suspend fun open(id: String, options: JsonObject, body: ByteArray?): String {
        var url = options.getValue("url").jsonPrimitive.content
        val method = options["method"]?.jsonPrimitive?.content ?: "GET"
        val timeout = options["timeoutMs"]?.jsonPrimitive?.int ?: 10000
        require(timeout > 0)
        val authorization = when {
            url == "$sampleService/chat/completions" && method == "POST" && body != null ||
                url == "$sampleService/models" && method == "GET" && body == null -> {
                val field = options["headers"]?.jsonObject?.entries?.singleOrNull { it.key.equals("authorization", true) }
                val bearer = field?.value?.jsonPrimitive?.content.orEmpty()
                require(bearer.startsWith("Bearer ") && options["credentials"]?.jsonPrimitive?.content != "omit")
                val secret = asset.resolve(sampleService, bearer.removePrefix("Bearer ")) ?: error("invalid-reference")
                require(secret.none(Char::isISOControl))
                "Bearer $secret"
            }
            method == "GET" && body == null && publicPaths.any { url == sampleOrigin + it } -> null
            else -> error("route-denied")
        }
        val call = checkNotNull(calls[id])
        call.start(scope, url, authorization, body, timeout.toUInt())
        var response = call.head.await()
        if (response.status in 300..399) {
            require(options["redirect"]?.jsonPrimitive?.content != "error" && method == "GET" &&
                response.status in setOf(301, 302, 303, 307, 308) && response.location == redirected)
            call.cancel()
            url = redirected
            val next = RcpCall()
            calls[id] = next
            next.start(scope, url, null, null, timeout.toUInt())
            response = next.head.await()
            require(response.status !in 300..399)
        }
        return buildJsonObject {
            put("url", url)
            put("status", response.status)
            putJsonObject("headers") { response.type?.let { put("content-type", it) } }
        }.toString()
    }

    fun pending(): RcpCall = calls.values.single()

    fun close() {
        calls.values.forEach { it.cancel() }
        calls.clear()
    }
}
