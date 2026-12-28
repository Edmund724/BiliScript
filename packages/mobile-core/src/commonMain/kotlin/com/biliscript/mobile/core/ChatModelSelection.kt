package com.biliscript.mobile.core

import com.biliscript.mobile.chat.ChatModelChoice
import com.biliscript.mobile.chat.ChatModelPicker
import com.biliscript.mobile.chat.ThinkingView
import com.biliscript.mobile.chat.resolveModelChoices
import com.biliscript.mobile.settings.ProviderItem

internal val TRANSLATION_ONLY_AI_PROVIDER_IDS = setOf(
    "bilibili-index-translate",
    "chrome-builtin-translator",
    "siliconflow-translate"
)

internal fun ProviderItem.isEnabledAiPlatform(): Boolean =
    enabled && id !in TRANSLATION_ONLY_AI_PROVIDER_IDS && presetId !in TRANSLATION_ONLY_AI_PROVIDER_IDS

internal fun ProviderItem.hasChatCredential(): Boolean = !requiresKey || hasSavedKey

internal fun isDefaultChatProviderMissingKey(
    providers: List<ProviderItem>,
    preferredId: String
): Boolean {
    val cleanId = preferredId.trim()
    if (cleanId.isEmpty()) return false
    return providers
        .firstOrNull { it.isEnabledAiPlatform() && it.id == cleanId }
        ?.let { !it.hasChatCredential() } == true
}

internal fun resolveChatModelEmptyLabel(
    providers: List<ProviderItem>,
    preferredId: String
): String {
    val enabled = providers.filter { it.isEnabledAiPlatform() }
    if (enabled.isEmpty()) return "未配置平台"
    val cleanId = preferredId.trim()
    val preferred = enabled.firstOrNull { it.id == cleanId }
    if (preferred != null && !preferred.hasChatCredential()) {
        return "${preferred.name.ifBlank { preferred.id }}·未配置密钥"
    }
    if (enabled.none { it.chatAvailable && it.models.isNotEmpty() }) {
        val candidate = preferred ?: enabled.first()
        if (!candidate.hasChatCredential()) {
            return "${candidate.name.ifBlank { candidate.id }}·未配置密钥"
        }
        return "未配置模型"
    }
    return "未配置平台"
}

internal fun resolveActiveChatModelChoice(
    choices: List<ChatModelChoice>,
    preferredId: String,
    preferredModel: String,
    missingDefaultKey: Boolean = false,
    allowFallback: Boolean = true
): ChatModelChoice? {
    if (missingDefaultKey) return null
    val cleanId = preferredId.trim()
    val cleanModel = preferredModel.trim()
    val exact = choices.firstOrNull { it.providerId == cleanId && it.model == cleanModel }
    if (exact != null || !allowFallback) return exact
    return choices.firstOrNull { it.providerId == cleanId } ?: choices.firstOrNull()
}

internal fun buildChatModelPicker(
    providers: List<ProviderItem>,
    preferredId: String,
    preferredModel: String,
    thinking: ThinkingView?,
    overridesThinking: Boolean,
    choices: List<ChatModelChoice> = resolveModelChoices(providers),
    allowFallback: Boolean = true
): ChatModelPicker {
    val missingDefaultKey = isDefaultChatProviderMissingKey(providers, preferredId)
    val active = resolveActiveChatModelChoice(
        choices = choices,
        preferredId = preferredId,
        preferredModel = preferredModel,
        missingDefaultKey = missingDefaultKey,
        allowFallback = allowFallback
    )
    val emptyLabel = if (active == null || choices.isEmpty() || missingDefaultKey) {
        resolveChatModelEmptyLabel(providers, preferredId)
    } else {
        "未配置平台"
    }
    return ChatModelPicker(
        choices = choices,
        active = active,
        thinking = thinking.takeIf { active != null },
        overridesThinking = overridesThinking,
        emptyLabel = emptyLabel
    )
}
