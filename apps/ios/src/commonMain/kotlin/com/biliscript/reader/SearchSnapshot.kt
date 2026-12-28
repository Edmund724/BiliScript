package com.biliscript.reader

import kotlinx.serialization.json.*

interface SearchEntry {
    fun searchServices(): SearchVault
}

interface SearchVault : ModelVault {
    fun updateSearch(enabled: Boolean, activeId: String, allowPaid: Boolean, defaults: List<ModelInput>): Boolean
}

class SearchSnapshot(
    val items: List<ChatModel>, val enabled: Boolean, val activeId: String, val allowPaid: Boolean
) {
    internal companion object {
        val off = SearchSnapshot(emptyList(), false, "", false)
    }

    private val services = items.filter { it.enabled && (activeId.isEmpty() || it.providerId == activeId) }
    private val authorized = enabled && (activeId.isEmpty() || services.isNotEmpty())

    internal fun matches(current: SearchSnapshot): Boolean {
        if (!enabled && !current.enabled) return true
        return enabled == current.enabled && activeId == current.activeId && allowPaid == current.allowPaid &&
            items.size == current.items.size && items.indices.all { items[it].sameService(current.items[it]) }
    }

    internal fun workerConfig() = buildJsonObject {
        putJsonObject("settings") {
            put("webSearchEnabled", authorized)
            put("activeSearchProviderId", activeId)
            put("allowPaidSearchProviders", authorized && allowPaid)
        }
        putJsonArray("providers") {
            if (authorized) services.forEach { add(it.searchProvider()) }
        }
    }

    internal fun request(
        model: ChatModel, address: String, method: String, incoming: JsonObject
    ): NativeRequest? {
        if (!authorized || method != "POST") return null
        if (address == "$DEEPSEEK_BASE/tools/search" && model.officialDeepSeek()) {
            return model.authorizeSearch(address, incoming, "Authorization")
        }
        return services.firstNotNullOfOrNull { it.searchRequest(address, method, incoming) }
    }
}

internal fun ChatModel.officialDeepSeek() = baseUrl.startsWith("https://") &&
    baseUrl.removePrefix("https://").substringBefore('/').lowercase() in setOf("api.deepseek.com", "api.deepseek.com:443")

internal fun ChatModel.searchProvider(): JsonObject = buildJsonObject {
    put("id", providerId)
    put("name", providerName)
    put("presetId", presetId)
    put("baseUrl", baseUrl)
    put("enabled", enabled)
    put("type", protocol)
    put("requiresKey", requiresKey)
    put("apiKey", credentialRef)
}

private val jsonHeaders = setOf("content-type", "accept")

// 同一网关可能登记多个搜索账户。除了 URL 还要匹配当前请求引用的密钥。
internal fun ChatModel.searchRequest(url: String, method: String, incoming: JsonObject): NativeRequest? {
    if (!enabled || method != "POST" || !baseUrl.startsWith("https://")) return null
    val path = when (protocol) {
        "tavily", "exa" -> "/search"
        "firecrawl" -> "/v2/search"
        else -> return null
    }
    if (url != baseUrl + path) return null
    if (apiKey.isNotEmpty()) return authorizeSearch(url, incoming, if (protocol == "exa") "x-api-key" else "Authorization")
    if (requiresKey || protocol == "exa" || incoming.keys.any {
            it.equals("Authorization", true) || it.equals("x-api-key", true)
        }) return null
    val headers = incoming.forward(jsonHeaders)
    if (protocol == "tavily") {
        if (incoming["x-tavily-access-mode"]?.jsonPrimitive?.content != "keyless") return null
        headers["x-tavily-access-mode"] = "keyless"
    }
    return NativeRequest(url, headers)
}

private fun ChatModel.authorizeSearch(url: String, incoming: JsonObject, name: String): NativeRequest? {
    val header = incoming.entries.singleOrNull { it.key.equals(name, true) } ?: return null
    val prefix = if (name == "Authorization") "Bearer " else ""
    if (!apiKey.validHeader() || header.value.jsonPrimitive.content != prefix + credentialRef) return null
    return NativeRequest(url, incoming.forward(jsonHeaders) + (name to prefix + apiKey))
}
