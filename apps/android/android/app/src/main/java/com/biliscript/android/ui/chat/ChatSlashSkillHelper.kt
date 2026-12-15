package com.biliscript.android.ui.chat

import androidx.compose.runtime.Immutable
import com.biliscript.android.model.ChatSlashSkillMeta
import com.biliscript.android.model.ProviderItem
import com.biliscript.android.model.SlashSkillItem

@Immutable
internal data class ChatQuickPromptItem(
    val label: String,
    val prompt: String
)

@Immutable
internal data class ChatThinkingLevelOption(
    val wireValue: String,
    val label: String
)

@Immutable
internal data class ChatModelChoice(
    val providerId: String,
    val providerName: String,
    val model: String
) {
    val key: String get() = "$providerId::$model"
    val shortLabel: String get() = model.substringAfterLast('/').ifBlank { model }
    val providerModelLabel: String
        get() {
            val platform = providerName.trim()
            return if (platform.isNotEmpty()) "$platform·$shortLabel" else shortLabel
        }
}

private const val SILICONFLOW_TRANSLATE_PROVIDER_ID = "siliconflow-translate"

internal val DEFAULT_CHAT_QUICK_PROMPTS: List<ChatQuickPromptItem> = listOf(
    ChatQuickPromptItem(
        label = "总结核心观点",
        prompt = "用 3 句话总结这个视频，并提炼最关键的观点与结论。"
    ),
    ChatQuickPromptItem(
        label = "提取关键片段",
        prompt = "请按时间顺序提取这期视频最值得回看的关键片段，并附带时间戳与 biliscript-clips 卡片。"
    ),
    ChatQuickPromptItem(
        label = "出几道测验题",
        prompt = "请围绕这期视频的核心知识点出 3 道自测题，使用 biliscript-quiz 卡片格式输出。"
    ),
    ChatQuickPromptItem(
        label = "生成记忆词卡",
        prompt = "请提炼这期视频的关键概念与定义，使用 biliscript-cards 卡片格式输出便于复习的词卡。"
    )
)

internal val CHAT_THINKING_LEVEL_OPTIONS: List<ChatThinkingLevelOption> = listOf(
    ChatThinkingLevelOption("default", "默认"),
    ChatThinkingLevelOption("off", "关闭"),
    ChatThinkingLevelOption("low", "低"),
    ChatThinkingLevelOption("medium", "中"),
    ChatThinkingLevelOption("high", "高")
)

internal fun thinkingLevelLabel(wireValue: String): String = when (wireValue.trim().lowercase()) {
    "off" -> "关闭"
    "minimal" -> "极简"
    "low" -> "低"
    "medium" -> "中"
    "high" -> "高"
    "xhigh" -> "极高"
    "max" -> "最大"
    else -> "默认"
}

internal fun thinkingLevelChipLabel(wireValue: String): String = when (wireValue.trim().lowercase()) {
    "off" -> "Off"
    "minimal" -> "Minimal"
    "low" -> "Low"
    "medium" -> "Medium"
    "high" -> "High"
    "xhigh" -> "Xhigh"
    "max" -> "Max"
    else -> "Default"
}

internal fun resolveModelChoices(providers: List<ProviderItem>): List<ChatModelChoice> {
    val result = mutableListOf<ChatModelChoice>()
    val seen = HashSet<String>()
    providers.forEach { provider ->
        if (!provider.enabled || provider.id == SILICONFLOW_TRANSLATE_PROVIDER_ID) return@forEach
        if (provider.requiresKey && !provider.hasSavedKey) return@forEach
        val models = buildList {
            provider.model?.trim()?.takeIf { it.isNotEmpty() }?.let(::add)
            provider.models.forEach { raw ->
                val clean = raw.trim()
                if (clean.isNotEmpty() && clean !in this) add(clean)
            }
        }
        models.forEach { model ->
            val choice = ChatModelChoice(
                providerId = provider.id,
                providerName = provider.name.ifBlank { provider.id },
                model = model
            )
            if (seen.add(choice.key)) {
                result.add(choice)
            }
        }
    }
    return result
}

internal fun matchLeadingSlashQuery(input: String): String? {
    if (!input.startsWith("/")) return null
    val body = input.substring(1)
    if (body.any { it.isWhitespace() }) return null
    return body.lowercase()
}

internal fun filterEnabledSlashSkills(
    skills: List<SlashSkillItem>,
    query: String? = null
): List<SlashSkillItem> {
    val enabled = skills.filter { it.enabled && it.command.isNotBlank() && it.template.isNotBlank() }
    val normalizedQuery = query?.trim()?.lowercase().orEmpty()
    if (normalizedQuery.isEmpty()) return enabled
    return enabled.filter { skill ->
        skill.command.lowercase().contains(normalizedQuery) ||
            skill.name.lowercase().contains(normalizedQuery) ||
            skill.description.lowercase().contains(normalizedQuery)
    }
}

internal fun SlashSkillItem.toMeta(): ChatSlashSkillMeta = ChatSlashSkillMeta(
    id = id,
    command = command,
    name = name,
    source = if (id.startsWith("builtin:")) "builtin" else "custom"
)

internal fun expandSlashSkillPrompt(skill: SlashSkillItem, userInput: String): String {
    val template = skill.template.trim()
    val extra = userInput.trim()
    if (template.isEmpty()) return extra
    if (template.contains("{{input}}")) {
        return template.replace("{{input}}", extra).trim()
    }
    return if (extra.isNotEmpty()) {
        "$template\n\n## 补充限定与要求\n$extra"
    } else {
        template
    }
}
