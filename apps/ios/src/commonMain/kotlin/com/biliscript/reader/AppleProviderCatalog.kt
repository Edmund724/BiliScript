package com.biliscript.reader

import com.biliscript.mobile.settings.*
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.*

class ModelInput(
    val position: Int, val endpoint: String, val name: String,
    val replacementKey: String, val enableCostGuard: Boolean,
    val providerId: String, val providerName: String, val presetId: String, val wireProtocol: String,
    val models: List<String>, val enabled: Boolean, val requiresKey: Boolean, val supportsTimestamps: Boolean,
    private val removal: ChatModel? = null
) {
    val clearSavedKey get() = removal != null

    // 编辑期间其他入口可能重新读取过钥匙串。清除前还要核对用户最初看到的那条记录。
    fun canClearKey(current: ChatModel, transcription: Boolean): Boolean {
        val original = removal ?: return false
        val protocol = if (transcription) current.recognitionType else current.protocol
        return position >= 0 && replacementKey.isEmpty() && original.apiKey.isNotEmpty() &&
            original.sameService(current) && original.providerName == current.providerName &&
            providerId == current.providerId && endpoint == current.baseUrl && presetId == current.presetId &&
            wireProtocol == protocol && requiresKey == current.requiresKey && (!requiresKey || !enabled)
    }
}

class SavedModels(
    val items: List<ChatModel>, selected: Int, val references: List<ChatModel>, val search: SearchSnapshot?,
    val chatThinkingLevel: String?, val automaticRecognition: Boolean,
    val enableCostGuard: Boolean = items.any { it.enableCostGuard }
) {
    constructor(
        items: List<ChatModel>, selected: Int, references: List<ChatModel>, search: SearchSnapshot?, chatThinkingLevel: String?
    ) : this(items, selected, references, search, chatThinkingLevel, false)

    constructor(items: List<ChatModel>, selected: Int, references: List<ChatModel>, search: SearchSnapshot?) :
        this(items, selected, references, search, null)

    constructor(items: List<ChatModel>, selected: Int, references: List<ChatModel> = emptyList()) :
        this(items, selected, references, null)

    val selected = if (automaticRecognition) items.indexOfFirst { it.usable } else selected

    private val ChatModel.usable get() = enabled && name in models && (!requiresKey || apiKey.isNotBlank())

    internal val current = items.getOrNull(this.selected)?.takeIf { it.usable }
        ?.withPreferences(search ?: SearchSnapshot.off, chatThinkingLevel, buildJsonArray {
            items.forEach { provider ->
                // 菜单只需要知道密钥是否存在，不能以其他模型的凭据引用发起请求。
                val marker = if (provider.apiKey.isEmpty()) "" else "present"
                add(JsonObject(provider.workerProvider() + ("apiKey" to JsonPrimitive(marker))))
            }
        }, enableCostGuard)

    // 切换默认模型或思考档位只影响下次提问。撤销原授权后，不得让旧请求继续调用服务。
    internal fun permits(previous: ChatModel): Boolean {
        val row = items.singleOrNull { it.providerId == previous.providerId } ?: return false
        return row.enabled && previous.name in row.models && (!row.requiresKey || row.apiKey.isNotBlank()) &&
            previous.sameAuthority(row, enableCostGuard) && previous.search.matches(search ?: SearchSnapshot.off)
    }
}

interface ModelVault {
    fun readModels(): SavedModels?
    fun requestModels(): SavedModels?
    fun previewModel(input: ModelInput): ChatModel?
    fun saveModel(input: ModelInput, updateCostGuard: Boolean, preserveSelection: Boolean): Boolean
    fun setCostGuard(enabled: Boolean): Boolean
    fun setModelEnabled(providerId: String, enabled: Boolean): Boolean
    fun selectModel(position: Int): Boolean
    fun selectChatChoice(providerId: String, model: String, thinkingLevel: String?): Boolean
    fun removeModel(position: Int): Boolean
}

// 试连可以使用未保存的输入，但不能继续借用编辑页打开时已被撤销的凭据。
internal class ProbeAuthorization(
    private val vault: ModelVault, private val saved: SavedModels, private val draft: ChatModel,
    private val recognition: RecognitionSnapshot?
) {
    fun current(): Boolean {
        val fresh = vault.requestModels() ?: return false
        val original = saved.items.singleOrNull { it.providerId == draft.providerId }
        val row = fresh.items.singleOrNull { it.providerId == draft.providerId }
        if (original?.sameService(row) == false || original == null && row != null) return false
        return recognition == null || recognition.matches(RecognitionSnapshot(draft, fresh.references))
    }
}

@Serializable
internal data class ModelCatalog(val options: SettingsOptions, val presets: List<ProviderItem>) {
    val editablePresets get() = presets.filterNot {
        it.id == options.siliconFlowTranslateProviderId || it.type == "custom-streaming"
    }
}

private val catalogJson = Json { ignoreUnknownKeys = true }

internal suspend fun CoreReader.readModelCatalog(family: ProviderFamily = ProviderFamily.AI): ModelCatalog = catalogJson.decodeFromString(
    evaluateWorker(buildJsonObject { put("family", family.wireValue) }, """
        const {settings} = biliscriptCore;
        const options = await settings.getSettingsOptions();
        const presets = await settings.listPresets(input.family);
        return JSON.stringify({options, presets});
    """)
)

internal suspend fun CoreReader.searchDefaults(): List<ModelInput> {
    val result = evaluateWorker(buildJsonObject {}, """
        return JSON.stringify(await biliscriptCore.settings.listProviders("search"));
    """)
    return catalogJson.decodeFromString<List<ProviderItem>>(result).map {
        require(!it.requiresKey && !it.hasSavedKey)
        it.newDraft(emptySet(), ProviderFamily.SEARCH).copy(presetId = it.presetId)
            .input(-1, null, "", false, ProviderFamily.SEARCH)
    }
}

// 编辑器独占临时 worker。saveProviders 会替换整个服务列表，不能在阅读或转写会话上执行。
internal suspend fun CoreReader.checkProvider(
    model: ChatModel, family: ProviderFamily = ProviderFamily.AI, references: List<ChatModel> = emptyList(),
    clearSavedKey: Boolean = false
): ProviderItem {
    val cleared = clearSavedKey && !model.enabled && model.apiKey.isEmpty()
    if (family == ProviderFamily.SEARCH) {
        val result = evaluateWorker(model.searchProvider(), """
            const [row] = await biliscriptCore.settings.saveProviders("search", [input]);
            return JSON.stringify(row);
        """)
        val row = catalogJson.decodeFromString<ProviderItem>(result)
        require(row.id == model.providerId && row.baseUrl == model.baseUrl && row.type == model.protocol &&
            row.enabled == model.enabled && row.requiresKey == model.requiresKey && (!row.requiresKey || row.hasSavedKey || cleared))
        return row
    }
    if (family == ProviderFamily.ASR) {
        val result = evaluateWorker(buildJsonObject {
            put("recognition", RecognitionSnapshot(model, references).workerConfig())
        }, """
            $INSTALL_RECOGNITION
            try {
                return JSON.stringify((await biliscriptCore.settings.listProviders("asr"))[0]);
            } finally { await restoreRecognition(); }
        """)
        val row = catalogJson.decodeFromString<ProviderItem>(result)
        require(row.id == model.providerId && row.baseUrl == model.baseUrl && row.type == model.recognitionType &&
            row.model == model.name && row.enabled == model.enabled && (row.hasSavedKey || row.type == "bcut-asr" || cleared))
        return row
    }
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

internal fun ChatModel.providerItem(family: ProviderFamily, hasKey: Boolean = apiKey.isNotEmpty()) = ProviderItem(
    id = providerId, name = providerName, baseUrl = baseUrl, presetId = presetId,
    type = when (family) {
        ProviderFamily.AI -> null
        ProviderFamily.ASR -> recognitionType
        ProviderFamily.SEARCH -> protocol
    },
    enabled = enabled, requiresKey = requiresKey, hasSavedKey = hasKey, protocol = protocol,
    model = name, models = models, supportsTimestamps = supportsTimestamps
)

internal fun ChatModel.draft(family: ProviderFamily = ProviderFamily.AI) = providerItem(family).toForm()

internal fun ProviderItem.newDraft(ids: Set<String>, family: ProviderFamily = ProviderFamily.AI): ProviderForm {
    val draft = newProviderForm(family, this, ids)
    if (family != ProviderFamily.ASR) return draft
    // 预设同时包含 Android 实时字幕参数，Apple 宿主只消费批量转写配置。
    return draft.copy(
        model = if (id == "custom") "whisper-1" else draft.model,
        streamingUrl = "", streamingProtocol = "", streamingModel = "", streamingLanguage = ""
    )
}

internal fun ProviderForm.input(
    index: Int, preferred: String?, key: String, costGuard: Boolean, family: ProviderFamily = ProviderFamily.AI,
    removal: ChatModel? = null
): ModelInput {
    val chat = family == ProviderFamily.AI
    val selected = if (chat) preferred?.takeIf { it in models } ?: models.firstOrNull().orEmpty() else model.trim()
    return ModelInput(
        index, baseUrl.trim().trimEnd('/'), selected, key, costGuard,
        id.trim(), name.trim().ifEmpty { selected.ifEmpty { type } }, presetId, if (chat) protocol else type,
        when (family) {
            ProviderFamily.AI -> models
            ProviderFamily.ASR -> listOf(selected)
            ProviderFamily.SEARCH -> emptyList()
        }, enabled && (removal == null || !requiresKey), requiresKey, supportsTimestamps, removal
    )
}

internal fun ChatModel.alternateListUrl(preset: ProviderItem?): String? {
    if (protocol != "anthropic" || preset?.id != presetId || preset.protocolBaseUrls["anthropic"] != baseUrl) return null
    val address = preset.protocolBaseUrls["openai"]?.takeIf { it.isNotBlank() } ?: return null
    return modelListUrl(address).takeUnless { it == modelsUrl }
}
