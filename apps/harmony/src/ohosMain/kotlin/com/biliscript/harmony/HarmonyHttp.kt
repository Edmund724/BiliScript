package com.biliscript.harmony

import com.biliscript.mobile.core.BILI_API_ORIGIN
import com.biliscript.mobile.core.BILI_LIBRARY_READ_PATHS
import com.biliscript.mobile.core.BILI_NAV_PATH
import com.biliscript.mobile.core.JsRuntimePort
import com.biliscript.mobile.core.isBiliAllowedReadUrl
import com.biliscript.mobile.core.parseBiliEncodedQueryParams
import kotlinx.coroutines.CoroutineScope
import kotlinx.serialization.json.*

internal const val sampleOrigin = "http://127.0.0.1:19271"
internal const val sampleService = "$sampleOrigin/v1"
private const val redirected = "http://127.0.0.1:19272/target"
private const val MAX_SESSION_RESPONSE_BYTES = 4 * 1024 * 1024
private val publicPaths = setOf("/anonymous", "/advance", "/timeout", "/destroy")

private val commentPaths = setOf("/x/v2/reply/main", "/x/v2/reply/reply")
private val articlePaths = commentPaths + setOf(
    "/x/article/view",
    "/x/polymer/web-dynamic/v1/opus/detail", "/x/polymer/web-dynamic/v1/detail"
)
private const val officialSummaryPath = "/x/web-interface/view/conclusion/get"
private const val seasonPath = "/x/polymer/web-space/seasons_archives_list"
private val publicContentPaths = articlePaths + officialSummaryPath + seasonPath
private val subtitlePaths = setOf(
    "/x/web-interface/view", "/x/player/wbi/v2", "/x/player/v2", "/x/v2/dm/view"
)

private fun isSubtitleBodyUrl(url: String) =
    url.startsWith("https://aisubtitle.hdslb.com/bfs/") && url.none { it <= ' ' || it == '\\' || it == '#' }

internal enum class GenerationReads(private val paths: Set<String>) {
    NONE(emptySet()), COMMENTS(commentPaths), CHAT_LINKS(readingPaths + BILI_NAV_PATH),
    VIDEO_CHAT(readingPaths + BILI_NAV_PATH);

    fun allows(url: String, method: String, short: Boolean): Boolean {
        if (method != "GET") return false
        if (short) return (this == CHAT_LINKS || this == VIDEO_CHAT) && isShortLinkUrl(url)
        if ((this == CHAT_LINKS || this == VIDEO_CHAT) && isSubtitleBodyUrl(url)) return true
        return isBiliAllowedReadUrl(url, method, paths) && url.substringBefore('?').removePrefix(BILI_API_ORIGIN) in paths
    }
}

internal fun isShortLinkUrl(url: String): Boolean =
    (url.startsWith("https://b23.tv/") || url.startsWith("https://bili2233.cn/")) &&
        url.none { it <= ' ' || it == '\\' || it == '#' }

internal val readingPaths = publicContentPaths + subtitlePaths + setOf(
    "/x/tag/archive/tags", "/pgc/view/web/season", "/pugv/view/web/season"
)

internal val biliReadAndLibraryPaths = readingPaths + BILI_LIBRARY_READ_PATHS

internal suspend fun RcpCall.readSessionBody(): ByteArray {
    val parts = mutableListOf<ByteArray>()
    var total = 0
    try {
        while (true) {
            val chunk = read() ?: break
            total += chunk.size
            check(total <= MAX_SESSION_RESPONSE_BYTES) { "响应体积超出限制" }
            parts.add(chunk)
        }
    } finally {
        cancel()
    }
    val out = ByteArray(total)
    var offset = 0
    for (part in parts) {
        part.copyInto(out, offset)
        offset += part.size
    }
    return out
}

// 公开阅读、登录态个人库与模型回放使用隔离的网络策略；绝不转发 worker 提供的 Cookie 或认证头。
internal class HarmonyHttp(
    private val scope: CoroutineScope,
    private val asset: ServiceAsset?,
    private val responses: Map<String, String>?,
    private val biliSession: HarmonyBiliRequestSession? = null,
    private val allowedPaths: Set<String> = readingPaths,
    private val loopbackRoutes: Map<String, String> = emptyMap(),
    private val observeRequest: ((method: String, hasBody: Boolean) -> Unit)? = null
) {
    private var serial = 0
    private val calls = mutableMapOf<String, RcpCall>()
    private val replies = mutableMapOf<String, ByteArray>()

    fun install(js: JsRuntimePort) {
        js.function("__httpHasBiliSession") { biliSession != null }
        js.function("__httpReserve") {
            (++serial).toString().also { calls[it] = RcpCall() }
        }
        js.asyncFunction("__httpOpen") {
            open(it[0] as String, Json.parseToJsonElement(it[1] as String).jsonObject, it[2] as ByteArray?)
        }
        js.asyncFunction("__httpRead") {
            val id = it.single() as String
            if (replies.containsKey(id)) {
                replies.remove(id)
            } else if (responses == null && biliSession == null) {
                calls[id]?.read()
            } else {
                null
            }
        }
        js.function("__httpCancel") {
            val id = it.single() as String
            replies.remove(id)
            calls.remove(id)?.cancel()
        }
    }

    private fun resolveTransportUrl(url: String): String {
        for ((logicalPrefix, transportPrefix) in loopbackRoutes) {
            if (url.startsWith(logicalPrefix)) {
                return transportPrefix + url.removePrefix(logicalPrefix)
            }
        }
        return url
    }

    private suspend fun open(id: String, options: JsonObject, body: ByteArray?): String {
        var url = options.getValue("url").jsonPrimitive.content
        val method = options["method"]?.jsonPrimitive?.content ?: "GET"
        observeRequest?.invoke(method, body != null)
        val timeout = options["timeoutMs"]?.jsonPrimitive?.int ?: 10000
        require(timeout > 0)
        val call = checkNotNull(calls[id])
        if (asset == null) {
            require(method == "GET" && body == null && url.none { it <= ' ' || it == '\\' || it == '#' })
            val short = options["shortLinksOnly"]?.jsonPrimitive?.boolean == true
            if (short) {
                require(isShortLinkUrl(url))
            } else {
                require(isBiliAllowedReadUrl(url, method, allowedPaths) || isSubtitleBodyUrl(url))
            }
            val anonymous = short || url.substringBefore('?').removePrefix(BILI_API_ORIGIN) in publicContentPaths
            val activeSession = if (anonymous) null else biliSession
            val cookie = activeSession?.cookieFor(url, method)
            val response = if (responses != null) {
                val path = "/" + url.substringAfter("https://").substringAfter('/').substringBefore('?')
                val key = when {
                    path.startsWith("/x/player/") -> "player/" + parseBiliEncodedQueryParams(url)["cid"]
                    path == officialSummaryPath -> "summary/" + parseBiliEncodedQueryParams(url)["cid"]
                    path == "/x/v2/reply/main" -> "comments/" + parseBiliEncodedQueryParams(url)["mode"]
                    else -> path
                }
                val payload = responses.getValue(key).encodeToByteArray()
                activeSession?.inspect(200, payload)
                replies[id] = payload
                ResponseHead(200, "application/json", null)
            } else {
                val requestHeaders = if (cookie != null) {
                    mapOf("Cookie" to cookie, "Referer" to "https://www.bilibili.com/")
                } else {
                    mapOf("Referer" to "https://www.bilibili.com/")
                }
                call.start(scope, resolveTransportUrl(url), "GET", requestHeaders, null, timeout.toUInt())
                val head = call.head.await()
                if (cookie != null) {
                    // 携带账号 Cookie 的请求严禁重定向。
                    require(head.status !in 300..399) { "redirect-denied" }
                }
                if (biliSession != null && !short) {
                    val bytes = call.readSessionBody()
                    // 响应返回后再次核对过期、风控与账号退出状态，迟到结果一律丢弃。
                    activeSession?.inspect(head.status, bytes)
                    biliSession.checkActive()
                    replies[id] = bytes
                }
                head
            }
            // 短链目标交给核心重新解析，RCP 不自动跟随重定向。
            return buildJsonObject {
                put("url", url)
                put("status", response.status)
                putJsonObject("headers") {
                    if (short) response.location?.let { put("location", it) }
                    response.type?.let { put("content-type", it) }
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
        replies.clear()
        calls.values.forEach { it.cancel() }
        calls.clear()
    }
}
