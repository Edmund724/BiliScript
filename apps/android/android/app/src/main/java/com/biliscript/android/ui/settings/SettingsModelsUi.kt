package com.biliscript.android.ui.settings

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import androidx.compose.runtime.Immutable
import com.biliscript.android.model.MobileSettings
import com.biliscript.android.model.ProviderFamily
import com.biliscript.android.model.ProviderItem
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderThemeMode
import org.json.JSONObject
import java.net.URI
import java.util.Locale

internal enum class SettingsCategory(val title: String) {
    SERVICES("模型与扩展服务"),
    CONTENT("内容与阅读体验"),
    SYSTEM("账号与数据");
}

internal enum class SettingsSection(
    val wireKey: String,
    val title: String,
    val category: SettingsCategory
) {
    AI_PROVIDERS("ai", "AI 模型平台", SettingsCategory.SERVICES),
    VOICE_SEARCH("voice_search", "语音与联网搜索", SettingsCategory.SERVICES),
    APPEARANCE("appearance", "外观与排版", SettingsCategory.CONTENT),
    OVERVIEW_CHAT("overview_chat", "概览、对话与快捷指令", SettingsCategory.CONTENT),
    SUBTITLE("subtitle", "字幕翻译与导出", SettingsCategory.CONTENT),
    NOTES("notes", "视频笔记", SettingsCategory.CONTENT),
    STORAGE("storage", "存储、备份与账号", SettingsCategory.SYSTEM);

    companion object {
        fun forCategory(category: SettingsCategory): List<SettingsSection> =
            entries.filter { it.category == category }

        fun fromWireOrNull(value: String?): SettingsSection? =
            when (value?.trim()?.lowercase(Locale.ROOT)) {
                null, "", "root" -> null
                "ai", "model" -> AI_PROVIDERS
                "voice_search", "asr", "search" -> VOICE_SEARCH
                "appearance", "theme" -> APPEARANCE
                "overview_chat", "overview", "prompt" -> OVERVIEW_CHAT
                "subtitle", "subtitles", "subtitle_asr", "translate" -> SUBTITLE
                "notes", "note", "obsidian" -> NOTES
                "storage", "backup", "cache", "about" -> STORAGE
                else -> null
            }
    }
}

@Immutable
internal data class SettingsSummaries(
    val aiProviders: String,
    val voiceSearch: String,
    val appearance: String,
    val overviewChat: String,
    val subtitle: String,
    val notes: String,
    val storage: String
) {
    fun forSection(section: SettingsSection): String = when (section) {
        SettingsSection.AI_PROVIDERS -> aiProviders
        SettingsSection.VOICE_SEARCH -> voiceSearch
        SettingsSection.APPEARANCE -> appearance
        SettingsSection.OVERVIEW_CHAT -> overviewChat
        SettingsSection.SUBTITLE -> subtitle
        SettingsSection.NOTES -> notes
        SettingsSection.STORAGE -> storage
    }
}

internal fun formatCacheLimitMb(mb: Int): String =
    if (mb >= 1024 && mb % 1024 == 0) "${mb / 1024} GB" else "$mb MB"

private fun displayModelName(model: String): String {
    val trimmed = model.trim()
    val slash = trimmed.lastIndexOf('/')
    return if (slash < 0 || slash == trimmed.lastIndex) trimmed else trimmed.substring(slash + 1)
}

internal fun deriveSettingsSummaries(
    settings: MobileSettings,
    aiProviders: List<ProviderItem>,
    asrProviders: List<ProviderItem>,
    searchProviders: List<ProviderItem>,
    isBiliLoggedIn: Boolean = false,
    @Suppress("UNUSED_PARAMETER") biliUsername: String = ""
): SettingsSummaries {
    val enabledAiProviders = aiProviders.filter { it.enabled }
    val aiSummary = when {
        aiProviders.isEmpty() -> "未配置"
        enabledAiProviders.isEmpty() -> "已全部停用"
        else -> {
            val defaultProviderId = settings.defaultModel.trim()
            val defaultModelId = displayModelName(settings.defaultAiModel)
            val isExplicitlyDisabled = defaultProviderId.isNotEmpty() &&
                aiProviders.any { it.id == defaultProviderId && !it.enabled }
            when {
                defaultModelId.isEmpty() || isExplicitlyDisabled -> "未选模型"
                defaultProviderId.isEmpty() -> defaultModelId
                else -> {
                    val providerLabel = enabledAiProviders
                        .firstOrNull { it.id == defaultProviderId }
                        ?.name
                        ?.trim()
                        ?.ifEmpty { defaultProviderId }
                        ?: defaultProviderId
                    "$providerLabel · $defaultModelId"
                }
            }
        }
    }

    val voiceSearchParts = buildList {
        if (asrProviders.any { it.enabled }) {
            val asrLabel = when (settings.asrAutoFallback.trim().lowercase(Locale.ROOT)) {
                "always" -> "自动转写"
                "on-demand" -> "按需转写"
                else -> "手动转写"
            }
            add(asrLabel)
        }
        if (settings.webSearchEnabled && searchProviders.any { it.enabled }) {
            add("联网开")
        }
    }
    val voiceSearchSummary = if (voiceSearchParts.isEmpty()) {
        "未开启"
    } else {
        voiceSearchParts.joinToString(" · ")
    }

    val appearanceParts = buildList {
        add(
            when (settings.readerTheme) {
                ReaderThemeMode.SYSTEM -> "跟随系统"
                ReaderThemeMode.LIGHT -> "浅色"
                ReaderThemeMode.DARK -> "深色"
            }
        )
        if (settings.readerPalette != ReaderPalette.FLYME) {
            add("Editorial")
        }
        if (settings.readerFontSizeScale != 100) {
            add("${settings.readerFontSizeScale}%")
        }
    }
    val appearanceSummary = appearanceParts.joinToString(" · ")

    val overviewCount =
        (if (settings.overviewAiSummary) 1 else 0) +
        (if (settings.overviewAiChapters) 1 else 0) +
        (if (settings.overviewAiQuotes) 1 else 0)
    val overviewBase = when {
        overviewCount == 0 -> "概览已关"
        !settings.autoGenerateOverview -> "手动概览"
        overviewCount < 3 -> "自动概览 · $overviewCount/3 项"
        else -> "自动概览"
    }
    val overviewChatSummary = if (settings.slashSkills.isNotEmpty()) {
        "$overviewBase · ${settings.slashSkills.size} 条指令"
    } else {
        overviewBase
    }

    val isBuiltinTranslate = settings.subtitleTranslateProviderId.isBlank() ||
        settings.subtitleTranslateProviderId == INDEX_TRANSLATE_PROVIDER_ID
    val translateModelLabel = if (isBuiltinTranslate) {
        displayModelName(settings.subtitleTranslateModel.trim().ifEmpty { INDEX_TRANSLATE_DEFAULT_MODEL })
    } else {
        displayModelName(settings.subtitleTranslateModel)
            .ifEmpty {
                aiProviders.firstOrNull { it.id == settings.subtitleTranslateProviderId }
                    ?.name
                    ?.trim()
                    .orEmpty()
            }
            .ifEmpty { "未选模型" }
    }
    val normalizedExportFormat = settings.defaultSubtitleExportFormat.trim().lowercase(Locale.ROOT)
    val subtitleSummary = if (normalizedExportFormat.isNotEmpty() && normalizedExportFormat != "srt") {
        "$translateModelLabel · ${normalizedExportFormat.uppercase(Locale.ROOT)}"
    } else {
        translateModelLabel
    }

    val notePresetLabel = when (settings.notePromptPreset.trim().lowercase(Locale.ROOT)) {
        "tutorial" -> "操作教程"
        "course" -> "课程体系"
        "opinion" -> "观点拆解"
        "custom" -> "自定义"
        else -> "通用结构化"
    }
    val noteTargetLabel = if (settings.obsidianVaultName.isNotBlank()) "Obsidian" else "本地 .md"
    val notesSummary = "$notePresetLabel · $noteTargetLabel"

    val cacheLimitLabel = "缓存 ${formatCacheLimitMb(settings.videoCacheMaxMb)}"
    val storageSummary = if (isBiliLoggedIn) {
        "已登录 · $cacheLimitLabel"
    } else {
        cacheLimitLabel
    }

    return SettingsSummaries(
        aiProviders = aiSummary,
        voiceSearch = voiceSearchSummary,
        appearance = appearanceSummary,
        overviewChat = overviewChatSummary,
        subtitle = subtitleSummary,
        notes = notesSummary,
        storage = storageSummary
    )
}

@Immutable
internal data class SettingsOption<T>(
    val value: T,
    val label: String,
    val description: String? = null
)

@Immutable
internal data class TencentCredentialFields(
    val secretId: String = "",
    val secretKey: String = "",
    val appId: String = ""
)

internal const val MAX_PROMPT_FIELD_BYTES: Int = 4096
internal const val MAX_OBSIDIAN_FIELD_CHARS: Int = 120
internal const val SILICONFLOW_TRANSLATE_PROVIDER_ID: String = "siliconflow-translate"
internal const val INDEX_TRANSLATE_PROVIDER_ID: String = "bilibili-index-translate"
internal const val INDEX_TRANSLATE_DEFAULT_MODEL: String = "Index-Translate-35B-A3B"

internal val BUILTIN_SLASH_COMMANDS: Set<String> = setOf(
    "note", "fact-check", "code", "critique", "quiz", "clips", "generative_ui"
)

internal val SLASH_COMMAND_REGEX: Regex = Regex("""^[\p{L}\p{N}_-]+$""")

internal const val NOTE_TEMPLATE_VARIABLES_HELP: String =
    "可用变量：{{title}} {{videoId}} {{bvid}} {{site}} {{author}} {{url}} {{date}} {{summary}} {{ai_note}} {{chapters}} {{quotes}} {{notes}} {{subtitles}}"

internal const val DEFAULT_NOTE_EXPORT_TEMPLATE: String = """---
title: "{{title}}"
site: "{{site}}"
video_id: "{{videoId}}"
bvid: "{{bvid}}"
author: "{{author}}"
source: "{{url}}"
date: "{{date}}"
---

# {{title}}

- UP主：{{author}}
- 链接：{{url}}

{{#if summary}}
## 摘要

{{summary}}
{{/if}}

{{#if ai_note}}
## 视频笔记

{{ai_note}}
{{/if}}

{{#if chapters}}
## 章节

{{chapters}}
{{/if}}

{{#if quotes}}
## 金句

{{quotes}}
{{/if}}

{{#if notes}}
## 划词笔记

{{notes}}
{{/if}}"""

internal val THINKING_LEVEL_OPTIONS: List<SettingsOption<String>> = listOf(
    SettingsOption("default", "默认（由模型决定）"),
    SettingsOption("off", "关闭"),
    SettingsOption("minimal", "极低（minimal）"),
    SettingsOption("low", "低（low）"),
    SettingsOption("medium", "中（medium）"),
    SettingsOption("high", "高（high）"),
    SettingsOption("xhigh", "极高（xhigh）"),
    SettingsOption("max", "最大（max）")
)

internal val TARGET_LANG_OPTIONS: List<SettingsOption<String>> = listOf(
    SettingsOption("zh", "中文"),
    SettingsOption("en", "English"),
    SettingsOption("ja", "日语"),
    SettingsOption("ko", "韩语"),
    SettingsOption("de", "德语"),
    SettingsOption("fr", "法语"),
    SettingsOption("es", "西班牙语"),
    SettingsOption("ru", "俄语"),
    SettingsOption("it", "意大利语"),
    SettingsOption("pt", "葡萄牙语"),
    SettingsOption("tr", "土耳其语"),
    SettingsOption("el", "希腊语"),
    SettingsOption("id", "印尼语"),
    SettingsOption("ms", "马来语")
)

internal val SEGMENTATION_STRATEGY_OPTIONS: List<SettingsOption<String>> = listOf(
    SettingsOption("auto", "自动规则断句", "对平台自动字幕与语音转写字幕自动重断句"),
    SettingsOption("rule", "规则重断句", "始终按标点与停顿规则重组句子"),
    SettingsOption("stats", "统计分布断句", "按语速与停顿分布特征分段"),
    SettingsOption("off", "关闭", "保留原始字幕分段")
)

internal val ASR_LANGUAGE_OPTIONS: List<SettingsOption<String>> = listOf(
    SettingsOption("auto", "自动"),
    SettingsOption("zh", "中文"),
    SettingsOption("en", "English")
)

internal val ASR_FALLBACK_OPTIONS: List<SettingsOption<String>> = listOf(
    SettingsOption("always", "全部自动"),
    SettingsOption("on-demand", "按需自动"),
    SettingsOption("manual", "从不自动")
)

internal val SUBTITLE_EXPORT_FORMAT_OPTIONS: List<SettingsOption<String>> = listOf(
    SettingsOption("srt", "SRT"),
    SettingsOption("vtt", "VTT"),
    SettingsOption("txt", "TXT")
)

internal val NOTE_PROMPT_PRESET_OPTIONS: List<SettingsOption<String>> = listOf(
    SettingsOption("general", "通用结构化笔记"),
    SettingsOption("tutorial", "操作教程与步骤"),
    SettingsOption("course", "课程知识体系"),
    SettingsOption("opinion", "观点与论证拆解"),
    SettingsOption("custom", "自定义提示词")
)

internal val VIDEO_CACHE_MB_OPTIONS: List<Int> = listOf(50, 150, 300, 500, 1024)

internal val CHAT_HISTORY_MAX_OPTIONS: List<Int> = listOf(0, 20, 50, 100, 200)

internal val AI_PROTOCOL_OPTIONS: List<SettingsOption<String>> = listOf(
    SettingsOption("openai", "OpenAI 兼容"),
    SettingsOption("anthropic", "Anthropic"),
    SettingsOption("gemini", "Gemini")
)

internal val ASR_TYPE_OPTIONS: List<SettingsOption<String>> = listOf(
    SettingsOption("openai-transcriptions", "OpenAI Transcriptions"),
    SettingsOption("dashscope-paraformer", "阿里云百炼 Paraformer"),
    SettingsOption("tencent-asr", "腾讯云 ASR"),
    SettingsOption("deepseek-asr", "DeepSeek ASR")
)

internal val SEARCH_TYPE_OPTIONS: List<SettingsOption<String>> = listOf(
    SettingsOption("tavily", "Tavily"),
    SettingsOption("exa", "Exa"),
    SettingsOption("firecrawl", "Firecrawl")
)

internal fun utf8ByteLength(text: String): Int = text.toByteArray(Charsets.UTF_8).size

internal fun formatByteCount(bytes: Long): String {
    val safe = bytes.coerceAtLeast(0L)
    return when {
        safe < 1024L -> "$safe B"
        safe < 1024L * 1024L -> String.format(Locale.US, "%.1f KB", safe / 1024.0)
        safe < 1024L * 1024L * 1024L -> String.format(Locale.US, "%.1f MB", safe / (1024.0 * 1024.0))
        else -> String.format(Locale.US, "%.2f GB", safe / (1024.0 * 1024.0 * 1024.0))
    }
}

internal fun validateHttpsBaseUrl(rawUrl: String): String? {
    val trimmed = rawUrl.trim()
    if (trimmed.isEmpty()) return "请输入 HTTPS 接口地址。"
    val uri = try {
        URI(trimmed)
    } catch (_: Throwable) {
        return "接口地址格式无效，请检查后重试。"
    }
    if (!uri.scheme.equals("https", ignoreCase = true)) {
        return "仅支持 HTTPS 接口地址（需以 https:// 开头）。"
    }
    if (uri.host.isNullOrBlank()) {
        return "接口地址缺少有效主机名。"
    }
    if (!uri.rawUserInfo.isNullOrEmpty()) {
        return "接口地址不可包含用户名或密码。"
    }
    if (!uri.rawQuery.isNullOrEmpty() || !uri.rawFragment.isNullOrEmpty()) {
        return "接口地址不可包含查询参数或锚点。"
    }
    return null
}

internal fun isTencentAsrProvider(
    type: String?,
    id: String?,
    presetId: String?,
    baseUrl: String?
): Boolean {
    val normalizedType = type?.trim()?.lowercase(Locale.ROOT)
    val normalizedId = id?.trim()?.lowercase(Locale.ROOT)
    val normalizedPreset = presetId?.trim()?.lowercase(Locale.ROOT)
    if (normalizedType == "tencent-asr" || normalizedType == "tencent") return true
    if (normalizedId == "tencent-asr" || normalizedPreset == "tencent-asr") return true
    val host = runCatching { URI(baseUrl?.trim().orEmpty()).host?.lowercase(Locale.ROOT) }.getOrNull()
    return host == "asr.tencentcloudapi.com" || host == "asr.cloud.tencent.com"
}

internal fun encodeTencentCredentialsJson(
    secretId: String,
    secretKey: String,
    appId: String = ""
): String {
    val cleanId = secretId.trim()
    val cleanKey = secretKey.trim()
    val cleanAppId = appId.trim()
    if (cleanId.isEmpty() && cleanKey.isEmpty() && cleanAppId.isEmpty()) return ""
    val obj = JSONObject()
        .put("secretId", cleanId)
        .put("secretKey", cleanKey)
    if (cleanAppId.isNotEmpty()) {
        obj.put("appId", cleanAppId)
    }
    return obj.toString()
}

internal fun decodeTencentCredentialsJson(raw: String?): TencentCredentialFields {
    val text = raw?.trim().orEmpty()
    if (text.isEmpty()) return TencentCredentialFields()
    return runCatching {
        val obj = JSONObject(text)
        TencentCredentialFields(
            secretId = obj.optString("secretId", "").trim(),
            secretKey = obj.optString("secretKey", "").trim(),
            appId = obj.optString("appId", "").trim()
        )
    }.getOrDefault(TencentCredentialFields())
}

internal fun isLikelyLocalNetworkError(error: String?): Boolean {
    if (error.isNullOrBlank()) return false
    val lower = error.lowercase(Locale.ROOT)
    return error.contains("局域网") ||
        lower.contains("android 17") ||
        lower.contains(".local") ||
        lower.contains("local network")
}

internal fun formatProviderFailureMessage(
    family: ProviderFamily,
    error: String?,
    isLocalNetworkError: Boolean
): String {
    val service = when (family) {
        ProviderFamily.AI -> "AI 服务"
        ProviderFamily.ASR -> "语音转写服务"
        ProviderFamily.SEARCH -> "联网搜索服务"
    }
    val localFailure = isLocalNetworkError || isLikelyLocalNetworkError(error)
    if (localFailure) {
        return "${service}连接失败：Android 17 及以上系统可能限制应用访问局域网（.local 或内网 IP），请核对服务地址与网络权限，或改用公网 HTTPS 地址。"
    }
    return error?.trim()?.takeIf { it.isNotEmpty() }
        ?: "${service}连接测试失败，请检查 HTTPS 接口地址、密钥与平台额度。"
}

internal fun resolveAppVersionName(context: Context): String = runCatching {
    val pkgInfo = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        context.packageManager.getPackageInfo(
            context.packageName,
            PackageManager.PackageInfoFlags.of(0)
        )
    } else {
        @Suppress("DEPRECATION")
        context.packageManager.getPackageInfo(context.packageName, 0)
    }
    pkgInfo.versionName?.takeIf { it.isNotBlank() } ?: "dev"
}.getOrDefault("dev")
