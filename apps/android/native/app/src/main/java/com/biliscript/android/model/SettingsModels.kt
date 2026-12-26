package com.biliscript.android.model

import androidx.compose.runtime.Immutable
import kotlinx.serialization.Serializable
import org.json.JSONArray
import org.json.JSONObject

internal fun isAiProviderConfigured(
    providers: List<ProviderItem>,
    settings: MobileSettings
): Boolean = providers.any { it.id == settings.defaultModel && it.chatAvailable }

@Immutable
@Serializable
internal data class Choice(val value: String, val label: String)

@Immutable
@Serializable
internal data class TextAttachmentLimits(val maxCount: Int, val maxBytes: Int)

@Immutable
@Serializable
internal data class SettingsOptions(
    val initialQuickPrompts: List<String> = emptyList(),
    val textAttachments: TextAttachmentLimits? = null,
    val targetLanguages: List<Choice> = emptyList(),
    val asrLanguages: List<Choice> = emptyList(),
    val streamingLanguages: List<Choice> = emptyList(),
    val streamingProtocols: List<Choice> = emptyList(),
    val subtitleExportFormats: List<Choice> = emptyList(),
    val aiProtocols: List<Choice> = emptyList(),
    val asrTypes: List<Choice> = emptyList(),
    val searchTypes: List<Choice> = emptyList(),
    val videoCacheMb: List<Int> = emptyList(),
    val chatHistoryMaxCount: List<Int> = emptyList(),
    val indexTranslateProviderId: String = "",
    val indexTranslateLabel: String = "",
    val indexTranslateDefaultModel: String = ""
)

@Immutable
@Serializable
internal data class TranslationLanguageView(
    val options: List<Choice>,
    val effectiveTarget: String
)

internal enum class ReaderThemeMode(val wireValue: String) {
    SYSTEM("system"),
    LIGHT("light"),
    DARK("dark");

    companion object {
        fun fromWire(value: String?): ReaderThemeMode = when (value) {
            "light" -> LIGHT
            "dark" -> DARK
            else -> SYSTEM
        }
    }
}

internal enum class ReaderPalette(val wireValue: String) {
    FLYME("flyme"),
    EDITORIAL("editorial");

    companion object {
        fun fromWire(value: String?): ReaderPalette =
            if (value == "editorial") EDITORIAL else FLYME
    }
}

internal enum class ProviderFamily(val wireValue: String) {
    AI("ai"),
    ASR("asr"),
    SEARCH("search");

    companion object {
        fun fromWire(value: String?): ProviderFamily = when (value) {
            "asr" -> ASR
            "search" -> SEARCH
            else -> AI
        }
    }
}

internal object ReaderFontScale {
    const val DEFAULT = 100
    val range = 70..130
}

@Immutable
internal data class MobileSettings(
    // Appearance & Typography
    val onboarded: Boolean = false,
    val readerTheme: ReaderThemeMode = ReaderThemeMode.SYSTEM,
    val readerPalette: ReaderPalette = ReaderPalette.FLYME,
    val readerFontSizeScale: Int = ReaderFontScale.DEFAULT,
    // AI & Overview
    val defaultModel: String = "",
    val defaultAiModel: String = "",
    val chatThinkingLevel: String? = null,
    val autoGenerateOverview: Boolean = true,
    val overviewSummaryMode: String = "fast",
    val autoGenerateQuestions: Boolean = true,
    val summaryIncludeComments: Boolean = false,
    val summaryIncludeDanmaku: Boolean = false,
    val chatFollowUpMode: String = "queue",
    val chatSendOnEnter: Boolean = true,
    val enableCostGuard: Boolean = false,
    // Subtitles & ASR
    val subtitleTranslateProviderId: String = "",
    val subtitleTranslateModel: String = "",
    val readerBilingualTargetLang: String = "zh",
    val activeAsrProviderId: String = "",
    val liveCaptionPlatformId: String = "",
    val liveCaptionCloudConfirmedProviderId: String = "",
    val asrLanguage: String = "auto",
    val asrSiliconFlowPaidConfirmed: Boolean = false,
    val includeDateInFilename: Boolean = true,
    val includeTimestampInBody: Boolean = true,
    val defaultSubtitleExportFormat: String = "srt",
    // Storage & Search
    val webSearchEnabled: Boolean = true,
    val allowPaidSearchProviders: Boolean = false,
    val activeSearchProviderId: String = "",
    val videoCacheMaxMb: Int = 150,
    val chatHistoryMaxCount: Int = 0,
    val options: SettingsOptions = SettingsOptions()
) {
    /**
     * Serializes either all settings fields (when [previous] is null) or only changed fields
     * relative to [previous], avoiding unintended side effects on saveSettings.
     */
    fun toPatchJson(previous: MobileSettings? = null): JSONObject {
        val json = JSONObject()
        fun <T> putIfChanged(key: String, current: T, old: T?, serialize: (T) -> Any = { it as Any }) {
            if (previous == null || current != old) {
                json.put(key, serialize(current))
            }
        }
        putIfChanged("onboarded", onboarded, previous?.onboarded)
        putIfChanged("readerTheme", readerTheme, previous?.readerTheme) { it.wireValue }
        putIfChanged("readerPalette", readerPalette, previous?.readerPalette) { it.wireValue }
        putIfChanged("readerFontSizeScale", readerFontSizeScale, previous?.readerFontSizeScale)
        putIfChanged("defaultModel", defaultModel, previous?.defaultModel)
        putIfChanged("defaultAiModel", defaultAiModel, previous?.defaultAiModel)
        putIfChanged("chatThinkingLevel", chatThinkingLevel, previous?.chatThinkingLevel) { it ?: JSONObject.NULL }
        putIfChanged("autoGenerateOverview", autoGenerateOverview, previous?.autoGenerateOverview)
        putIfChanged("overviewSummaryMode", overviewSummaryMode, previous?.overviewSummaryMode)
        putIfChanged("autoGenerateQuestions", autoGenerateQuestions, previous?.autoGenerateQuestions)
        putIfChanged("summaryIncludeComments", summaryIncludeComments, previous?.summaryIncludeComments)
        putIfChanged("summaryIncludeDanmaku", summaryIncludeDanmaku, previous?.summaryIncludeDanmaku)
        putIfChanged("chatFollowUpMode", chatFollowUpMode, previous?.chatFollowUpMode)
        putIfChanged("chatSendOnEnter", chatSendOnEnter, previous?.chatSendOnEnter)
        putIfChanged("enableCostGuard", enableCostGuard, previous?.enableCostGuard)
        putIfChanged("subtitleTranslateProviderId", subtitleTranslateProviderId, previous?.subtitleTranslateProviderId)
        putIfChanged("subtitleTranslateModel", subtitleTranslateModel, previous?.subtitleTranslateModel)
        putIfChanged("readerBilingualTargetLang", readerBilingualTargetLang, previous?.readerBilingualTargetLang)
        putIfChanged("activeAsrProviderId", activeAsrProviderId, previous?.activeAsrProviderId)
        putIfChanged("liveCaptionPlatformId", liveCaptionPlatformId, previous?.liveCaptionPlatformId)
        putIfChanged("liveCaptionCloudConfirmedProviderId", liveCaptionCloudConfirmedProviderId, previous?.liveCaptionCloudConfirmedProviderId)
        putIfChanged("asrLanguage", asrLanguage, previous?.asrLanguage)
        putIfChanged("asrSiliconFlowPaidConfirmed", asrSiliconFlowPaidConfirmed, previous?.asrSiliconFlowPaidConfirmed)
        putIfChanged("includeDateInFilename", includeDateInFilename, previous?.includeDateInFilename)
        putIfChanged("includeTimestampInBody", includeTimestampInBody, previous?.includeTimestampInBody)
        putIfChanged("defaultSubtitleExportFormat", defaultSubtitleExportFormat, previous?.defaultSubtitleExportFormat)
        putIfChanged("webSearchEnabled", webSearchEnabled, previous?.webSearchEnabled)
        putIfChanged("allowPaidSearchProviders", allowPaidSearchProviders, previous?.allowPaidSearchProviders)
        putIfChanged("activeSearchProviderId", activeSearchProviderId, previous?.activeSearchProviderId)
        putIfChanged("videoCacheMaxMb", videoCacheMaxMb, previous?.videoCacheMaxMb)
        putIfChanged("chatHistoryMaxCount", chatHistoryMaxCount, previous?.chatHistoryMaxCount)
        return json
    }

    fun applyPatch(patch: JSONObject): MobileSettings {
        val merged = toPatchJson()
        val keys = patch.keys()
        while (keys.hasNext()) {
            val key = keys.next()
            merged.put(key, patch.get(key))
        }
        return fromJson(merged, options)
    }

    companion object {
        fun fromJson(json: JSONObject, options: SettingsOptions = SettingsOptions()): MobileSettings {
            val defaults = MobileSettings()
            return MobileSettings(
                options = options,
                onboarded = json.optBooleanOrDefault("onboarded", defaults.onboarded),
                readerTheme = ReaderThemeMode.fromWire(json.optNullableString("readerTheme")),
                readerPalette = ReaderPalette.fromWire(json.optNullableString("readerPalette")),
                readerFontSizeScale = json.optIntOrDefault("readerFontSizeScale", defaults.readerFontSizeScale)
                    .coerceIn(ReaderFontScale.range),
                defaultModel = json.optStringOrDefault("defaultModel", defaults.defaultModel),
                defaultAiModel = json.optStringOrDefault("defaultAiModel", defaults.defaultAiModel),
                chatThinkingLevel = json.optNullableString("chatThinkingLevel"),
                autoGenerateOverview = json.optBooleanOrDefault("autoGenerateOverview", defaults.autoGenerateOverview),
                overviewSummaryMode = json.optStringOrDefault("overviewSummaryMode", defaults.overviewSummaryMode)
                    .takeIf { it == "deep" } ?: "fast",
                autoGenerateQuestions = json.optBooleanOrDefault("autoGenerateQuestions", defaults.autoGenerateQuestions),
                summaryIncludeComments = json.optBooleanOrDefault("summaryIncludeComments", defaults.summaryIncludeComments),
                summaryIncludeDanmaku = json.optBooleanOrDefault("summaryIncludeDanmaku", defaults.summaryIncludeDanmaku),
                chatFollowUpMode = json.optStringOrDefault("chatFollowUpMode", defaults.chatFollowUpMode),
                chatSendOnEnter = json.optBooleanOrDefault("chatSendOnEnter", defaults.chatSendOnEnter),
                enableCostGuard = json.optBooleanOrDefault("enableCostGuard", defaults.enableCostGuard),
                subtitleTranslateProviderId = json.optStringOrDefault(
                    "subtitleTranslateProviderId",
                    defaults.subtitleTranslateProviderId
                ),
                subtitleTranslateModel = json.optStringOrDefault(
                    "subtitleTranslateModel",
                    defaults.subtitleTranslateModel
                ),
                readerBilingualTargetLang = json.optStringOrDefault(
                    "readerBilingualTargetLang",
                    defaults.readerBilingualTargetLang
                ).ifBlank { defaults.readerBilingualTargetLang },
                activeAsrProviderId = json.optStringOrDefault("activeAsrProviderId", defaults.activeAsrProviderId),
                liveCaptionPlatformId = json.optStringOrDefault("liveCaptionPlatformId", defaults.liveCaptionPlatformId),
                liveCaptionCloudConfirmedProviderId = json.optStringOrDefault("liveCaptionCloudConfirmedProviderId", defaults.liveCaptionCloudConfirmedProviderId),
                asrLanguage = json.optNullableString("asrLanguage")
                    ?: defaults.asrLanguage,
                asrSiliconFlowPaidConfirmed = json.optBooleanOrDefault(
                    "asrSiliconFlowPaidConfirmed",
                    defaults.asrSiliconFlowPaidConfirmed
                ),
                includeDateInFilename = json.optBooleanOrDefault("includeDateInFilename", defaults.includeDateInFilename),
                includeTimestampInBody = json.optBooleanOrDefault("includeTimestampInBody", defaults.includeTimestampInBody),
                defaultSubtitleExportFormat = json.optStringOrDefault("defaultSubtitleExportFormat", defaults.defaultSubtitleExportFormat),
                webSearchEnabled = json.optBooleanOrDefault("webSearchEnabled", defaults.webSearchEnabled),
                allowPaidSearchProviders = json.optBooleanOrDefault(
                    "allowPaidSearchProviders",
                    defaults.allowPaidSearchProviders
                ),
                activeSearchProviderId = json.optStringOrDefault(
                    "activeSearchProviderId",
                    defaults.activeSearchProviderId
                ),
                videoCacheMaxMb = json.optIntOrDefault("videoCacheMaxMb", defaults.videoCacheMaxMb),
                chatHistoryMaxCount = json.optIntOrDefault("chatHistoryMaxCount", defaults.chatHistoryMaxCount)
            )
        }
    }
}

@Immutable
@Serializable
internal data class ThinkingView(
    val label: String,
    val entries: List<ThinkingEntry>,
    val hint: String?
)

@Immutable
@Serializable
internal data class ThinkingEntry(
    val level: String,
    val label: String,
    val effective: Boolean,
    val writesPreference: Boolean
)

@Immutable
internal data class ProviderItem(
    val id: String,
    val name: String,
    val baseUrl: String,
    val presetId: String = "custom",
    val type: String? = null,
    val model: String? = null,
    val models: List<String> = emptyList(),
    val protocol: String? = null,
    val enabled: Boolean = true,
    val requiresKey: Boolean = true,
    val hasSavedKey: Boolean = false,
    val streamingIssue: String? = null,
    val supportsTimestamps: Boolean? = null,
    val language: String? = null,
    val streamingUrl: String = "",
    val streamingProtocol: String = "",
    val streamingLanguage: String = "",
    val streamingModel: String = "",
    val tencentAppId: String? = null,
    val voiceId: String? = null,
    val apiKeyUrl: String? = null,
    val chatAvailable: Boolean = false,
    val defaultAvailable: Boolean = false,
    val translationAvailable: Boolean = false,
    val modelLabels: Map<String, String> = emptyMap(),
    val protocolBaseUrls: Map<String, String> = emptyMap()
) {
    fun toInput(apiKey: String? = null): ProviderInput = ProviderInput(
        id = id,
        name = name,
        baseUrl = baseUrl,
        presetId = presetId,
        type = type,
        model = model,
        models = models,
        protocol = protocol,
        enabled = enabled,
        requiresKey = requiresKey,
        supportsTimestamps = supportsTimestamps,
        language = language,
        streamingUrl = streamingUrl,
        streamingProtocol = streamingProtocol,
        streamingLanguage = streamingLanguage,
        streamingModel = streamingModel,
        tencentAppId = tencentAppId,
        voiceId = voiceId,
        apiKey = apiKey
    )

    companion object {
        fun fromJson(json: JSONObject): ProviderItem {
            val modelsArray = json.optJSONArray("models")
            val models = buildList {
                if (modelsArray != null) {
                    for (index in 0 until modelsArray.length()) {
                        val item = modelsArray.optString(index).trim()
                        if (item.isNotEmpty()) add(item)
                    }
                }
            }
            return ProviderItem(
                id = json.optStringOrDefault("id", ""),
                name = json.optStringOrDefault("name", ""),
                baseUrl = json.optStringOrDefault("baseUrl", ""),
                presetId = json.optStringOrDefault("presetId", "custom").ifBlank { "custom" },
                type = json.optNullableString("type"),
                model = json.optNullableString("model"),
                models = models,
                protocol = json.optNullableString("protocol"),
                enabled = json.optBooleanOrDefault("enabled", true),
                requiresKey = json.optBooleanOrDefault("requiresKey", true),
                hasSavedKey = json.optBooleanOrDefault("hasSavedKey", false),
                streamingIssue = json.optNullableString("streamingIssue"),
                supportsTimestamps = json.optNullableBoolean("supportsTimestamps"),
                language = json.optNullableString("language"),
                streamingUrl = json.optNullableString("streamingUrl").orEmpty(),
                streamingProtocol = json.optNullableString("streamingProtocol").orEmpty(),
                streamingLanguage = json.optNullableString("streamingLanguage").orEmpty(),
                streamingModel = json.optNullableString("streamingModel").orEmpty(),
                tencentAppId = json.optNullableString("tencentAppId"),
                voiceId = json.optNullableString("voiceId"),
                apiKeyUrl = json.optNullableString("apiKeyUrl"),
                chatAvailable = json.optBoolean("chatAvailable"),
                defaultAvailable = json.optBoolean("defaultAvailable"),
                translationAvailable = json.optBoolean("translationAvailable"),
                modelLabels = json.optJSONObject("modelLabels")?.let { labels ->
                    labels.keys().asSequence().associateWith { labels.getString(it) }
                }.orEmpty(),
                protocolBaseUrls = json.optJSONObject("protocolBaseUrls")?.let { urls ->
                    urls.keys().asSequence().associateWith { urls.getString(it) }
                }.orEmpty()
            )
        }

        fun listFromJsonArray(array: JSONArray): List<ProviderItem> = buildList(array.length()) {
            for (index in 0 until array.length()) {
                array.optJSONObject(index)?.let { add(fromJson(it)) }
            }
        }
    }
}

@Immutable
internal data class ProviderInput(
    val id: String,
    val name: String,
    val baseUrl: String,
    val presetId: String = "custom",
    val type: String? = null,
    val model: String? = null,
    val models: List<String> = emptyList(),
    val protocol: String? = null,
    val enabled: Boolean = true,
    val requiresKey: Boolean = true,
    val supportsTimestamps: Boolean? = null,
    val language: String? = null,
    val streamingUrl: String = "",
    val streamingProtocol: String = "",
    val streamingLanguage: String = "",
    val streamingModel: String = "",
    val tencentAppId: String? = null,
    val voiceId: String? = null,
    val apiKey: String? = null
) {
    /**
     * Omits `apiKey` when null so core-worker preserves any previously saved secret;
     * passes empty string explicitly when caller intends to clear the saved key.
     */
    fun toJson(): JSONObject = JSONObject().apply {
        put("id", id)
        put("name", name)
        put("baseUrl", baseUrl)
        put("presetId", presetId)
        type?.let { put("type", it) }
        model?.let { put("model", it) }
        if (models.isNotEmpty()) {
            put("models", JSONArray().apply { models.forEach(::put) })
        }
        protocol?.let { put("protocol", it) }
        put("enabled", enabled)
        put("requiresKey", requiresKey)
        supportsTimestamps?.let { put("supportsTimestamps", it) }
        language?.let { put("language", it) }
        if (streamingUrl.isNotEmpty()) put("streamingUrl", streamingUrl)
        if (streamingProtocol.isNotEmpty()) put("streamingProtocol", streamingProtocol)
        if (streamingLanguage.isNotEmpty()) put("streamingLanguage", streamingLanguage)
        if (streamingModel.isNotEmpty()) put("streamingModel", streamingModel)
        tencentAppId?.let { put("tencentAppId", it) }
        voiceId?.let { put("voiceId", it) }
        if (apiKey != null) put("apiKey", apiKey)
    }

    companion object {
        fun fromJson(json: JSONObject): ProviderInput {
            val base = ProviderItem.fromJson(json)
            val key = if (json.has("apiKey") && !json.isNull("apiKey")) {
                json.optString("apiKey")
            } else {
                null
            }
            return base.toInput(apiKey = key)
        }
    }
}

@Immutable
internal data class ProviderTestResult(
    val ok: Boolean,
    val error: String? = null,
    val isLocalNetworkError: Boolean = false
) {
    companion object {
        fun fromJson(json: JSONObject): ProviderTestResult {
            val ok = json.optBooleanOrDefault("ok", false)
            val error = json.optNullableString("error")
            val isLocal = !ok && (
                json.optBooleanOrDefault("isLocalNetworkError", false) ||
                    error?.contains("局域网") == true
                )
            return ProviderTestResult(ok = ok, error = error, isLocalNetworkError = isLocal)
        }
    }
}

@Immutable
@Serializable
internal data class AboutLinkModel(
    val id: String = "",
    val label: String = "",
    val subtitle: String = "",
    val url: String = ""
)

@Immutable
@Serializable
internal data class AboutAttributionModel(
    val name: String = "",
    val role: String = "",
    val url: String = ""
)

@Immutable
@Serializable
internal data class AboutDisclaimerModel(
    val title: String = "",
    val body: String = ""
)

@Immutable
@Serializable
internal data class AboutInfoModel(
    val appName: String = "BiliScript",
    val tagline: String = "Android 原生视频伴读工作台",
    val licenseName: String = "MIT + NO CLAUDE License (MITNC-1.0)",
    val licenseUrl: String = "https://github.com/Edmund724/BiliScript/blob/main/LICENSE",
    val licenseText: String = "",
    val links: List<AboutLinkModel> = emptyList(),
    val attributions: List<AboutAttributionModel> = emptyList(),
    val disclaimers: List<AboutDisclaimerModel> = emptyList()
) {
    companion object {
        fun fromJson(raw: String): AboutInfoModel {
            val info = readerJson.decodeFromString<AboutInfoModel>(raw)
            return info.copy(
                links = info.links.filter { it.url.isNotBlank() }.map {
                    AboutLinkModel(it.id.trim(), it.label.trim(), it.subtitle.trim(), it.url.trim())
                },
                attributions = info.attributions.filter { it.url.isNotBlank() && it.name.isNotBlank() }.map {
                    AboutAttributionModel(it.name.trim(), it.role.trim(), it.url.trim())
                },
                disclaimers = info.disclaimers.filter { it.title.isNotBlank() || it.body.isNotBlank() }.map {
                    AboutDisclaimerModel(it.title.trim(), it.body.trim())
                }
            )
        }
    }
}

@Immutable
internal data class ReleaseCheckCandidateModel(
    val version: String,
    val tagName: String,
    val title: String,
    val summary: String = "",
    val publishedDate: String,
    val htmlUrl: String
) {
    companion object {
        fun fromJson(json: JSONObject): ReleaseCheckCandidateModel = ReleaseCheckCandidateModel(
            version = json.optStringOrDefault("version", "").trim(),
            tagName = json.optStringOrDefault("tagName", "").trim(),
            title = json.optStringOrDefault("title", "").trim(),
            summary = json.optStringOrDefault("summary", "").trim(),
            publishedDate = json.optStringOrDefault("publishedDate", "").trim(),
            htmlUrl = json.optStringOrDefault("htmlUrl", DEFAULT_RELEASES_URL).trim()
                .ifEmpty { DEFAULT_RELEASES_URL }
        )

        const val DEFAULT_RELEASES_URL = "https://github.com/Edmund724/BiliScript/releases"
    }
}

@Immutable
internal sealed interface ReleaseCheckResultModel {
    data class UpdateAvailable(
        val currentVersion: String,
        val latest: ReleaseCheckCandidateModel
    ) : ReleaseCheckResultModel

    data class UpToDate(
        val currentVersion: String,
        val latest: ReleaseCheckCandidateModel
    ) : ReleaseCheckResultModel

    data class NoMatchingRelease(
        val currentVersion: String,
        val releasesUrl: String,
        val message: String
    ) : ReleaseCheckResultModel

    data class Failure(
        val reason: String,
        val message: String,
        val releasesUrl: String
    ) : ReleaseCheckResultModel

    companion object {
        fun fromJson(json: JSONObject): ReleaseCheckResultModel {
            val ok = json.optBooleanOrDefault("ok", false)
            val fallbackUrl = json.optStringOrDefault("releasesUrl", ReleaseCheckCandidateModel.DEFAULT_RELEASES_URL)
                .trim()
                .ifEmpty { ReleaseCheckCandidateModel.DEFAULT_RELEASES_URL }
            if (!ok) {
                return Failure(
                    reason = json.optStringOrDefault("reason", "network"),
                    message = json.optStringOrDefault("message", "检查更新失败，请稍后重试或前往 Releases 查看。"),
                    releasesUrl = fallbackUrl
                )
            }
            val currentVersion = json.optStringOrDefault("currentVersion", "")
            return when (json.optStringOrDefault("status", "")) {
                "update-available" -> {
                    val latest = json.optJSONObject("latest")?.let(ReleaseCheckCandidateModel::fromJson)
                    if (latest != null && latest.version.isNotEmpty()) {
                        UpdateAvailable(currentVersion = currentVersion, latest = latest)
                    } else {
                        Failure(
                            reason = "invalid-response",
                            message = "未获取到有效的版本数据，请前往 GitHub Releases 查看。",
                            releasesUrl = fallbackUrl
                        )
                    }
                }
                "up-to-date" -> {
                    val latest = json.optJSONObject("latest")?.let(ReleaseCheckCandidateModel::fromJson)
                    if (latest != null && latest.version.isNotEmpty()) {
                        UpToDate(currentVersion = currentVersion, latest = latest)
                    } else {
                        Failure(
                            reason = "invalid-response",
                            message = "未获取到有效的版本数据，请前往 GitHub Releases 查看。",
                            releasesUrl = fallbackUrl
                        )
                    }
                }
                "no-matching-release" -> NoMatchingRelease(
                    currentVersion = currentVersion,
                    releasesUrl = fallbackUrl,
                    message = json.optStringOrDefault(
                        "message",
                        "当前暂无已发布的 Android 正式安装包，可前往 GitHub Releases 查看全部版本。"
                    )
                )
                else -> Failure(
                    reason = "invalid-response",
                    message = "未获取到有效的版本数据，请前往 GitHub Releases 查看。",
                    releasesUrl = fallbackUrl
                )
            }
        }
    }
}

internal fun JSONObject.optNullableString(key: String): String? {
    if (!has(key) || isNull(key)) return null
    val value = opt(key) ?: return null
    return value.toString().takeIf { it.isNotEmpty() }
}

internal fun JSONObject.optStringOrDefault(key: String, default: String): String {
    if (!has(key) || isNull(key)) return default
    return opt(key)?.toString() ?: default
}

internal fun JSONObject.optBooleanOrDefault(key: String, default: Boolean): Boolean {
    if (!has(key) || isNull(key)) return default
    val raw = opt(key)
    return if (raw is Boolean) raw else default
}

internal fun JSONObject.optNullableBoolean(key: String): Boolean? {
    if (!has(key) || isNull(key)) return null
    return opt(key) as? Boolean
}

internal fun JSONObject.optIntOrDefault(key: String, default: Int): Int {
    if (!has(key) || isNull(key)) return default
    return when (val raw = opt(key)) {
        is Number -> raw.toInt()
        is String -> raw.trim().toIntOrNull() ?: default
        else -> default
    }
}

internal fun JSONObject.optNullableInt(key: String): Int? {
    if (!has(key) || isNull(key)) return null
    return when (val raw = opt(key)) {
        is Number -> raw.toInt()
        is String -> raw.trim().toIntOrNull()
        else -> null
    }
}

internal fun JSONObject.optLongFlexible(key: String, default: Long = 0L): Long {
    if (!has(key) || isNull(key)) return default
    return when (val raw = opt(key)) {
        is Number -> raw.toLong()
        is String -> raw.trim().toLongOrNull() ?: default
        else -> default
    }
}

internal fun JSONObject.optDoubleOrNull(key: String): Double? {
    if (!has(key) || isNull(key)) return null
    val parsed = when (val raw = opt(key)) {
        is Number -> raw.toDouble()
        is String -> raw.trim().toDoubleOrNull()
        else -> null
    }
    return parsed?.takeIf { it.isFinite() }
}
