package com.biliscript.reader

import com.dokar.quickjs.QuickJs
import kotlinx.coroutines.*
import kotlinx.serialization.json.*

internal const val BACKUP_BYTES = 1024 * 1024

// 配置预览独占内存存储。既不绑定网络，也不接入阅读会话、对话记录或登录账号。
@OptIn(DelicateCoroutinesApi::class, ExperimentalCoroutinesApi::class)
internal suspend fun <T> withConfigurationWorker(
    load: () -> String, platform: (QuickJs) -> Unit, block: suspend CoreReader.() -> T
): T {
    val source = object : ReaderSource {
        override val link: String? = null
        override val model: ChatModel? = null
        override val idle = true
        override fun loadSource() = load()
        override fun bind(js: QuickJs, generationModel: () -> ChatModel) = Unit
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

internal fun ChatModel.configurationRow(chat: Boolean): JsonObject {
    val row = if (chat) workerProvider() else RecognitionSnapshot(this).workerConfig().getValue("service").jsonObject
    return JsonObject(row + ("apiKey" to JsonPrimitive("")))
}

private fun ConfigurationSnapshot.redacted(appearance: AppearancePatch): JsonObject {
    val items = chat.items + transcription.items
    val secrets = items.flatMap { it.apiKey.credentialParts(it.protocol) + it.credentialRef }.filter(String::isNotEmpty)
    require(items.all { item ->
        (listOf(item.baseUrl, item.providerId, item.providerName, item.presetId, item.protocol, item.name) + item.models)
            .none { field -> secrets.any { it in field } }
    })
    return buildJsonObject {
        putJsonObject("settings") {
            appearance.fields().forEach { (key, value) -> put(key, value) }
            chat.current?.let {
                put("defaultModel", it.providerId)
                put("defaultAiModel", it.name)
                if (it.enableCostGuard) put("enableCostGuard", true)
            }
            transcription.items.getOrNull(transcription.selected)?.takeIf { it.enabled }?.let {
                put("activeAsrProviderId", it.providerId)
            }
        }
        putJsonArray("ai") { chat.items.forEach { add(it.configurationRow(true)) } }
        putJsonArray("asr") { transcription.items.forEach { add(it.configurationRow(false)) } }
    }
}

internal suspend fun CoreReader.exportBackup(saved: ConfigurationSnapshot, appearance: AppearancePatch): ReaderFile {
    val data = saved.redacted(appearance)
    require(data.getValue("ai").jsonArray.isNotEmpty() || data.getValue("asr").jsonArray.isNotEmpty() ||
        data.getValue("settings").jsonObject.isNotEmpty())
    val text = evaluateWorker(data, """
        const {settings, storage} = biliscriptCore;
        await storage.set("local", "androidConfig", {
            ...input, settings: {...input.settings, searchPresetsAutoActivated: true}
        });
        const backup = JSON.parse(await settings.exportSettings());
        backup.settings = Object.fromEntries(Object.entries(backup.settings)
            .filter(([key, value]) => value === input.settings[key]));
        const {ai, asr} = backup.providers;
        backup.providers = {ai, asr};
        delete backup.slashSkills;
        return JSON.stringify(backup, null, 2) + "\n";
    """)
    require(text.encodeToByteArray().size <= BACKUP_BYTES)
    val date = text.asObject().string("exportedAt").substringBefore('T')
    return ReaderFile("biliscript-config-$date.json", text)
}

internal suspend fun CoreReader.previewBackup(saved: ConfigurationSnapshot, text: String): BackupPreview {
    require(text.encodeToByteArray().size <= BACKUP_BYTES)
    val config = evaluateWorker(buildJsonObject { put("text", text) }, """
        const {settings, storage} = biliscriptCore;
        await storage.set("local", "androidConfig", {settings: {searchPresetsAutoActivated: true}});
        await settings.importSettings(input.text);
        const {ai, asr, settings: normalized} = await storage.get("local", "androidConfig");
        const source = JSON.parse(input.text);
        const explicit = Object.fromEntries(Object.entries(normalized).filter(([key, value]) =>
            value === source.settings?.[key]));
        const ids = new Set(source.providers?.ai?.map?.(item => item?.id));
        return JSON.stringify({ai: ai.filter(item => ids.has(item.id)), asr, settings: explicit});
    """)
    return saved.preview(config.asObject())
}
