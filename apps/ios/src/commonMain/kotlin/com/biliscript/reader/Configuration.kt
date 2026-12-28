package com.biliscript.reader

import com.biliscript.mobile.theme.ReaderFontScale
import com.biliscript.mobile.theme.ReaderPalette
import com.biliscript.mobile.theme.ReaderThemeMode
import kotlinx.serialization.json.*

// 仅主应用提供此接口。每次预览保留独立的原生版本，提交前重新核对。
interface ConfigurationEntry {
    fun configurationVault(): ConfigurationVault
}

interface ConfigurationVault {
    fun readConfiguration(): ConfigurationSnapshot?
    fun saveConfiguration(update: ConfigurationUpdate): String?
}

class ConfigurationSnapshot(val chat: SavedModels, val transcription: SavedModels)

class ConfigurationUpdate(
    val chat: List<ModelInput>, val transcription: List<ModelInput>,
    val selectedChat: String?, val selectedTranscription: String?
)

internal data class AppearancePatch(val theme: String?, val palette: String?, val scale: Int?) {
    internal fun fields() = buildJsonObject {
        theme?.takeIf { value -> ReaderThemeMode.entries.any { it.wireValue == value } }?.let { put("readerTheme", it) }
        palette?.takeIf { value -> ReaderPalette.entries.any { it.wireValue == value } }?.let { put("readerPalette", it) }
        scale?.takeIf { it in ReaderFontScale.range }?.let { put("readerFontSizeScale", it) }
    }
}

internal class BackupPreview(val update: ConfigurationUpdate, val appearance: AppearancePatch) {
    val description: String = buildList {
        val providers = update.chat + update.transcription
        if (update.chat.isNotEmpty()) add("AI 模型平台 ${update.chat.size} 个")
        if (update.transcription.isNotEmpty()) add("语音转写平台 ${update.transcription.size} 个")
        val style = listOfNotNull(appearance.theme?.let { "明暗模式" }, appearance.palette?.let { "配色" },
            appearance.scale?.let { "阅读字号" })
        if (style.isNotEmpty()) add(style.joinToString("、"))
        require(isNotEmpty())
        if (providers.any { it.position >= 0 }) add("同标识平台的设置将更新，变更接口地址或协议会清除旧密钥。")
        if (providers.any { it.replacementKey.isNotEmpty() }) add("文件包含密钥，将写入本机钥匙串。请确认文件来源可信。")
        if (providers.any { !it.enabled }) add("已停用或缺少密钥的平台会保持关闭。")
    }.joinToString("\n")
}

private val supportedRecognition = setOf(
    "openai-transcriptions", "deepseek-asr", "tencent-asr", "dashscope-paraformer", "bcut-asr"
)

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
    saved: SavedModels, chat: Boolean, preferred: String?, costGuard: Boolean?
): ModelInput? {
    val id = string("id")
    val endpoint = string("baseUrl")
    val protocol = string(if (chat) "protocol" else "type")
    if (!chat && protocol !in supportedRecognition) return null
    if (protocol == "tencent-asr" && endpoint != TENCENT_STANDARD ||
        protocol == "bcut-asr" && endpoint != BCUT_BASE || protocol == "deepseek-asr" && endpoint != DEEPSEEK_BASE) return null
    val preset = string("presetId")
    val position = saved.items.indexOfFirst { it.providerId == id }
    val original = saved.items.getOrNull(position)
    val matching = original?.takeIf {
        it.baseUrl == endpoint && it.presetId == preset && (if (chat) it.protocol else it.recognitionType) == protocol
    }
    val models = if (chat) getValue("models").jsonArray.map { it.jsonPrimitive.content }
        else listOf(get("model")?.jsonPrimitive?.content.orEmpty())
    val name = preferred?.takeIf { it in models } ?: matching?.name?.takeIf { it in models } ?: models.firstOrNull().orEmpty()
    val label = string("name")
    val key = string("apiKey")
    val requiresKey = getValue("requiresKey").jsonPrimitive.boolean
    val enabled = getValue("enabled").jsonPrimitive.boolean &&
        (!requiresKey || key.isNotEmpty() || !matching?.apiKey.isNullOrEmpty()) && (!chat || models.isNotEmpty())
    require(key.none { it.isWhitespace() || it.isISOControl() })
    val secrets = key.credentialParts(protocol)
    require((listOf(id, label, endpoint, preset, protocol) + models).all { value ->
        value.safeField() && secrets.none { it in value }
    })
    return ModelInput(position, endpoint, name, key, costGuard ?: original?.enableCostGuard ?: false,
        id, label, preset, protocol, models, enabled, requiresKey, get("supportsTimestamps")?.jsonPrimitive?.boolean ?: true)
}

internal fun ConfigurationSnapshot.preview(config: JsonObject): BackupPreview {
    val settings = config.getValue("settings").jsonObject
    val appearance = AppearancePatch(settings["readerTheme"]?.jsonPrimitive?.content,
        settings["readerPalette"]?.jsonPrimitive?.content, settings["readerFontSizeScale"]?.jsonPrimitive?.int)
    val selectedChat = settings["defaultModel"]?.jsonPrimitive?.content
    val selectedAsr = settings["activeAsrProviderId"]?.jsonPrimitive?.content
    val ai = config.getValue("ai").jsonArray.mapNotNull {
        val row = it.jsonObject
        val selected = selectedChat == row.string("id")
        row.toModelInput(chat, true, settings["defaultAiModel"]?.jsonPrimitive?.content?.takeIf { selected },
            settings["enableCostGuard"]?.jsonPrimitive?.boolean?.takeIf { selected })
    }
    val asr = config.getValue("asr").jsonArray.mapNotNull {
        it.jsonObject.toModelInput(transcription, false, null, null)
    }
    return BackupPreview(ConfigurationUpdate(ai, asr,
        selectedChat?.takeIf { id -> ai.any { it.providerId == id && it.enabled } },
        selectedAsr?.takeIf { id -> asr.any { it.providerId == id && it.enabled } }), appearance)
}
