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
    val preferences = data.getValue("settings").jsonObject
    val text = evaluateWorker(preferences, """
        const backup = JSON.parse(await biliscriptCore.settings.exportSettings());
        backup.settings = Object.fromEntries(Object.entries(backup.settings)
            .filter(([key, value]) => value === input[key]));
        const {ai, asr, search} = backup.providers;
        backup.providers = search.length ? {ai, asr, search} : {ai, asr};
        delete backup.slashSkills;
        return JSON.stringify(backup, null, 2) + "\n";
    """, backupSettings(data))
    require(text.encodeToByteArray().size <= BACKUP_BYTES)
    val date = text.asObject().string("exportedAt").substringBefore('T')
    return ReaderFile("biliscript-config-$date.json", text)
}

private fun backupSettings(data: JsonObject): WorkerSettings {
    val defaults = data["settings"]?.jsonObject.orEmpty() + ("searchPresetsAutoActivated" to JsonPrimitive(true))
    return WorkerSettings(JsonObject(data + ("settings" to JsonObject(defaults))))
}

// 临时目录只提供协议、地址和模型，避免将备份中的密钥带进可用性判断。
internal suspend fun CoreReader.eligibleChatIds(rows: List<JsonObject>): Set<String> {
    val fields = setOf("id", "presetId", "baseUrl", "protocol", "models")
    val catalog = buildJsonObject {
        putJsonArray("rows") { rows.forEach { row -> add(JsonObject(row.filterKeys { it in fields })) } }
    }
    val ids = evaluateWorker(catalog, """
        const choices = await biliscriptCore.settings.saveProviders("ai", input.rows);
        return JSON.stringify(choices.filter(row => row.defaultAvailable).map(row => row.id));
    """, WorkerSettings())
    return Json.decodeFromString(ids)
}

internal suspend fun CoreReader.previewBackup(saved: ConfigurationSnapshot, text: String): BackupPreview {
    require(text.encodeToByteArray().size <= BACKUP_BYTES)
    val snapshot = backupSettings(JsonObject(emptyMap()))
    val result = evaluateWorker(buildJsonObject { put("text", text) }, """
        return JSON.stringify(await biliscriptCore.settings.importSettings(input.text));
    """, snapshot).asObject()
    val config = snapshot.config
    val rows = config.getValue("ai").jsonArray.map { it.jsonObject }
    val eligible = eligibleChatIds(rows)
    val source = (text.asObject()["settings"] as? JsonObject).orEmpty()
    val explicit = config.getValue("settings").jsonObject.filter { (name, value) ->
        value == source[name] || name == "downloadFormat" && name !in source && value == source["defaultSubtitleExportFormat"]
    }
    return saved.preview(buildJsonObject {
        put("settings", JsonObject(explicit))
        put("ai", JsonArray(rows.filter { it.string("id") in eligible }))
        put("asr", config.getValue("asr"))
        put("search", config.getValue("search"))
        put("skippedSearchProviders", result.getValue("skippedSearchProviders"))
    })
}
