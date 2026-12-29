package com.biliscript.harmony

import com.biliscript.mobile.core.JsRuntimePort
import com.biliscript.mobile.core.isBiliAllowedReadUrl
import com.biliscript.mobile.core.parseBiliEncodedQueryParams
import kotlinx.coroutines.CoroutineScope
import kotlinx.serialization.json.*

internal const val sampleOrigin = "http://127.0.0.1:19271"
internal const val sampleService = "$sampleOrigin/v1"
private const val redirected = "http://127.0.0.1:19272/target"
private val publicPaths = setOf("/anonymous", "/advance", "/timeout", "/destroy")

private val readingPaths = setOf(
    "/x/web-interface/view", "/x/tag/archive/tags", "/x/player/wbi/v2", "/x/player/v2",
    "/x/v2/dm/view", "/pgc/view/web/season", "/pugv/view/web/season"
)

// 公开阅读与模型回放使用不同的网络能力。两者均不转发 worker 提供的 Cookie 或认证头。
internal class HarmonyHttp(
    private val scope: CoroutineScope,
    private val asset: ServiceAsset?,
    private val responses: Map<String, String>?
) {
    private var serial = 0
    private val calls = mutableMapOf<String, RcpCall>()
    private val replies = mutableMapOf<String, ByteArray>()

    fun install(js: JsRuntimePort) {
        js.function("__httpReserve") {
            (++serial).toString().also { calls[it] = RcpCall() }
        }
        js.asyncFunction("__httpOpen") {
            open(it[0] as String, Json.parseToJsonElement(it[1] as String).jsonObject, it[2] as ByteArray?)
        }
        js.asyncFunction("__httpRead") {
            val id = it.single() as String
            if (responses == null) calls[id]?.read() else replies.remove(id)
        }
        js.function("__httpCancel") {
            val id = it.single() as String
            replies.remove(id)
            calls.remove(id)?.cancel()
        }
    }

    private suspend fun open(id: String, options: JsonObject, body: ByteArray?): String {
        var url = options.getValue("url").jsonPrimitive.content
        val method = options["method"]?.jsonPrimitive?.content ?: "GET"
        val timeout = options["timeoutMs"]?.jsonPrimitive?.int ?: 10000
        require(timeout > 0)
        val call = checkNotNull(calls[id])
        if (asset == null) {
            require(method == "GET" && body == null && url.none { it <= ' ' || it == '\\' || it == '#' })
            val short = options["shortLinksOnly"]?.jsonPrimitive?.boolean == true
            if (short) {
                require(url.startsWith("https://b23.tv/") || url.startsWith("https://bili2233.cn/"))
            } else {
                require(isBiliAllowedReadUrl(url, method, readingPaths) || url.startsWith("https://aisubtitle.hdslb.com/bfs/"))
            }
            val response = if (responses != null) {
                val path = "/" + url.substringAfter("https://").substringAfter('/').substringBefore('?')
                val key = if (path.startsWith("/x/player/")) "player/" + parseBiliEncodedQueryParams(url)["cid"] else path
                replies[id] = responses.getValue(key).encodeToByteArray()
                ResponseHead(200, "application/json", null)
            } else {
                call.start(scope, url, null, null, timeout.toUInt())
                call.head.await()
            }
            // 短链目标交给核心重新解析，RCP 不自动跟随重定向。
            return buildJsonObject {
                put("url", url)
                put("status", response.status)
                putJsonObject("headers") {
                    if (short) response.location?.let { put("location", it) }
                }
            }.toString()
        }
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
