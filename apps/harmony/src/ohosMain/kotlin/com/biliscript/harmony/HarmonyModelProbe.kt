package com.biliscript.harmony

import com.biliscript.mobile.core.JsRuntimePort
import com.biliscript.mobile.core.BILI_API_ORIGIN
import com.biliscript.mobile.core.isBiliAllowedReadUrl
import com.biliscript.mobile.settings.ProviderItem
import com.biliscript.mobile.settings.SettingsOptions
import kotlinx.coroutines.CoroutineScope
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.*

@Serializable
internal data class HarmonyAiCatalog(
    val options: SettingsOptions = SettingsOptions(),
    val presets: List<ProviderItem> = emptyList(),
    val asrPresets: List<ProviderItem> = emptyList()
) {
    val editablePresets: List<ProviderItem>
        get() = presets.filterNot {
            it.id == options.siliconFlowTranslateProviderId || it.type == "custom-streaming"
        }

    val editableAsrPresets: List<ProviderItem>
        get() = asrPresets.filterNot {
            it.type == "custom-streaming" || it.type == "builtin-offline"
        }
}

private val probeJson = Json { ignoreUnknownKeys = true }

internal fun HarmonyModelAuthority.toWorkerProviderJson(): JsonObject = buildJsonObject {
    put("id", providerId)
    put("name", providerName)
    put("presetId", presetId)
    put("baseUrl", baseUrl)
    put("model", model)
    putJsonArray("models") { models.forEach { add(it) } }
    put("protocol", protocol)
    put("apiKey", credentialRef)
    put("enabled", enabled)
    put("requiresKey", requiresKey)
}

// 单次模型探测或请求使用的隔离 HTTP 端口：只允许访问授权目标地址，凭据按地址现场核验换取。
internal class HarmonyModelHttp(
    private val scope: CoroutineScope,
    private val authority: HarmonyModelAuthority,
    private val loopbackRoutes: Map<String, String> = emptyMap(),
    private val approvedListUrl: String? = null,
    private val reads: GenerationReads = GenerationReads.NONE
) : AutoCloseable {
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

    private fun isAllowedTarget(url: String, method: String): Boolean {
        if (!isAllowedHarmonyEndpoint(url)) return false
        val base = authority.baseUrl.trimEnd('/')
        if (method == "GET" && approvedListUrl != null && url == approvedListUrl) return true
        val allowed = when (authority.protocol) {
            "openai-responses" -> setOf("$base/responses", "$base/models")
            "anthropic" -> setOf("$base/messages", "$base/models")
            "gemini" -> return url.startsWith("$base/models")
            else -> setOf("$base/chat/completions", "$base/models")
        }
        return url in allowed
    }

    private fun resolveTransportUrl(url: String): String {
        for ((logicalPrefix, transportPrefix) in loopbackRoutes) {
            if (url.startsWith(logicalPrefix)) {
                return transportPrefix + url.removePrefix(logicalPrefix)
            }
        }
        return url
    }

    private fun resolveSecret(ref: String): String {
        require(ref.isNotEmpty() && ref == authority.credentialRef) { "invalid-reference" }
        val secret = authority.ephemeralSecret
            ?: authority.asset?.resolve(authority.baseUrl, ref)
            ?: error("invalid-reference")
        require(secret.isNotEmpty() && secret.none(Char::isISOControl)) { "invalid-secret" }
        return secret
    }

    private fun buildOutboundHeaders(rawHeaders: JsonObject?, credentialsMode: String?): Map<String, String> {
        val outbound = linkedMapOf<String, String>()
        if (rawHeaders == null) return outbound
        for ((key, valueElement) in rawHeaders.entries) {
            val raw = valueElement.jsonPrimitive.content
            when {
                key.equals("authorization", ignoreCase = true) -> {
                    require(credentialsMode != "omit") { "credentials-omitted" }
                    require(raw.startsWith("Bearer ")) { "invalid-auth" }
                    val ref = raw.removePrefix("Bearer ").trim()
                    outbound["Authorization"] = "Bearer ${resolveSecret(ref)}"
                }
                key.equals("x-api-key", ignoreCase = true) -> {
                    require(credentialsMode != "omit") { "credentials-omitted" }
                    outbound["x-api-key"] = resolveSecret(raw.trim())
                }
                key.equals("x-goog-api-key", ignoreCase = true) -> {
                    require(credentialsMode != "omit") { "credentials-omitted" }
                    outbound["x-goog-api-key"] = resolveSecret(raw.trim())
                }
                key.equals("content-type", ignoreCase = true) -> outbound["Content-Type"] = raw
                key.equals("accept", ignoreCase = true) -> outbound["Accept"] = raw
                key.equals("anthropic-version", ignoreCase = true) -> outbound["anthropic-version"] = raw
                // 严禁把 Cookie 或任意未知认证头带上网。
            }
        }
        return outbound
    }

    private suspend fun open(id: String, options: JsonObject, body: ByteArray?): String {
        val url = options.getValue("url").jsonPrimitive.content
        val method = options["method"]?.jsonPrimitive?.content?.uppercase() ?: "GET"
        // RCP 的传输时限覆盖模型生成过程，流式回答可能在首块到达后继续输出数十秒。
        val timeout = options["timeoutMs"]?.jsonPrimitive?.int?.coerceIn(1000, 60000)
            ?: if (method == "POST") 90000 else 15000
        val short = options["shortLinksOnly"]?.jsonPrimitive?.boolean == true
        val headers = if (short) {
            require(reads == GenerationReads.CHAT_LINKS && method == "GET" && body == null && isShortLinkUrl(url))
            emptyMap()
        } else if (body == null && isBiliAllowedReadUrl(url, method, reads.paths) &&
            url.substringBefore('?').removePrefix(BILI_API_ORIGIN) in reads.paths
        ) {
            mapOf("Referer" to "https://www.bilibili.com/")
        } else {
            require(isAllowedTarget(url, method)) { "route-denied" }
            buildOutboundHeaders(options["headers"]?.jsonObject, options["credentials"]?.jsonPrimitive?.content)
        }
        val call = checkNotNull(calls[id])
        call.start(
            scope, resolveTransportUrl(url), method, headers, body, timeout.toUInt(),
            connectTimeout = minOf(15000u, timeout.toUInt())
        )
        val response = call.head.await()
        // 凭据请求严禁自动跟随跨源重定向。
        require(short || response.status !in 300..399) { "redirect-denied" }
        return buildJsonObject {
            put("url", url)
            put("status", response.status)
            putJsonObject("headers") {
                if (short) response.location?.let { put("location", it) }
                response.type?.let { put("content-type", it) }
            }
        }.toString()
    }

    override fun close() {
        calls.values.forEach { it.cancel() }
        calls.clear()
    }
}

private const val HARMONY_MODEL_PROBE_JS = """
    const {http, settings} = biliscriptCore;
    const {provider} = input;
    if (input.listModels) return JSON.stringify(await settings.listModels(provider));
    const request = http.request;
    http.request = async options => {
        const response = await request(options);
        if (!response.ok) return response;
        const result = await response.json();
        const choice = result?.choices?.[0];
        const valid = {
            openai: Array.isArray(result?.choices) && choice?.message?.role === "assistant" &&
                (typeof choice.message.content === "string" || choice.finish_reason === "length"),
            "openai-responses": Array.isArray(result?.output) &&
                (result.status === "completed" || result.status === "incomplete"),
            anthropic: result?.role === "assistant" && Array.isArray(result.content),
            gemini: Array.isArray(result?.candidates) &&
                (Array.isArray(result.candidates[0]?.content?.parts) || result.candidates[0]?.finishReason === "MAX_TOKENS")
        };
        if (result?.error || valid[provider.protocol] !== true) throw new Error("未收到有效的模型回复");
        return response;
    };
    try {
        const test = await settings.testProvider("ai", provider);
        if (!test.ok) throw new Error(test.error || "连接测试失败");
    } finally {
        http.request = request;
    }
    return "[]";
"""

internal suspend fun readHarmonyAiCatalog(workerSource: String): HarmonyAiCatalog =
    withIsolatedJsvm(workerSource, name = "BiliScript-Catalog") { js ->
        val raw = js.evaluateWorkerJson(
            buildJsonObject {},
            """
            const {settings} = biliscriptCore;
            const options = await settings.getSettingsOptions();
            const presets = await settings.listPresets("ai");
            const asrPresets = await settings.listPresets("asr");
            return JSON.stringify({options, presets, asrPresets});
            """.trimIndent()
        )
        probeJson.decodeFromString<HarmonyAiCatalog>(raw)
    }

internal suspend fun fetchHarmonyModels(
    workerSource: String,
    authority: HarmonyModelAuthority,
    approvedListUrl: String? = null,
    loopbackRoutes: Map<String, String> = emptyMap()
): List<String> = withIsolatedJsvm(
    workerSource = workerSource,
    name = "BiliScript-ListModels",
    installExtra = { scope, js ->
        HarmonyModelHttp(scope, authority, loopbackRoutes, approvedListUrl).also { it.install(js) }
    }
) { js ->
    val payload = buildJsonObject {
        put("provider", authority.toWorkerProviderJson())
        put("listModels", true)
    }
    val raw = js.evaluateWorkerJson(payload, HARMONY_MODEL_PROBE_JS)
    probeJson.decodeFromString<List<String>>(raw)
}

internal suspend fun testHarmonyModelConnection(
    workerSource: String,
    authority: HarmonyModelAuthority,
    loopbackRoutes: Map<String, String> = emptyMap()
): Boolean = withIsolatedJsvm(
    workerSource = workerSource,
    name = "BiliScript-TestModel",
    installExtra = { scope, js ->
        HarmonyModelHttp(scope, authority, loopbackRoutes).also { it.install(js) }
    }
) { js ->
    val payload = buildJsonObject {
        put("provider", authority.toWorkerProviderJson())
        put("listModels", false)
    }
    js.evaluateWorkerJson(payload, HARMONY_MODEL_PROBE_JS)
    true
}

internal suspend fun sendHarmonyChatProbe(
    workerSource: String,
    authority: HarmonyModelAuthority,
    prompt: String,
    loopbackRoutes: Map<String, String> = emptyMap()
): String = withIsolatedJsvm(
    workerSource = workerSource,
    name = "BiliScript-ChatCall",
    installExtra = { scope, js ->
        HarmonyModelHttp(scope, authority, loopbackRoutes).also { it.install(js) }
    }
) { js ->
    val payload = buildJsonObject {
        put("provider", authority.toWorkerProviderJson())
        put("prompt", prompt)
    }
    js.evaluateWorkerJson(
        payload,
        """
        const {http} = biliscriptCore;
        const {provider, prompt} = input;
        const res = await http.request({
          url: provider.baseUrl.replace(/\/+$/, "") + "/chat/completions",
          method: "POST",
          headers: {
            "content-type": "application/json",
            "authorization": "Bearer " + provider.apiKey
          },
          body: JSON.stringify({
            model: provider.model,
            messages: [{ role: "user", content: prompt }],
            stream: false
          }),
          timeoutMs: 15000
        });
        if (!res.ok) throw new Error("HTTP " + res.status);
        const data = await res.json();
        const text = data?.choices?.[0]?.message?.content;
        if (typeof text !== "string") throw new Error("empty-reply");
        return text;
        """.trimIndent()
    )
}
