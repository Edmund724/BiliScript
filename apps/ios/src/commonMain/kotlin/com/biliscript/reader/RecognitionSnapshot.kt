package com.biliscript.reader

import kotlinx.serialization.json.*

internal const val TENCENT_STANDARD = "https://asr.tencentcloudapi.com"
internal const val TENCENT_FLASH = "https://asr.cloud.tencent.com"
internal const val BCUT_BASE = "https://member.bilibili.com/x/bcut/rubick-interface"
internal const val DEEPSEEK_BASE = "https://api.deepseek.com/v1"

// 首版转写和聊天共用 OpenAI 模型记录。
internal val ChatModel.recognitionType get() = if (protocol == "openai") "openai-transcriptions" else protocol

internal class RecognitionSnapshot(
    val service: ChatModel?, ai: List<ChatModel> = emptyList(),
    val language: String = "auto", val paidConfirmed: Boolean = false
) {
    internal val deepSeek = ai.firstOrNull {
        it.enabled && it.presetId == "deepseek" &&
            it.baseUrl.startsWith("https://") && it.baseUrl.removePrefix("https://").substringBefore('/').lowercase() in
            setOf("api.deepseek.com", "api.deepseek.com:443")
    }?.takeIf { it.apiKey.isNotBlank() && (service == null || service.recognitionType == "deepseek-asr") }

    fun matches(other: RecognitionSnapshot) = language == other.language &&
        (service?.matches(other.service) ?: (other.service == null)) &&
        (deepSeek?.matches(other.deepSeek) ?: (other.deepSeek == null))

    fun workerConfig() = buildJsonObject {
        put("language", language)
        put("paidConfirmed", paidConfirmed)
        putJsonArray("ai") { deepSeek?.let { add(it.workerProvider()) } }
        service?.let { item ->
            putJsonObject("service") {
                put("id", item.providerId)
                put("name", item.providerName)
                put("presetId", item.presetId)
                put("type", item.recognitionType)
                put("baseUrl", item.baseUrl)
                put("model", item.name)
                put("enabled", item.enabled)
                put("requiresKey", item.requiresKey)
                put("supportsTimestamps", item.supportsTimestamps)
                put("apiKey", when (item.recognitionType) {
                    "bcut-asr", "deepseek-asr" -> ""
                    "tencent-asr" -> item.tencentReferences()
                    else -> item.credentialRef
                })
            }
        }
    }
}

// 一个 worker 内同时存在阅读配置和临时上传任务。调用方在 finally 中恢复先前的完整配置。
internal const val INSTALL_RECOGNITION = """
    const recognition = input.recognition;
    const providerId = recognition.service?.id;
    const previousConfig = await biliscriptCore.storage.get("local", "androidConfig");
    async function restoreRecognition() {
        if (previousConfig === undefined) await biliscriptCore.storage.remove("local", "androidConfig");
        else await biliscriptCore.storage.set("local", "androidConfig", previousConfig);
    }
    try {
        await biliscriptCore.storage.set("local", "androidConfig", { ...previousConfig, ai: [], asr: [] });
        await biliscriptCore.settings.saveProviders("ai", recognition.ai);
        await biliscriptCore.settings.saveProviders("asr", recognition.service ? [recognition.service] : []);
        await biliscriptCore.settings.saveSettings({
            activeAsrProviderId: providerId || "", asrLanguage: recognition.language,
            asrSiliconFlowPaidConfirmed: recognition.paidConfirmed === true
        });
    } catch (error) {
        await restoreRecognition();
        throw error;
    }
"""
