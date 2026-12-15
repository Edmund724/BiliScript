package com.biliscript.android.model

import androidx.compose.runtime.Immutable
import org.json.JSONArray
import org.json.JSONObject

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

@Immutable
internal data class SlashSkillItem(
    val id: String,
    val command: String,
    val name: String,
    val description: String = "",
    val template: String,
    val enabled: Boolean = true
) {
    fun toJson(): JSONObject = JSONObject()
        .put("id", id)
        .put("command", command)
        .put("name", name)
        .put("description", description)
        .put("template", template)
        .put("enabled", enabled)

    companion object {
        fun fromJson(json: JSONObject): SlashSkillItem? {
            val rawCommand = json.optStringOrDefault("command", json.optStringOrDefault("trigger", ""))
                .trim()
                .trimStart('/')
                .lowercase()
            val template = json.optStringOrDefault("template", json.optStringOrDefault("prompt", ""))
                .replace("\r\n", "\n")
                .replace("\r", "\n")
                .trim()
            if (rawCommand.isEmpty() || template.isEmpty()) return null
            val id = json.optStringOrDefault("id", "").trim().ifEmpty { "custom:$rawCommand" }
            val name = json.optStringOrDefault("name", "").trim().ifEmpty { "/$rawCommand" }
            val description = json.optStringOrDefault("description", "").trim()
            val enabled = json.optBooleanOrDefault("enabled", true)
            return SlashSkillItem(
                id = id,
                command = rawCommand,
                name = name,
                description = description,
                template = template,
                enabled = enabled
            )
        }

        fun listFromJsonArray(array: JSONArray?): List<SlashSkillItem> {
            if (array == null) return emptyList()
            val result = ArrayList<SlashSkillItem>(array.length())
            for (index in 0 until array.length()) {
                val item = array.optJSONObject(index) ?: continue
                fromJson(item)?.let(result::add)
            }
            return result
        }
    }
}

@Immutable
internal data class MobileSettings(
    // Appearance & Typography
    val onboarded: Boolean = false,
    val readerTheme: ReaderThemeMode = ReaderThemeMode.SYSTEM,
    val readerPalette: ReaderPalette = ReaderPalette.FLYME,
    val readerFontSizeScale: Int = 100,
    val bilingualDisplayOrder: String = "original-first",
    val bilingualSubtitles: Boolean = false,
    // AI & Overview
    val defaultModel: String = "",
    val defaultAiModel: String = "",
    val aiThinkingLevel: String = "default",
    val autoGenerateOverview: Boolean = true,
    val overviewAiSummary: Boolean = true,
    val overviewAiChapters: Boolean = true,
    val overviewAiQuotes: Boolean = true,
    val summaryIncludeComments: Boolean = false,
    val summaryIncludeDanmaku: Boolean = false,
    val aiSystemPrompt: String = "",
    val enableCostGuard: Boolean = false,
    val slashSkills: List<SlashSkillItem> = emptyList(),
    // Subtitles & ASR
    val subtitleTranslateProviderId: String = DEFAULT_TRANSLATE_PROVIDER_ID,
    val subtitleTranslateModel: String = DEFAULT_TRANSLATE_MODEL,
    val subtitleTranslateGlossary: String = "",
    val readerBilingualTargetLang: String = "zh",
    val subtitleSegmentationStrategy: String = "auto",
    val activeAsrProviderId: String = "",
    val asrLanguage: String = "auto",
    val asrAutoFallback: String = "on-demand",
    val asrSiliconFlowPaidConfirmed: Boolean = false,
    val defaultSubtitleExportFormat: String = "srt",
    // Notes & Export
    val notePromptPreset: String = "general",
    val noteCustomPrompt: String = "",
    val noteExportTemplate: String = "",
    val noteIncludeDateInFilename: Boolean = true,
    val obsidianVaultName: String = "",
    val obsidianFolder: String = "",
    // Storage & Search
    val webSearchEnabled: Boolean = true,
    val webSearchMaxToolCalls: Int = 5,
    val allowPaidSearchProviders: Boolean = false,
    val activeSearchProviderId: String = "",
    val videoCacheMaxMb: Int = 150,
    val chatHistoryMaxCount: Int = 0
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
        putIfChanged("bilingualDisplayOrder", bilingualDisplayOrder, previous?.bilingualDisplayOrder)
        putIfChanged("bilingualSubtitles", bilingualSubtitles, previous?.bilingualSubtitles)
        putIfChanged("defaultModel", defaultModel, previous?.defaultModel)
        putIfChanged("defaultAiModel", defaultAiModel, previous?.defaultAiModel)
        putIfChanged("aiThinkingLevel", aiThinkingLevel, previous?.aiThinkingLevel)
        putIfChanged("autoGenerateOverview", autoGenerateOverview, previous?.autoGenerateOverview)
        putIfChanged("overviewAiSummary", overviewAiSummary, previous?.overviewAiSummary)
        putIfChanged("overviewAiChapters", overviewAiChapters, previous?.overviewAiChapters)
        putIfChanged("overviewAiQuotes", overviewAiQuotes, previous?.overviewAiQuotes)
        putIfChanged("summaryIncludeComments", summaryIncludeComments, previous?.summaryIncludeComments)
        putIfChanged("summaryIncludeDanmaku", summaryIncludeDanmaku, previous?.summaryIncludeDanmaku)
        putIfChanged("aiSystemPrompt", aiSystemPrompt, previous?.aiSystemPrompt)
        putIfChanged("enableCostGuard", enableCostGuard, previous?.enableCostGuard)
        putIfChanged("slashSkills", slashSkills, previous?.slashSkills) { list ->
            JSONArray().apply { list.forEach { put(it.toJson()) } }
        }
        putIfChanged("subtitleTranslateProviderId", subtitleTranslateProviderId, previous?.subtitleTranslateProviderId)
        putIfChanged("subtitleTranslateModel", subtitleTranslateModel, previous?.subtitleTranslateModel)
        putIfChanged("subtitleTranslateGlossary", subtitleTranslateGlossary, previous?.subtitleTranslateGlossary)
        putIfChanged("readerBilingualTargetLang", readerBilingualTargetLang, previous?.readerBilingualTargetLang)
        putIfChanged("subtitleSegmentationStrategy", subtitleSegmentationStrategy, previous?.subtitleSegmentationStrategy)
        putIfChanged("activeAsrProviderId", activeAsrProviderId, previous?.activeAsrProviderId)
        putIfChanged("asrLanguage", asrLanguage, previous?.asrLanguage)
        putIfChanged("asrAutoFallback", asrAutoFallback, previous?.asrAutoFallback)
        putIfChanged("asrSiliconFlowPaidConfirmed", asrSiliconFlowPaidConfirmed, previous?.asrSiliconFlowPaidConfirmed)
        putIfChanged("defaultSubtitleExportFormat", defaultSubtitleExportFormat, previous?.defaultSubtitleExportFormat)
        putIfChanged("notePromptPreset", notePromptPreset, previous?.notePromptPreset)
        putIfChanged("noteCustomPrompt", noteCustomPrompt, previous?.noteCustomPrompt)
        putIfChanged("noteExportTemplate", noteExportTemplate, previous?.noteExportTemplate)
        putIfChanged("noteIncludeDateInFilename", noteIncludeDateInFilename, previous?.noteIncludeDateInFilename)
        putIfChanged("obsidianVaultName", obsidianVaultName, previous?.obsidianVaultName)
        putIfChanged("obsidianFolder", obsidianFolder, previous?.obsidianFolder)
        putIfChanged("webSearchEnabled", webSearchEnabled, previous?.webSearchEnabled)
        putIfChanged("webSearchMaxToolCalls", webSearchMaxToolCalls, previous?.webSearchMaxToolCalls)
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
        return fromJson(merged)
    }

    companion object {
        const val DEFAULT_TRANSLATE_PROVIDER_ID = "bilibili-index-translate"
        const val DEFAULT_TRANSLATE_MODEL = "Index-Translate-35B-A3B"

        private val VALID_CACHE_MB = setOf(50, 150, 300, 500, 1024)
        private val VALID_CHAT_HISTORY_MAX = setOf(0, 20, 50, 100, 200)
        private val VALID_THINKING_LEVELS = setOf("default", "off", "minimal", "low", "medium", "high", "xhigh", "max")
        private val VALID_SEGMENTATION = setOf("auto", "rule", "stats", "off")
        private val VALID_ASR_FALLBACK = setOf("always", "on-demand", "manual")
        private val VALID_ASR_LANG = setOf("auto", "zh", "en")
        private val VALID_NOTE_PRESETS = setOf("general", "tutorial", "course", "opinion", "custom")

        fun fromJson(json: JSONObject): MobileSettings {
            val defaults = MobileSettings()
            val rawFormat = json.optNullableString("defaultSubtitleExportFormat")
                ?: json.optNullableString("downloadFormat")
            return MobileSettings(
                onboarded = json.optBooleanOrDefault("onboarded", defaults.onboarded),
                readerTheme = ReaderThemeMode.fromWire(json.optNullableString("readerTheme")),
                readerPalette = ReaderPalette.fromWire(json.optNullableString("readerPalette")),
                readerFontSizeScale = json.optIntOrDefault("readerFontSizeScale", defaults.readerFontSizeScale)
                    .coerceIn(70, 130),
                bilingualDisplayOrder = if (json.optNullableString("bilingualDisplayOrder") == "translation-first") {
                    "translation-first"
                } else {
                    "original-first"
                },
                bilingualSubtitles = json.optBooleanOrDefault("bilingualSubtitles", defaults.bilingualSubtitles),
                defaultModel = json.optStringOrDefault("defaultModel", defaults.defaultModel),
                defaultAiModel = json.optStringOrDefault("defaultAiModel", defaults.defaultAiModel),
                aiThinkingLevel = json.optNullableString("aiThinkingLevel")
                    ?.takeIf { it in VALID_THINKING_LEVELS }
                    ?: defaults.aiThinkingLevel,
                autoGenerateOverview = json.optBooleanOrDefault("autoGenerateOverview", defaults.autoGenerateOverview),
                overviewAiSummary = json.optBooleanOrDefault("overviewAiSummary", defaults.overviewAiSummary),
                overviewAiChapters = json.optBooleanOrDefault("overviewAiChapters", defaults.overviewAiChapters),
                overviewAiQuotes = json.optBooleanOrDefault("overviewAiQuotes", defaults.overviewAiQuotes),
                summaryIncludeComments = json.optBooleanOrDefault("summaryIncludeComments", defaults.summaryIncludeComments),
                summaryIncludeDanmaku = json.optBooleanOrDefault("summaryIncludeDanmaku", defaults.summaryIncludeDanmaku),
                aiSystemPrompt = json.optStringOrDefault("aiSystemPrompt", defaults.aiSystemPrompt),
                enableCostGuard = json.optBooleanOrDefault("enableCostGuard", defaults.enableCostGuard),
                slashSkills = SlashSkillItem.listFromJsonArray(json.optJSONArray("slashSkills")),
                subtitleTranslateProviderId = json.optStringOrDefault(
                    "subtitleTranslateProviderId",
                    defaults.subtitleTranslateProviderId
                ),
                subtitleTranslateModel = json.optStringOrDefault(
                    "subtitleTranslateModel",
                    defaults.subtitleTranslateModel
                ),
                subtitleTranslateGlossary = json.optStringOrDefault(
                    "subtitleTranslateGlossary",
                    defaults.subtitleTranslateGlossary
                ),
                readerBilingualTargetLang = json.optStringOrDefault(
                    "readerBilingualTargetLang",
                    defaults.readerBilingualTargetLang
                ).ifBlank { defaults.readerBilingualTargetLang },
                subtitleSegmentationStrategy = json.optNullableString("subtitleSegmentationStrategy")
                    ?.takeIf { it in VALID_SEGMENTATION }
                    ?: defaults.subtitleSegmentationStrategy,
                activeAsrProviderId = json.optStringOrDefault("activeAsrProviderId", defaults.activeAsrProviderId),
                asrLanguage = json.optNullableString("asrLanguage")
                    ?.takeIf { it in VALID_ASR_LANG }
                    ?: defaults.asrLanguage,
                asrAutoFallback = json.optNullableString("asrAutoFallback")
                    ?.takeIf { it in VALID_ASR_FALLBACK }
                    ?: defaults.asrAutoFallback,
                asrSiliconFlowPaidConfirmed = json.optBooleanOrDefault(
                    "asrSiliconFlowPaidConfirmed",
                    defaults.asrSiliconFlowPaidConfirmed
                ),
                defaultSubtitleExportFormat = normalizeExportFormat(rawFormat),
                notePromptPreset = json.optNullableString("notePromptPreset")
                    ?.takeIf { it in VALID_NOTE_PRESETS }
                    ?: defaults.notePromptPreset,
                noteCustomPrompt = json.optStringOrDefault("noteCustomPrompt", defaults.noteCustomPrompt),
                noteExportTemplate = json.optStringOrDefault("noteExportTemplate", defaults.noteExportTemplate),
                noteIncludeDateInFilename = json.optBooleanOrDefault(
                    "noteIncludeDateInFilename",
                    defaults.noteIncludeDateInFilename
                ),
                obsidianVaultName = json.optStringOrDefault("obsidianVaultName", defaults.obsidianVaultName),
                obsidianFolder = json.optStringOrDefault("obsidianFolder", defaults.obsidianFolder),
                webSearchEnabled = json.optBooleanOrDefault("webSearchEnabled", defaults.webSearchEnabled),
                webSearchMaxToolCalls = json.optIntOrDefault("webSearchMaxToolCalls", defaults.webSearchMaxToolCalls)
                    .coerceIn(1, 20),
                allowPaidSearchProviders = json.optBooleanOrDefault(
                    "allowPaidSearchProviders",
                    defaults.allowPaidSearchProviders
                ),
                activeSearchProviderId = json.optStringOrDefault(
                    "activeSearchProviderId",
                    defaults.activeSearchProviderId
                ),
                videoCacheMaxMb = json.optIntOrDefault("videoCacheMaxMb", defaults.videoCacheMaxMb)
                    .takeIf { it in VALID_CACHE_MB }
                    ?: defaults.videoCacheMaxMb,
                chatHistoryMaxCount = json.optIntOrDefault("chatHistoryMaxCount", defaults.chatHistoryMaxCount)
                    .takeIf { it in VALID_CHAT_HISTORY_MAX }
                    ?: defaults.chatHistoryMaxCount
            )
        }

        private fun normalizeExportFormat(value: String?): String = when {
            value == "vtt" || value?.startsWith("vtt") == true -> "vtt"
            value == "txt" || value?.startsWith("txt") == true -> "txt"
            else -> "srt"
        }
    }
}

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
    val supportsTimestamps: Boolean? = null,
    val language: String? = null,
    val tencentAppId: String? = null,
    val voiceId: String? = null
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
                supportsTimestamps = json.optNullableBoolean("supportsTimestamps"),
                language = json.optNullableString("language"),
                tencentAppId = json.optNullableString("tencentAppId"),
                voiceId = json.optNullableString("voiceId")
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
internal data class AboutLinkModel(
    val id: String,
    val label: String,
    val subtitle: String,
    val url: String
)

@Immutable
internal data class AboutAttributionModel(
    val name: String,
    val role: String,
    val url: String
)

@Immutable
internal data class AboutDisclaimerModel(
    val title: String,
    val body: String
)

@Immutable
internal data class AboutInfoModel(
    val appName: String,
    val tagline: String,
    val licenseName: String,
    val licenseUrl: String,
    val licenseText: String,
    val links: List<AboutLinkModel>,
    val attributions: List<AboutAttributionModel>,
    val disclaimers: List<AboutDisclaimerModel>
) {
    companion object {
        fun fromJson(json: JSONObject): AboutInfoModel {
            val linksArray = json.optJSONArray("links")
            val links = buildList {
                if (linksArray != null) {
                    for (index in 0 until linksArray.length()) {
                        val item = linksArray.optJSONObject(index) ?: continue
                        val url = item.optStringOrDefault("url", "").trim()
                        if (url.isEmpty()) continue
                        add(
                            AboutLinkModel(
                                id = item.optStringOrDefault("id", "").trim(),
                                label = item.optStringOrDefault("label", "").trim(),
                                subtitle = item.optStringOrDefault("subtitle", "").trim(),
                                url = url
                            )
                        )
                    }
                }
            }
            val attrArray = json.optJSONArray("attributions")
            val attributions = buildList {
                if (attrArray != null) {
                    for (index in 0 until attrArray.length()) {
                        val item = attrArray.optJSONObject(index) ?: continue
                        val url = item.optStringOrDefault("url", "").trim()
                        val name = item.optStringOrDefault("name", "").trim()
                        if (url.isEmpty() || name.isEmpty()) continue
                        add(
                            AboutAttributionModel(
                                name = name,
                                role = item.optStringOrDefault("role", "").trim(),
                                url = url
                            )
                        )
                    }
                }
            }
            val discArray = json.optJSONArray("disclaimers")
            val disclaimers = buildList {
                if (discArray != null) {
                    for (index in 0 until discArray.length()) {
                        val item = discArray.optJSONObject(index) ?: continue
                        val title = item.optStringOrDefault("title", "").trim()
                        val body = item.optStringOrDefault("body", "").trim()
                        if (title.isEmpty() && body.isEmpty()) continue
                        add(AboutDisclaimerModel(title = title, body = body))
                    }
                }
            }
            return AboutInfoModel(
                appName = json.optStringOrDefault("appName", "BiliScript"),
                tagline = json.optStringOrDefault("tagline", "Android 原生视频伴读工作台"),
                licenseName = json.optStringOrDefault("licenseName", "MIT License"),
                licenseUrl = json.optStringOrDefault("licenseUrl", "https://github.com/Edmund724/BiliScript/blob/main/LICENSE"),
                licenseText = json.optStringOrDefault("licenseText", ""),
                links = links,
                attributions = attributions,
                disclaimers = disclaimers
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
