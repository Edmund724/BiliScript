package com.biliscript.reader

import com.biliscript.mobile.settings.ProviderFamily
import com.biliscript.mobile.core.JsRuntimePort
import kotlinx.coroutines.*
import kotlinx.serialization.json.*

internal const val BACKUP_BYTES = 1024 * 1024

// 配置预览独占内存存储。既不绑定网络，也不接入阅读会话、对话记录或登录账号。
@OptIn(DelicateCoroutinesApi::class, ExperimentalCoroutinesApi::class)
internal suspend fun <T> withConfigurationWorker(
    load: () -> String, platform: (JsRuntimePort) -> Unit, block: suspend CoreReader.() -> T
): T {
    val source = object : ReaderSource {
        override val link: String? = null
        override val model: ChatModel? = null
        override val idle = true
        override fun loadSource() = load()
        override fun bind(js: JsRuntimePort, generationModel: () -> ChatModel) = Unit
    }
    val thread = newSingleThreadContext("BiliScript-Configuration")
    try {
        val reader = CoreReader(thread, source, platform)
        try {
            return reader.block()
        } finally {
            withContext(NonCancellable) { reader.close() }
        }
    } finally {
        thread.close()
    }
}

internal fun ChatModel.configurationRow(family: ProviderFamily): JsonObject {
    val row = when (family) {
        ProviderFamily.AI -> workerProvider()
        ProviderFamily.ASR -> RecognitionSnapshot(this).workerConfig().getValue("service").jsonObject
        ProviderFamily.SEARCH -> searchProvider()
    }
    return JsonObject(row + ("apiKey" to JsonPrimitive("")))
}

private fun ConfigurationSnapshot.redacted(appearance: AppearancePatch, defaults: List<ModelInput>): JsonObject {
    val items = chat.items + transcription.items + search.items
    val secrets = items.flatMap { it.apiKey.credentialParts(it.protocol) + it.credentialRef }.filter(String::isNotEmpty)
    require(items.all { item ->
        (listOf(item.baseUrl, item.providerId, item.providerName, item.presetId, item.protocol, item.name) + item.models)
            .none { field -> secrets.any { it in field } }
    })
    return buildJsonObject {
        putJsonObject("settings") {
            exportPreferences(appearance).forEach { (key, value) -> put(key, value) }
            if (chat.enableCostGuard) put("enableCostGuard", true)
            chat.current?.let {
                put("defaultModel", it.providerId)
                put("defaultAiModel", it.name)
            }
            transcription.items.getOrNull(transcription.selected)?.takeIf { it.enabled && !transcription.automaticRecognition }?.let {
                put("activeAsrProviderId", it.providerId)
            }
        }
        putJsonArray("ai") { chat.items.forEach { add(it.configurationRow(ProviderFamily.AI)) } }
        putJsonArray("asr") { transcription.items.forEach { add(it.configurationRow(ProviderFamily.ASR)) } }
        putJsonArray("search") {
            search.items.filterNot { item ->
                item.apiKey.isEmpty() && defaults.any {
                    it.providerId == item.providerId && it.providerName == item.providerName &&
                        it.presetId == item.presetId && it.endpoint == item.baseUrl && it.wireProtocol == item.protocol &&
                        it.enabled == item.enabled && it.requiresKey == item.requiresKey
                }
            }.forEach { add(it.configurationRow(ProviderFamily.SEARCH)) }
        }
    }
}

internal suspend fun CoreReader.exportBackup(
    saved: ConfigurationSnapshot, appearance: AppearancePatch = saved.local.appearance()
): ReaderFile {
    val defaults = if (saved.search.items.any { !it.requiresKey }) searchDefaults() else emptyList()
    val data = saved.redacted(appearance, defaults)
    require(data.getValue("ai").jsonArray.isNotEmpty() || data.getValue("asr").jsonArray.isNotEmpty() ||
        data.getValue("search").jsonArray.isNotEmpty() || data.getValue("settings").jsonObject.isNotEmpty())
    val text = evaluateWorker(data, """
        const {settings, storage} = biliscriptCore;
        await storage.set("local", "androidConfig", {
            ...input, settings: {...input.settings, searchPresetsAutoActivated: true}
        });
        const backup = JSON.parse(await settings.exportSettings());
        backup.settings = Object.fromEntries(Object.entries(backup.settings)
            .filter(([key, value]) => value === input.settings[key]));
        const {ai, asr, search} = backup.providers;
        backup.providers = search.length ? {ai, asr, search} : {ai, asr};
        delete backup.slashSkills;
        return JSON.stringify(backup, null, 2) + "\n";
    """)
    require(text.encodeToByteArray().size <= BACKUP_BYTES)
    val date = text.asObject().string("exportedAt").substringBefore('T')
    return ReaderFile("biliscript-config-$date.json", text)
}

// 让核心判断 id、预设与模型是否可用于对话。临时列表不含密钥，宿主仍使用原始启停状态。
internal const val ELIGIBLE_CHAT_ROWS = """
    async function chatIds(rows) {
        const catalog = rows.map(({id, presetId, baseUrl, protocol, models}) =>
            ({id, presetId, baseUrl, protocol, models, apiKey:""}));
        const choices = await settings.saveProviders("ai", catalog);
        return new Set(choices.filter(row => row.defaultAvailable).map(row => row.id));
    }
"""

internal suspend fun CoreReader.previewBackup(saved: ConfigurationSnapshot, text: String): BackupPreview {
    require(text.encodeToByteArray().size <= BACKUP_BYTES)
    val config = evaluateWorker(buildJsonObject { put("text", text) }, """
        const {settings, storage} = biliscriptCore;
        await storage.set("local", "androidConfig", {settings: {searchPresetsAutoActivated: true}});
        const {skippedSearchProviders} = await settings.importSettings(input.text);
        const {ai, asr, search, settings: normalized} = await storage.get("local", "androidConfig");
        const source = JSON.parse(input.text);
        const explicit = Object.fromEntries(Object.entries(normalized).filter(([key, value]) =>
            value === source.settings?.[key]));
        if (!Object.hasOwn(source.settings ?? {}, "downloadFormat") &&
            normalized.downloadFormat === source.settings?.defaultSubtitleExportFormat && normalized.downloadFormat) {
            explicit.downloadFormat = normalized.downloadFormat;
        }
        $ELIGIBLE_CHAT_ROWS
        const ids = await chatIds(ai);
        return JSON.stringify({ai: ai.filter(item => ids.has(item.id)), asr, search, settings: explicit, skippedSearchProviders});
    """)
    return saved.preview(config.asObject())
}
