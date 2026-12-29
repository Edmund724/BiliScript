package com.biliscript.reader

import com.biliscript.mobile.core.ServiceAuthority
import kotlinx.serialization.json.*
import kotlin.uuid.Uuid

class ChatModel(
    val baseUrl: String, val name: String, internal val apiKey: String, val enableCostGuard: Boolean,
    val providerId: String, val providerName: String, val presetId: String, val protocol: String,
    val models: List<String>, val enabled: Boolean, val requiresKey: Boolean,
    val supportsTimestamps: Boolean = true, revision: String? = null
) {
    constructor(baseUrl: String, name: String, apiKey: String, enableCostGuard: Boolean = false) :
        this(baseUrl, name, apiKey, enableCostGuard, "ios-model", name, "custom", "openai",
            listOfNotNull(name.takeIf { it.isNotBlank() }), true, true)

    // 队列只保留本次启用的身份，不留账号、端点或密钥副本。
    internal val activation = Any()
    internal val authority = ServiceAuthority(providerId, baseUrl, presetId, protocol, enabled, requiresKey, revision)
    internal val translationProfile by lazy { TranslationProfile(this) }
    internal var forSubtitles = false
        private set
    internal val modelsUrl get() = modelListUrl()
    internal val credentialRef = if (apiKey.isEmpty()) "" else Uuid.random().toString()
    internal var search = SearchSnapshot.off
        private set
    internal var thinkingLevel: String? = null
        private set
    internal var menuProviders = JsonArray(emptyList())
        private set

    internal fun withPreferences(
        snapshot: SearchSnapshot, level: String? = thinkingLevel, providers: JsonArray = menuProviders,
        costGuard: Boolean = enableCostGuard
    ) = ChatModel(
        baseUrl, name, apiKey, costGuard, providerId, providerName, presetId, protocol,
        models, enabled, requiresKey, supportsTimestamps, authority.revision
    ).also {
        it.search = snapshot
        it.thinkingLevel = level
        it.menuProviders = providers
    }

    internal fun subtitleModel(model: String, costGuard: Boolean = enableCostGuard) = ChatModel(
        baseUrl, model, apiKey, costGuard, providerId, providerName, presetId, protocol,
        listOf(model), enabled, requiresKey, revision = authority.revision
    ).also { it.forSubtitles = true }

    internal fun sameAuthority(current: ChatModel, costGuard: Boolean = current.enableCostGuard) =
        authority == current.authority && apiKey == current.apiKey &&
            enableCostGuard == costGuard && forSubtitles == current.forSubtitles

    internal fun sameService(current: ChatModel?) = current != null && sameAuthority(current) &&
        name == current.name && models == current.models && supportsTimestamps == current.supportsTimestamps

    internal fun matches(current: ChatModel?) = current != null && sameService(current) &&
        thinkingLevel == current.thinkingLevel && menuProviders == current.menuProviders && search.matches(current.search)
}

// 仅将当前账户的凭据引用交给 worker。原生请求在核对任务、终点和请求头后换成真实密钥。
internal fun ChatModel.workerProvider(): JsonObject = buildJsonObject {
    put("id", providerId)
    put("name", providerName)
    put("presetId", presetId)
    put("baseUrl", baseUrl)
    put("model", name)
    putJsonArray("models") { models.forEach { add(it) } }
    put("protocol", protocol)
    put("apiKey", credentialRef)
    put("enabled", enabled)
    put("requiresKey", requiresKey)
}

// core 的 probe 在 HTTP 成功后即停止读取，独立试连还须识别被代理替换的登录页和 200 错误页。
internal const val MODEL_PROBE = """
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
        if (!test.ok) throw new Error("连接测试失败");
    } finally {
        http.request = request;
    }
    return "[]";
"""
