package com.biliscript.reader

import com.biliscript.mobile.settings.ProviderFamily
import com.biliscript.mobile.theme.ReaderFontScale
import com.biliscript.mobile.theme.ReaderPalette
import com.biliscript.mobile.theme.ReaderThemeMode
import kotlinx.serialization.json.*

// 每次预览保留独立的原生版本，提交前重新核对。
interface ConfigurationVault {
    fun readConfiguration(): ConfigurationSnapshot?
    fun saveConfiguration(update: ConfigurationUpdate): String?
}

class ConfigurationSnapshot(
    val chat: SavedModels, val transcription: SavedModels, val search: SavedModels, preferences: String
) {
    constructor(chat: SavedModels, transcription: SavedModels, search: SavedModels) :
        this(chat, transcription, search, "{}")

    internal val local = preferences.asObject()
}

class ConfigurationUpdate(
    val chat: List<ModelInput>, val transcription: List<ModelInput>, val search: List<ModelInput>,
    val selectedChat: String?, val selectedTranscription: String?,
    val preferences: String?, val updateThinking: Boolean, val thinkingLevel: String?, val enableCostGuard: Boolean
) {
    constructor(
        chat: List<ModelInput>, transcription: List<ModelInput>, search: List<ModelInput>,
        selectedChat: String?, selectedTranscription: String?
    ) : this(chat, transcription, search, selectedChat, selectedTranscription, null, false, null, false)
}

internal data class AppearancePatch(val theme: String?, val palette: String?, val scale: Int?) {
    internal fun fields() = buildJsonObject {
        theme?.takeIf { value -> ReaderThemeMode.entries.any { it.wireValue == value } }?.let { put("readerTheme", it) }
        palette?.takeIf { value -> ReaderPalette.entries.any { it.wireValue == value } }?.let { put("readerPalette", it) }
        scale?.takeIf { it in ReaderFontScale.range }?.let { put("readerFontSizeScale", it) }
    }
}

internal class UnsupportedServicesOnlyBackup(skipped: String) :
    IllegalArgumentException("本机不支持备份中的 $skipped，没有可导入的配置。")

internal class BackupPreview(
    val update: ConfigurationUpdate, val appearance: AppearancePatch, notes: List<String> = emptyList(),
    skippedServices: String = ""
) {
    val description: String = buildList {
        val providers = update.chat + update.transcription + update.search
        if (update.chat.isNotEmpty()) add("AI 模型平台 ${update.chat.size} 个")
        if (update.transcription.isNotEmpty()) add("语音转写平台 ${update.transcription.size} 个")
        if (update.search.isNotEmpty()) add("联网搜索平台 ${update.search.size} 个，不导入联网或付费授权。")
        val style = listOfNotNull(appearance.theme?.let { "明暗模式" }, appearance.palette?.let { "配色" },
            appearance.scale?.let { "阅读字号" })
        if (style.isNotEmpty()) add(style.joinToString("、"))
        if (update.updateThinking) add(if (update.thinkingLevel == null) "思考强度恢复自动。" else "更新思考强度。")
        addAll(notes)
        require(isNotEmpty())
        if (skippedServices.isNotEmpty()) add("本机不支持 $skippedServices，将跳过这些服务。")
        if (providers.any { it.position >= 0 }) add("同标识平台的设置将更新，变更接口地址或协议会清除旧密钥。")
        if (providers.any { it.replacementKey.isNotEmpty() }) add("文件包含密钥，将写入本机钥匙串。请确认文件来源可信。")
        if (providers.any { !it.enabled }) add("已停用、缺少密钥或新导入的搜索平台，请在对应设置中检查并启用。")
    }.joinToString("\n")

    val successMessage = if (skippedServices.isNotEmpty()) {
        "已跳过本机不支持的 $skippedServices，其余兼容配置已导入。"
    } else "已导入所确认的设置。"
}

internal fun supportsConfiguration(family: ProviderFamily, protocol: String, endpoint: String): Boolean {
    if (family != ProviderFamily.ASR) return true
    return when (protocol) {
        "tencent-asr" -> endpoint == TENCENT_STANDARD
        "bcut-asr" -> endpoint == BCUT_BASE
        "deepseek-asr" -> endpoint == DEEPSEEK_BASE
        "openai-transcriptions", "dashscope-paraformer" -> true
        else -> false
    }
}

private fun String.safeField() = none { it.isISOControl() || it in '\u202a'..'\u202e' || it in '\u2066'..'\u2069' }

internal fun String.credentialParts(protocol: String): List<String> {
    if (isEmpty()) return emptyList()
    if (protocol != "tencent-asr") return listOf(this)
    val data = asObject()
    val id = data.string("secretId")
    val secret = data.string("secretKey")
    val app = data["appId"]?.jsonPrimitive?.content.orEmpty()
    require(id.matches(Regex("[A-Za-z0-9_-]+")) && secret.isNotBlank() && app.all { it in '0'..'9' })
    return listOf(id, secret, app).filter { it.isNotEmpty() }
}

internal fun JsonObject.toModelInput(
    saved: SavedModels, family: ProviderFamily, preferred: String?, costGuard: Boolean?
): ModelInput? {
    val chat = family == ProviderFamily.AI
    val id = string("id")
    val endpoint = string("baseUrl")
    val protocol = string(if (chat) "protocol" else "type")
    if (!supportsConfiguration(family, protocol, endpoint)) return null
    val preset = string("presetId")
    val position = saved.items.indexOfFirst { it.providerId == id }
    val original = saved.items.getOrNull(position)
    val matching = original?.takeIf {
        it.baseUrl == endpoint && it.presetId == preset && (if (family == ProviderFamily.ASR) it.recognitionType else it.protocol) == protocol
    }
    val models = when (family) {
        ProviderFamily.AI -> getValue("models").jsonArray.map { it.jsonPrimitive.content }
        ProviderFamily.ASR -> listOf(get("model")?.jsonPrimitive?.content.orEmpty())
        ProviderFamily.SEARCH -> emptyList()
    }
    val name = preferred?.takeIf { it in models } ?: matching?.name?.takeIf { it in models } ?: models.firstOrNull().orEmpty()
    val label = string("name")
    val key = string("apiKey")
    val requiresKey = getValue("requiresKey").jsonPrimitive.boolean
    // 智能搜索可能调用所有启用的服务。新端点或新密钥须经本机再次启用。
    val authorized = family != ProviderFamily.SEARCH ||
        (matching?.enabled == true && (key.isEmpty() || matching.apiKey == key))
    val enabled = authorized && getValue("enabled").jsonPrimitive.boolean &&
        (!requiresKey || key.isNotEmpty() || !matching?.apiKey.isNullOrEmpty()) && (!chat || models.isNotEmpty())
    require(key.none { it.isWhitespace() || it.isISOControl() })
    val secrets = key.credentialParts(protocol)
    require((listOf(id, label, endpoint, preset, protocol) + models).all { value ->
        value.safeField() && secrets.none { it in value }
    })
    return ModelInput(position, endpoint, name, key, chat && (saved.enableCostGuard || costGuard == true),
        id, label, preset, protocol, models, enabled, requiresKey, get("supportsTimestamps")?.jsonPrimitive?.boolean ?: true)
}

internal fun ConfigurationSnapshot.preview(config: JsonObject): BackupPreview {
    val settings = config.getValue("settings").jsonObject
    val notes = mutableListOf<String>()
    val selectedChat = settings["defaultModel"]?.jsonPrimitive?.content
    val selectedAsr = settings["activeAsrProviderId"]?.jsonPrimitive?.content
    val guard = settings["enableCostGuard"]?.jsonPrimitive?.boolean
    val ai = config.getValue("ai").jsonArray.mapNotNull {
        val row = it.jsonObject
        val selected = selectedChat == row.string("id")
        row.toModelInput(chat, ProviderFamily.AI, settings["defaultAiModel"]?.jsonPrimitive?.content?.takeIf { selected },
            guard)
    }
    val recognitionRows = config.getValue("asr").jsonArray
    val asr = recognitionRows.mapNotNull {
        it.jsonObject.toModelInput(transcription, ProviderFamily.ASR, null, null)
    }
    val services = config.getValue("search").jsonArray.mapNotNull {
        it.jsonObject.toModelInput(search, ProviderFamily.SEARCH, null, null)
    }
    when {
        guard == true -> notes.add("所有模型启用费用保护。")
        guard == false && chat.enableCostGuard -> notes.add("保留本机已开启的费用保护。")
    }
    val preferences = importPreferences(settings, ai, notes)
    val thinking = settings["chatThinkingLevel"]
    val skipped = buildList {
        val recognitionCount = recognitionRows.size - asr.size
        val searchCount = config.getValue("skippedSearchProviders").jsonPrimitive.int
        if (recognitionCount > 0) add("$recognitionCount 个语音识别服务")
        if (searchCount > 0) add("$searchCount 个搜索服务")
    }.joinToString("、")
    if (skipped.isNotEmpty() && ai.isEmpty() && asr.isEmpty() && services.isEmpty() &&
        preferences.isEmpty() && thinking == null && guard != true
    ) throw UnsupportedServicesOnlyBackup(skipped)
    return BackupPreview(ConfigurationUpdate(ai, asr, services,
        selectedChat?.takeIf { id -> ai.any { it.providerId == id && it.enabled } },
        selectedAsr?.takeIf { id -> asr.any { it.providerId == id && it.enabled } },
        preferences.toString(), thinking != null, thinking?.jsonPrimitive?.contentOrNull, chat.enableCostGuard || guard == true),
        settings.appearance(), notes, skipped)
}
