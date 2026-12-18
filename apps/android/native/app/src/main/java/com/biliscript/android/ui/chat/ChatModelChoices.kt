package com.biliscript.android.ui.chat

import androidx.compose.runtime.Immutable
import com.biliscript.android.model.ProviderItem
import com.biliscript.android.ui.displayModelName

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
    val shortLabel: String get() = displayModelName(model)
}

private const val SILICONFLOW_TRANSLATE_PROVIDER_ID = "siliconflow-translate"

internal val CHAT_THINKING_LEVEL_OPTIONS: List<ChatThinkingLevelOption> = listOf(
    ChatThinkingLevelOption("default", "默认"),
    ChatThinkingLevelOption("off", "关闭"),
    ChatThinkingLevelOption("low", "低"),
    ChatThinkingLevelOption("medium", "中"),
    ChatThinkingLevelOption("high", "高")
)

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
