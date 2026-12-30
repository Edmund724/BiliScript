package com.biliscript.mobile.core

import com.biliscript.mobile.settings.SettingsOption
import com.biliscript.mobile.settings.SpeechEditorOptions
import com.biliscript.mobile.settings.SpeechForm
import com.biliscript.mobile.settings.SpeechPreset
import com.biliscript.mobile.settings.SpeechProvider
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.put

internal data class SpeechSettingsSnapshot(
    val activeId: String,
    val systemVoice: String,
    val rate: Double,
    val volume: Double,
    val providerRows: List<JsonObject>,
    val presetRows: List<JsonObject>,
    val presetsByKind: Map<String, JsonObject>,
    val providers: List<SpeechProvider>,
    val presets: List<SpeechPreset>
) {
    fun presetFor(row: JsonObject): JsonObject = presetsByKind.getValue(row.optRawString("kind").orEmpty())
}

internal fun speechVoiceLabel(preset: JsonObject, voice: String): String {
    val labels = preset["voiceLabels"] as? JsonObject
    return labels?.optNonBlankString(voice) ?: voice
}

internal fun speechProviderAddress(
    kind: String,
    baseUrl: String,
    presetBaseUrl: String = ""
): String {
    val trimmed = baseUrl.trim()
    return when (kind) {
        "sambert" -> trimmed.ifEmpty { "dashscope.aliyuncs.com" }
        "azure" -> trimmed
        else -> {
            val raw = trimmed.ifEmpty { presetBaseUrl.trim() }
            extractUrlDisplayHost(raw).ifBlank { raw }
        }
    }
}

internal fun decodeSpeechProvider(
    row: JsonObject,
    preset: JsonObject,
    uploadNotice: String = ""
): SpeechProvider {
    val kind = row.optRawString("kind").orEmpty()
    val baseUrl = row.optRawString("baseUrl").orEmpty()
    val presetBaseUrl = preset.optRawString("baseUrl").orEmpty()
    return SpeechProvider(
        id = row.optRawString("id").orEmpty(),
        kind = kind,
        name = row.optRawString("name").orEmpty(),
        address = speechProviderAddress(kind, baseUrl, presetBaseUrl),
        voice = speechVoiceLabel(preset, row.optRawString("voice").orEmpty()),
        quota = preset.optRawString("quota").orEmpty(),
        hasKey = row.optBooleanOrFalse("hasKey"),
        uploadNotice = uploadNotice,
        normalizeNumbers = row.optBooleanOrFalse("normalizeNumbers"),
        desktopOnly = row.optBooleanOrFalse("desktopOnly"),
        instructions = row.optRawString("instructions").orEmpty()
    )
}

internal fun decodeSpeechSettings(
    data: JsonObject,
    uploadNotice: String = ""
): SpeechSettingsSnapshot {
    val providerRows = (data["providers"] as? JsonArray).orEmpty().mapNotNull { it as? JsonObject }
    val presetRows = (data["presets"] as? JsonArray).orEmpty().mapNotNull { it as? JsonObject }
    val presetsByKind = LinkedHashMap<String, JsonObject>(presetRows.size)
    presetRows.forEach { preset ->
        presetsByKind[preset.optRawString("kind").orEmpty()] = preset
    }
    val providers = providerRows.map { row ->
        decodeSpeechProvider(row, presetsByKind.getValue(row.optRawString("kind").orEmpty()), uploadNotice)
    }
    val presets = presetRows.map { preset ->
        SpeechPreset(
            kind = preset.optRawString("kind").orEmpty(),
            name = preset.optRawString("name").orEmpty(),
            quota = preset.optRawString("quota").orEmpty()
        )
    }
    return SpeechSettingsSnapshot(
        activeId = data.optRawString("activeId").orEmpty(),
        systemVoice = data.optRawString("voice").orEmpty(),
        rate = data.optFiniteDouble("rate") ?: 1.0,
        volume = data.optFiniteDouble("volume") ?: 1.0,
        providerRows = providerRows,
        presetRows = presetRows,
        presetsByKind = presetsByKind,
        providers = providers,
        presets = presets
    )
}

internal fun decodeSpeechEditorOptions(
    row: JsonObject,
    preset: JsonObject
): SpeechEditorOptions {
    val kind = row.optRawString("kind").orEmpty()
    val voices = if (kind == "openai" || kind == "moss") {
        emptyList()
    } else {
        (preset["voices"] as? JsonArray).orEmpty().mapNotNull { element ->
            val voice = (element as? JsonPrimitive)?.contentOrNull ?: return@mapNotNull null
            SettingsOption(voice, speechVoiceLabel(preset, voice))
        }
    }
    return SpeechEditorOptions(
        id = row.optRawString("id").orEmpty(),
        kind = kind,
        quota = preset.optRawString("quota").orEmpty(),
        voices = voices,
        keyUrl = preset.optRawString("keyUrl").orEmpty(),
        savedBaseUrl = row.optRawString("baseUrl").orEmpty().takeIf { row.optBooleanOrFalse("hasKey") }
    )
}

internal fun decodeSpeechForm(row: JsonObject): SpeechForm = SpeechForm(
    name = row.optRawString("name").orEmpty(),
    baseUrl = row.optRawString("baseUrl").orEmpty(),
    model = row.optRawString("model").orEmpty(),
    voice = row.optRawString("voice").orEmpty(),
    normalizeNumbers = row.optBooleanOrFalse("normalizeNumbers"),
    instructions = row.optRawString("instructions").orEmpty()
)

internal fun encodeSpeechProviderJson(
    id: String,
    kind: String,
    form: SpeechForm
): JsonObject = buildJsonObject {
    put("id", id)
    put("kind", kind)
    put("name", form.name)
    put("baseUrl", form.baseUrl)
    put("model", form.model)
    put("voice", form.voice)
    if (form.normalizeNumbers) put("normalizeNumbers", true)
    if (kind == "openai") {
        val instructions = form.instructions.trim()
        if (instructions.isNotEmpty()) put("instructions", instructions)
    }
}

internal fun encodeSpeechProviderDraftEdit(
    id: String,
    kind: String,
    form: SpeechForm,
    apiKey: String? = null
): JsonObject = buildJsonObject {
    put("provider", encodeSpeechProviderJson(id, kind, form))
    // 仅由显式携带密钥的宿主写入 apiKey；iOS 严禁将密钥写入共享 worker JSON。
    if (apiKey != null) put("apiKey", apiKey)
}

internal fun encodeSpeechPreviewProvider(
    id: String,
    kind: String,
    form: SpeechForm,
    preset: JsonObject
): JsonObject = buildJsonObject {
    put("id", id)
    put("kind", kind)
    put("name", form.name)
    put(
        "baseUrl",
        if (kind == "gemini" || kind == "mimo" || kind == "moss") preset.optRawString("baseUrl").orEmpty() else form.baseUrl
    )
    put(
        "model",
        if (kind != "openai") preset.optRawString("model").orEmpty() else form.model
    )
    put("voice", form.voice)
    if (form.normalizeNumbers) put("normalizeNumbers", true)
    if (kind == "openai") {
        val instructions = form.instructions.trim()
        if (instructions.isNotEmpty()) put("instructions", instructions)
    }
}
