package com.biliscript.android.ui.chat

import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import com.biliscript.android.model.MobileSettings
import com.biliscript.android.model.ProviderItem
import com.biliscript.android.model.ThinkingView
import com.biliscript.android.store.ReaderStore
import com.biliscript.mobile.settings.modelLabel
import com.biliscript.android.ui.rememberThinkingView

private val TRANSLATION_ONLY_PROVIDER_IDS = setOf(
    "bilibili-index-translate",
    "chrome-builtin-translator",
    "siliconflow-translate"
)

@Immutable
internal data class ChatModelPicker(
    val choices: List<ChatModelChoice>,
    val active: ChatModelChoice?,
    val thinking: ThinkingView?,
    val overridesThinking: Boolean,
    val emptyLabel: String = "未配置平台"
)

@Immutable
internal data class ChatModelChoice(
    val provider: ProviderItem,
    val model: String
) {
    val providerId: String get() = provider.id
    val providerName: String get() = provider.name.ifBlank { provider.id }
    val shortLabel: String get() = provider.modelLabel(model)
}

private fun ProviderItem.isEnabledAiPlatform(): Boolean =
    enabled && id !in TRANSLATION_ONLY_PROVIDER_IDS && presetId !in TRANSLATION_ONLY_PROVIDER_IDS

private fun ProviderItem.hasChatCredential(): Boolean = !requiresKey || hasSavedKey

private fun chatModelEmptyLabel(providers: List<ProviderItem>, settings: MobileSettings): String {
    val enabled = providers.filter { it.isEnabledAiPlatform() }
    if (enabled.isEmpty()) return "未配置平台"
    val preferredId = settings.defaultModel.trim()
    val preferred = enabled.firstOrNull { it.id == preferredId }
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

@Composable
internal fun rememberChatModelPicker(
    store: ReaderStore,
    choices: List<ChatModelChoice>,
    settings: MobileSettings
): ChatModelPicker {
    val providers by store.aiProviders.collectAsState()
    val preferredId = settings.defaultModel.trim()
    val preferredModel = settings.defaultAiModel.trim()
    val missingDefaultKey = preferredId.isNotBlank() && providers
        .firstOrNull { it.isEnabledAiPlatform() && it.id == preferredId }
        ?.let { !it.hasChatCredential() } == true
    val active = remember(choices, preferredId, preferredModel, missingDefaultKey) {
        if (missingDefaultKey) {
            null
        } else {
            choices.firstOrNull { it.providerId == preferredId && it.model == preferredModel }
                ?: choices.firstOrNull { it.providerId == preferredId }
                ?: choices.firstOrNull()
        }
    }
    val emptyLabel = remember(providers, preferredId, choices.isEmpty(), missingDefaultKey) {
        if (choices.isEmpty() || missingDefaultKey) chatModelEmptyLabel(providers, settings) else "未配置平台"
    }
    val thinking = active?.let {
        rememberThinkingView(
            store, it.provider, it.model, settings.chatThinkingLevel ?: "default"
        )
    }
    return ChatModelPicker(choices, active, thinking, settings.chatThinkingLevel != null, emptyLabel)
}

internal fun resolveModelChoices(providers: List<ProviderItem>): List<ChatModelChoice> =
    providers.filter { it.chatAvailable }.flatMap { provider ->
        provider.models.map { ChatModelChoice(provider, it) }
    }
