package com.biliscript.reader

import com.biliscript.mobile.settings.*
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.*

class ModelInput(
    val position: Int, val endpoint: String, val name: String,
    val replacementKey: String, val enableCostGuard: Boolean,
    val providerId: String, val providerName: String, val presetId: String, val wireProtocol: String,
    val models: List<String>, val enabled: Boolean, val requiresKey: Boolean
) {
    constructor(position: Int, endpoint: String, name: String, replacementKey: String, enableCostGuard: Boolean) :
        this(position, endpoint.trim().trimEnd('/'), name.trim(), replacementKey, enableCostGuard, "ios-transcription", name.trim(),
            "custom", "openai", listOf(name.trim()), true, true)
}

class SavedModels(val items: List<ChatModel>, val selected: Int) {
    internal val current get() = items.getOrNull(selected)?.takeIf { it.enabled && it.name in it.models }
}

interface ModelVault {
    fun readModels(): SavedModels?
    fun previewModel(input: ModelInput): ChatModel?
    fun saveModel(input: ModelInput): Boolean
    fun selectModel(position: Int): Boolean
    fun removeModel(position: Int): Boolean
}

@Serializable
internal data class ModelCatalog(val options: SettingsOptions, val presets: List<ProviderItem>)

private val catalogJson = Json { ignoreUnknownKeys = true }

internal suspend fun CoreReader.readModelCatalog(): ModelCatalog = catalogJson.decodeFromString(
    evaluateWorker(buildJsonObject {}, """
        const {settings} = biliscriptCore;
        const options = await settings.getSettingsOptions();
        const presets = await settings.listPresets("ai");
        return JSON.stringify({options, presets});
    """)
)

// 编辑器独占临时 worker。saveProviders 会替换整个服务列表，不能在阅读或转写会话上执行。
internal suspend fun CoreReader.checkProvider(model: ChatModel): ProviderItem {
    val result = evaluateWorker(model.workerProvider(), """
        const [row] = await biliscriptCore.settings.saveProviders("ai", [input]);
        return JSON.stringify(row);
    """)
    val row = catalogJson.decodeFromString<ProviderItem>(result)
    require(row.id == model.providerId && row.baseUrl == model.baseUrl && row.protocol == model.protocol &&
        row.presetId == model.presetId && row.models == model.models && row.enabled == model.enabled &&
        row.requiresKey == model.requiresKey && (!row.enabled || row.chatAvailable))
    return row
}

internal fun ChatModel.draft() = ProviderForm(
    id = providerId, name = providerName, presetId = presetId, baseUrl = baseUrl, protocol = protocol,
    models = models, enabled = enabled, requiresKey = requiresKey
)

internal fun ProviderItem.newDraft(ids: Set<String>): ProviderForm {
    val base = if (id == "custom") "ai-custom" else id
    val identifier = generateSequence(1) { it + 1 }.map { if (it == 1) base else "$base-$it" }.first { it !in ids }
    return ProviderForm(
        id = identifier, name = if (id == "custom") "" else name, presetId = id, baseUrl = baseUrl,
        protocol = protocol ?: "openai", models = models, requiresKey = requiresKey
    )
}

internal fun ProviderForm.input(
    index: Int, preferred: String?, key: String, costGuard: Boolean
): ModelInput {
    val selected = preferred?.takeIf { it in models } ?: models.firstOrNull().orEmpty()
    return ModelInput(
        index, baseUrl.trim().trimEnd('/'), selected, key, costGuard,
        id.trim(), name.trim().ifEmpty { selected }, presetId, protocol, models, enabled, requiresKey
    )
}

internal fun ChatModel.alternateListUrl(preset: ProviderItem?): String? {
    if (protocol != "anthropic" || preset?.id != presetId || preset.protocolBaseUrls["anthropic"] != baseUrl) return null
    val address = preset.protocolBaseUrls["openai"]?.takeIf { it.isNotBlank() } ?: return null
    return modelListUrl(address).takeUnless { it == modelsUrl }
}
