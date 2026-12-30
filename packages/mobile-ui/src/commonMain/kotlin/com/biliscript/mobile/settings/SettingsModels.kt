package com.biliscript.mobile.settings

import androidx.compose.runtime.Immutable
import com.biliscript.mobile.theme.ReaderFontScale
import com.biliscript.mobile.theme.ReaderPalette
import com.biliscript.mobile.theme.ReaderThemeMode
import kotlinx.serialization.Serializable

@Immutable
@Serializable
internal data class PersonalMemoryEntry(
    val id: String,
    val text: String,
    val createdAt: Long = 0L,
    val updatedAt: Long = 0L
)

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
    val indexTranslateDefaultModel: String = "",
    val siliconFlowTranslateProviderId: String = ""
)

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
    val personalMemories: List<PersonalMemoryEntry> = emptyList(),
    val options: SettingsOptions = SettingsOptions()
) {
    companion object
}

@Immutable
@Serializable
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
    companion object
}

@Immutable
internal data class ProviderTestResult(
    val ok: Boolean,
    val error: String? = null,
    val isLocalNetworkError: Boolean = false
) {
    companion object
}
