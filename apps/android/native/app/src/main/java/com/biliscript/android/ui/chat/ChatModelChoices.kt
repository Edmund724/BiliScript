package com.biliscript.android.ui.chat

import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.remember
import com.biliscript.android.model.MobileSettings
import com.biliscript.android.model.ProviderItem
import com.biliscript.android.model.ThinkingView
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.modelLabel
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
    val shortLabel: String get() = provider.modelLabel(model)
}

@Composable
internal fun rememberChatModelPicker(
    store: ReaderStore,
    choices: List<ChatModelChoice>,
    draft: ChatComposerDraft,
    settings: MobileSettings
): ChatModelPicker {
    val providerId = draft.overrideProviderId ?: settings.defaultModel
    val model = draft.overrideModel ?: settings.defaultAiModel.takeIf { providerId == settings.defaultModel }
    val active = remember(choices, providerId, model) {
        choices.firstOrNull { it.providerId == providerId && it.model == model }
            ?: choices.firstOrNull { it.providerId == providerId }
    }
    val thinking = active?.let {
        rememberThinkingView(
            store, it.provider, it.model, settings.aiThinkingLevel,
            chat = true, chatThinkingLevel = settings.chatThinkingLevel
        )
    }
    return ChatModelPicker(choices, active, thinking, settings.chatThinkingLevel != null)
}

internal fun resolveModelChoices(providers: List<ProviderItem>): List<ChatModelChoice> =
    providers.filter { it.chatAvailable }.flatMap { provider ->
        provider.models.map { ChatModelChoice(provider, it) }
    }
