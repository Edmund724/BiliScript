package com.biliscript.reader

import kotlinx.serialization.json.*
import kotlin.uuid.Uuid

internal class SpeechKey(val value: String, val reference: String = Uuid.random().toString())

// 仅对 HTTPS 的 ASCII 主机名和默认端口做等价比较，保留路径的大小写和编码。
private val speechOrigin = Regex("""^https://[A-Za-z0-9.-]+(?::[0-9]+)?(?=/|$)""")
private fun String.speechUrl() = speechOrigin.replace(this) { it.value.lowercase().removeSuffix(":443") }

// worker 决定可复用的账户。原生只接受所选服务官方站点的凭据引用。
private fun ChatModel.isSpeechSource(preset: String, host: String): Boolean {
    if (!enabled || apiKey.isBlank() || presetId != preset) return false
    return authority.hasOfficialEndpoint(host)
}

private fun ChatModel.speechProvider() =
    JsonObject(workerProvider() + ("baseUrl" to JsonPrimitive(baseUrl.speechUrl())))

internal class SpeechSnapshot(
    private val saved: JsonObject,
    ai: List<ChatModel> = emptyList(),
    asr: List<ChatModel> = emptyList()
) {
    private val models = ai.filter {
        it.isSpeechSource("gemini", "generativelanguage.googleapis.com") ||
            it.isSpeechSource("qwen", "dashscope.aliyuncs.com")
    }
    private val recognition = asr.filter { it.isSpeechSource("bailian-paraformer", "dashscope.aliyuncs.com") }
    private val keys = saved["keys"]?.jsonObject.orEmpty().mapValues { SpeechKey(it.value.jsonPrimitive.content) }
    val settings = buildJsonObject {
        listOf("activeId", "voice", "rate", "volume").forEach { field ->
            saved[field]?.let { put(field, it.jsonPrimitive) }
        }
        putJsonArray("providers") {
            saved["providers"]?.jsonArray?.forEach { row ->
                addJsonObject {
                    listOf("id", "kind", "name", "baseUrl", "model", "voice").forEach { field ->
                        put(field, row.jsonObject.string(field))
                    }
                }
            }
        }
        putJsonObject("keys") { keys.forEach { (id, key) -> put(id, key.reference) } }
    }
    val config = buildJsonObject {
        put("ai", JsonArray(models.map { it.speechProvider() }))
        put("asr", JsonArray(recognition.map { it.speechProvider() }))
    }

    fun matches(current: SpeechSnapshot): Boolean {
        fun List<ChatModel>.same(other: List<ChatModel>) =
            size == other.size && indices.all { this[it].matches(other[it]) }
        return saved == current.saved && models.same(current.models) && recognition.same(current.recognition)
    }

    fun restore(result: JsonObject, replacement: SpeechKey?): JsonObject = buildJsonObject {
        result.forEach { (name, value) -> if (name != "keys") put(name, value) }
        putJsonObject("keys") {
            result.getValue("keys").jsonObject.forEach { (id, marker) ->
                val reference = marker.jsonPrimitive.content
                val key = if (replacement?.reference == reference) replacement else keys.getValue(id)
                require(key.reference == reference)
                put(id, key.value)
            }
        }
    }

    fun credentials(provider: JsonObject, replacement: SpeechKey?): List<SpeechKey> {
        if (replacement != null) return listOf(replacement)
        val id = provider.string("id")
        val old = saved["providers"]?.jsonArray?.singleOrNull { it.jsonObject.string("id") == id }?.jsonObject
        if (old != null && old.string("baseUrl") == provider.string("baseUrl") && old.string("kind") == provider.string("kind")) {
            keys[id]?.let { return listOf(it) }
        }
        val accounts = when (provider.string("kind")) {
            "gemini" -> models.filter { it.presetId == "gemini" }
            "sambert" -> recognition + models.filter { it.presetId == "qwen" }
            else -> emptyList()
        }
        return accounts.map { SpeechKey(it.apiKey, it.credentialRef) }
    }
}

private fun speechEndpoint(kind: String, value: String): String = when (kind) {
    "azure" -> {
        require(Regex("[a-z][a-z0-9]{1,40}").matches(value))
        "https://$value.tts.speech.microsoft.com/cognitiveservices/v1"
    }
    "mimo" -> "https://api.xiaomimimo.com/v1/chat/completions".also { require(it == value) }
    "gemini" -> "https://generativelanguage.googleapis.com/v1beta/interactions".also { require(it == value) }
    "moss" -> "https://api.moss.cn/v1/audio/speech".also { require(it == value) }
    "sambert" -> {
        require(value.isEmpty() || Regex("[a-zA-Z0-9][a-zA-Z0-9-]{0,62}").matches(value))
        val host = if (value.isEmpty()) "dashscope.aliyuncs.com" else "$value.cn-beijing.maas.aliyuncs.com"
        "wss://$host/api-ws/v1/inference"
    }
    "openai" -> {
        require(value.startsWith("https://") && value.none { it in "?#\\" || it.isWhitespace() || it.isISOControl() })
        val authority = value.removePrefix("https://").substringBefore('/')
        require(authority.isNotEmpty() && '@' !in authority && value.length > authority.length + "https:///".length)
        value
    }
    else -> throw SpeechFailure("朗读平台无效，请重新选择。")
}

private val allowedMossVoicesQuery = Regex("""^(limit=[0-9]{1,4}(&after=[A-Za-z0-9._~%-]{1,256})?)?$""")

private fun isAllowedMossVoicesUrl(url: String): Boolean {
    val path = url.substringBefore('?')
    if (path != "https://api.moss.cn/v1/audio/voices/public" &&
        path != "https://api.moss.cn/v1/audio/voices/private"
    ) return false
    if ('#' in url || '\\' in url || url.any { it.isWhitespace() || it.isISOControl() }) return false
    val query = if ('?' in url) url.substringAfter('?') else ""
    return allowedMossVoicesQuery.matches(query)
}

internal class SpeechRoute(provider: JsonObject, private val keys: List<SpeechKey>) {
    private val kind = provider.string("kind")
    val endpoint = speechEndpoint(kind, provider.string("baseUrl"))

    fun request(url: String, method: String, headers: JsonObject): NativeRequest {
        val mossVoices = kind == "moss" && method == "GET" && isAllowedMossVoicesUrl(url)
        val approved = url == endpoint || kind == "openai" && url.speechUrl() == endpoint.speechUrl()
        require(mossVoices || (approved && method == if (kind == "sambert") "GET" else "POST"))
        val result = headers.forward(
            if (mossVoices) setOf("accept") else setOf("content-type", "x-microsoft-outputformat")
        )
        val field = when (kind) {
            "gemini" -> "x-goog-api-key"
            "azure" -> "Ocp-Apim-Subscription-Key"
            else -> "Authorization"
        }
        val supplied = headers.entries.filter { it.key.equals(field, ignoreCase = true) }
        if (keys.isEmpty()) {
            require(kind == "openai" && supplied.isEmpty())
        } else {
            val prefix = if (field == "Authorization") "Bearer " else ""
            val marker = requireNotNull(supplied.singleOrNull()).value.jsonPrimitive.content
            val key = requireNotNull(keys.singleOrNull { prefix + it.reference == marker })
            require(key.value.validHeader())
            result[field] = prefix + key.value
        }
        return NativeRequest(url, result)
    }
}
