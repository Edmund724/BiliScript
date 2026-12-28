package com.biliscript.reader

import kotlinx.serialization.json.*

internal class NativeRequest(val url: String, val headers: Map<String, String>)

internal enum class ModelRequest { GENERATE, LIST }

private val publicHeaders = setOf("accept", "accept-language", "cache-control", "pragma", "range")
private val serviceHeaders = setOf("accept", "content-type", "anthropic-version", "x-opencode-session")
private val pageToken = Regex("(?:[A-Za-z0-9_.!~*'()-]|%[0-9A-Fa-f]{2})+")
private val geminiId = Regex("[A-Za-z0-9_.+~-]+")

internal fun String.validHeader() = isNotEmpty() && none { it.isISOControl() }

internal fun JsonObject.forward(allowed: Set<String>): MutableMap<String, String> {
    val fields = mutableMapOf<String, String>()
    for ((name, value) in this) {
        val field = name.lowercase()
        if (field !in allowed) continue
        val data = value.jsonPrimitive.content
        require(data.validHeader() && field !in fields)
        fields[field] = data
    }
    return fields
}

internal fun JsonObject.publicRequestHeaders(): Map<String, String> = forward(publicHeaders)

private fun String.removeVersion(version: String) = if (endsWith(version, ignoreCase = true)) dropLast(version.length) else this

internal fun ChatModel.modelListUrl(base: String = baseUrl): String =
    if (protocol == "gemini") base.removeVersion("/v1beta").removeVersion("/v1") + "/v1beta/models"
    else base.removeVersion("/v1") + "/v1/models"

private fun ChatModel.isModelsUrl(url: String, approvedListUrl: String?): Boolean {
    if (url == modelsUrl) return true
    // 部分 Anthropic 预设在同一站点的另一条路径提供模型目录。只允许本次确认的完整地址。
    if (protocol == "anthropic" && url == approvedListUrl) {
        return url.startsWith("https://") && url.endsWith("/v1/models") &&
            url.substringAfter("://").substringBefore('/') == baseUrl.substringAfter("://").substringBefore('/')
    }
    if (protocol != "gemini" || !url.startsWith("$modelsUrl?pageToken=")) return false
    return pageToken.matches(url.substringAfter("?pageToken="))
}

private fun ChatModel.isGenerationUrl(url: String): Boolean = when (protocol) {
    "openai" -> url == baseUrl + "/chat/completions"
    "openai-responses" -> url == baseUrl + "/responses"
    "anthropic" -> url == baseUrl + "/v1/messages"
    "gemini" -> {
        val model = name.removePrefix("models/")
        require(model != "." && model != ".." && geminiId.matches(model))
        val path = baseUrl.removeSuffix("/v1beta") + "/v1beta/models/$model:"
        url == path + "generateContent" || url == path + "streamGenerateContent?alt=sse"
    }
    else -> false
}

// URLSession 验证 URL 组件与原始地址一致后，才允许向当前任务的精确路径写入原生凭据。
internal fun ChatModel.requestHeaders(
    operation: ModelRequest, url: String, method: String, incoming: JsonObject,
    approvedListUrl: String? = null
): Map<String, String> {
    require(baseUrl.startsWith("https://") && baseUrl.none { it in "?#\\" || it.isWhitespace() || it.isISOControl() })
    require(enabled && (apiKey.isNotEmpty() || !requiresKey))
    require(protocol in setOf("openai", "openai-responses", "anthropic", "gemini"))
    require(when (operation) {
        ModelRequest.GENERATE -> method == "POST" && isGenerationUrl(url)
        ModelRequest.LIST -> method == "GET" && isModelsUrl(url, approvedListUrl)
    })
    if (presetId == INDEX_TRANSLATE_ID || providerId == INDEX_TRANSLATE_ID) {
        require(forSubtitles && operation == ModelRequest.GENERATE && protocol == "openai")
        require(url == "$INDEX_TRANSLATE_ORIGIN/v1/chat/completions" && apiKey.isEmpty() && !requiresKey)
        val fields = incoming.forward(setOf("accept", "content-type", "origin", "user-agent"))
        require(fields["origin"] == INDEX_TRANSLATE_ORIGIN && fields["user-agent"] == "Index-Translate-Client/1.0")
        return fields
    }
    val result = incoming.forward(serviceHeaders)
    val header = when {
        protocol == "gemini" -> "x-goog-api-key"
        protocol == "anthropic" && operation == ModelRequest.GENERATE -> "x-api-key"
        else -> "Authorization"
    }
    if (apiKey.isNotEmpty()) {
        val prefix = if (header == "Authorization") "Bearer " else ""
        val supplied = incoming.entries.singleOrNull { it.key.equals(header, ignoreCase = true) }
        require(supplied?.value?.jsonPrimitive?.content == prefix + credentialRef)
        require(apiKey.validHeader())
        result[header] = prefix + apiKey
    }
    return result
}
