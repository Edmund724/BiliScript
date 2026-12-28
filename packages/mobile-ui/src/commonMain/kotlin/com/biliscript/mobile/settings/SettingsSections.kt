package com.biliscript.mobile.settings

import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable

internal enum class SettingsCategory(val title: String) {
    SERVICES("AI 服务"),
    CONTENT("功能"),
    SYSTEM("通用");
}

internal enum class SettingsSection(
    val wireKey: String,
    val title: String,
    val subtitle: String,
    val category: SettingsCategory
) {
    AI_PROVIDERS(
        wireKey = "ai",
        title = "AI 模型平台",
        subtitle = "添加平台 · 用量提醒",
        category = SettingsCategory.SERVICES
    ),
    SUBTITLE_RECOGNITION(
        wireKey = "subtitle_recognition",
        title = "字幕识别",
        subtitle = "语音转写 · 实时字幕",
        category = SettingsCategory.SERVICES
    ),
    APPEARANCE(
        wireKey = "appearance",
        title = "外观与阅读",
        subtitle = "主题 · 字体 · 朗读",
        category = SettingsCategory.CONTENT
    ),
    OVERVIEW_CHAT(
        wireKey = "overview_chat",
        title = "总结与对话",
        subtitle = "打开视频 · 联网搜索",
        category = SettingsCategory.CONTENT
    ),
    SUBTITLE(
        wireKey = "subtitle",
        title = "字幕与翻译",
        subtitle = "语言 · 模型 · 导出",
        category = SettingsCategory.CONTENT
    ),
    STORAGE(
        wireKey = "storage",
        title = "存储与备份",
        subtitle = "缓存 · 聊天记录",
        category = SettingsCategory.SYSTEM
    ),
    TRANSFER(
        wireKey = "transfer",
        title = "从电脑导入密钥",
        subtitle = "扫码接收 API Key",
        category = SettingsCategory.SYSTEM
    ),
    FEEDBACK(
        wireKey = "feedback",
        title = "帮助与反馈",
        subtitle = "问题反馈 · 诊断日志",
        category = SettingsCategory.SYSTEM
    ),
    ABOUT(
        wireKey = "about",
        title = "关于 BiliScript",
        subtitle = "检查更新 · 项目许可与第三方声明",
        category = SettingsCategory.SYSTEM
    );

    companion object {
        fun forCategory(category: SettingsCategory, available: Collection<SettingsSection>): List<SettingsSection> =
            entries.filter { it.category == category && it in available }

        fun fromWireOrNull(value: String?): SettingsSection? =
            when (value?.trim()?.lowercase()) {
                null, "", "root" -> null
                "ai", "model" -> AI_PROVIDERS
                "voice_search", "asr", "subtitle_recognition", "subtitle-recognition", "recognition" -> SUBTITLE_RECOGNITION
                "appearance", "theme", "tts" -> APPEARANCE
                "overview_chat", "overview", "search" -> OVERVIEW_CHAT
                "subtitle", "subtitles", "subtitle_asr", "translate" -> SUBTITLE
                "storage", "backup", "cache" -> STORAGE
                "transfer" -> TRANSFER
                "feedback" -> FEEDBACK
                "about" -> ABOUT
                else -> null
            }
    }
}

@Immutable
internal data class SettingsSectionStatuses(
    val aiProviders: String,
    val subtitleRecognition: String,
    val aboutVersion: String = ""
) {
    fun forSection(section: SettingsSection): String = when (section) {
        SettingsSection.AI_PROVIDERS -> aiProviders
        SettingsSection.SUBTITLE_RECOGNITION -> subtitleRecognition
        SettingsSection.ABOUT -> aboutVersion
        else -> ""
    }
}

internal fun formatCacheLimitMb(mb: Int): String =
    if (mb >= 1024 && mb % 1024 == 0) "${mb / 1024} GB" else "$mb MB"

internal inline fun <T> deriveSettingsSectionStatuses(
    aiProviders: List<T>?,
    asrProviders: List<T>?,
    versionName: String,
    unavailable: String = "暂不可用",
    enabled: (T) -> Boolean
): SettingsSectionStatuses {
    val aiStatus = when {
        aiProviders == null -> unavailable
        aiProviders.isEmpty() -> "未配置"
        aiProviders.none(enabled) -> "已停用"
        else -> "已配置"
    }
    val subtitleRecognitionStatus = when {
        asrProviders == null -> unavailable
        asrProviders.any(enabled) -> "已开启"
        else -> "未开启"
    }
    val aboutStatus = versionName.trim().takeIf { it.isNotEmpty() }?.let { "v$it" }.orEmpty()

    return SettingsSectionStatuses(
        aiProviders = aiStatus,
        subtitleRecognition = subtitleRecognitionStatus,
        aboutVersion = aboutStatus
    )
}

@Immutable
internal data class SettingsOption<T>(
    val value: T,
    val label: String,
    val description: String? = null,
    val leadingIcon: (@Composable () -> Unit)? = null
)
