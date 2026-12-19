package com.biliscript.android.ui.chat

import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.remember
import com.biliscript.android.model.MobileSettings
import com.biliscript.android.model.ProviderItem
import com.biliscript.android.model.ThinkingView
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.displayModelName
import com.biliscript.android.ui.rememberThinkingView

@Immutable
internal data class ChatModelPicker(
    val choices: List<ChatModelChoice>,
    val active: ChatModelChoice?,
    val thinking: ThinkingView?,
    val overridesThinking: Boolean
)

@Immutable
internal data class ChatModelChoice(
    val provider: ProviderItem,
    val model: String
) {
    val providerId: String get() = provider.id
    val providerName: String get() = provider.name.ifBlank { provider.id }
    val key: String get() = "$providerId::$model"
    val shortLabel: String get() = displayModelName(model)
}

private const val SILICONFLOW_TRANSLATE_PROVIDER_ID = "siliconflow-translate"

@Composable
internal fun rememberChatModelPicker(
    store: ReaderStore,
    choices: List<ChatModelChoice>,
    draft: ChatComposerDraft,
    settings: MobileSettings
): ChatModelPicker {
    val providerId = draft.overrideProviderId ?: settings.defaultModel
    val model = draft.overrideModel ?: settings.defaultAiModel
    val active = remember(choices, providerId, model) {
        choices.firstOrNull { it.providerId == providerId && it.model == model }
            ?: choices.firstOrNull { it.providerId == providerId }
            ?: choices.firstOrNull()
    }
    val level = settings.chatThinkingLevel ?: settings.aiThinkingLevel
    val thinking = active?.let { rememberThinkingView(store, it.provider, it.model, level) }
    return ChatModelPicker(choices, active, thinking, level != settings.aiThinkingLevel)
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
            val choice = ChatModelChoice(provider, model)
            if (seen.add(choice.key)) {
                result.add(choice)
            }
        }
    }
    return result
}
