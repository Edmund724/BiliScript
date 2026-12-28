package com.biliscript.mobile.settings

import androidx.compose.runtime.Immutable

@Immutable
internal data class ProviderForm(
    val id: String = "",
    val presetId: String = "custom",
    val name: String = "",
    val baseUrl: String = "",
    val protocol: String = "openai",
    val type: String = "",
    val model: String = "",
    val models: List<String> = emptyList(),
    val enabled: Boolean = true,
    val requiresKey: Boolean = true,
    val supportsTimestamps: Boolean = true,
    val streamingUrl: String = "",
    val streamingProtocol: String = "",
    val streamingLanguage: String = "",
    val streamingModel: String = ""
) {
    fun withProtocol(next: String, preset: ProviderItem?): ProviderForm {
        val urls = preset?.protocolBaseUrls.orEmpty()
        val followPreset = baseUrl.trim().trimEnd('/') == urls[protocol]
        return copy(protocol = next, baseUrl = if (followPreset) urls[next] ?: baseUrl else baseUrl)
    }

    fun isDeepSeekAsr(family: ProviderFamily): Boolean =
        family == ProviderFamily.ASR && (type == "deepseek-asr" || presetId == "deepseek-asr" || id == "deepseek-asr")

    fun isBcutAsr(family: ProviderFamily): Boolean = family == ProviderFamily.ASR && type == "bcut-asr"

    fun isCustomStream(family: ProviderFamily): Boolean = family == ProviderFamily.ASR && type == "custom-streaming"
}

internal fun ProviderItem.toForm() = ProviderForm(
    id = id,
    presetId = presetId,
    name = name,
    baseUrl = baseUrl,
    protocol = protocol ?: "openai",
    type = type.orEmpty(),
    model = model.orEmpty(),
    models = models,
    enabled = enabled,
    requiresKey = requiresKey,
    streamingUrl = streamingUrl,
    streamingProtocol = streamingProtocol,
    streamingLanguage = streamingLanguage,
    streamingModel = streamingModel,
    supportsTimestamps = supportsTimestamps ?: true
)

internal fun newProviderForm(
    family: ProviderFamily, preset: ProviderItem?, existingIds: Set<String>
): ProviderForm {
    val presetId = preset?.id ?: "custom"
    val base = if (presetId == "custom") family.wireValue + "-custom" else presetId.trim().ifEmpty { "custom" }
    var id = base
    var suffix = 2
    while (id in existingIds) id = "$base-${suffix++}"
    return (preset?.toForm() ?: ProviderForm()).copy(
        id = id,
        presetId = presetId,
        name = if (presetId == "custom") "" else preset?.name.orEmpty(),
        type = preset?.type ?: when (family) {
            ProviderFamily.AI -> ""
            ProviderFamily.ASR -> "openai-transcriptions"
            ProviderFamily.SEARCH -> "tavily"
        },
        enabled = true
    )
}

@Immutable
internal data class ProviderFailure(val title: String, val message: String)

@Immutable
internal data class ProviderEditorStatus(
    val loading: Boolean,
    val loadError: String?,
    val isEditing: Boolean,
    val isDirty: Boolean,
    val hasSavedKey: Boolean,
    val isTencent: Boolean,
    val baseUrlError: String?,
    val baseUrlChangedWithSavedKey: Boolean,
    val idError: String?,
    val modelMissing: Boolean,
    val testing: Boolean,
    val testPassed: Boolean,
    val testFailure: ProviderFailure?,
    val canTest: Boolean,
    val fetchingModels: Boolean,
    val remoteModelsFailure: ProviderFailure?,
    val saving: Boolean,
    val saveError: String?,
    val canSave: Boolean
)
