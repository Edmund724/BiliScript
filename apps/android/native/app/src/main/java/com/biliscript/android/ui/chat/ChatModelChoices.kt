package com.biliscript.android.ui.chat

import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import com.biliscript.android.model.MobileSettings
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.rememberThinkingView
import com.biliscript.mobile.core.buildChatModelPicker
import com.biliscript.mobile.core.isDefaultChatProviderMissingKey
import com.biliscript.mobile.core.resolveActiveChatModelChoice

internal typealias ChatModelPicker = com.biliscript.mobile.chat.ChatModelPicker
internal typealias ChatModelChoice = com.biliscript.mobile.chat.ChatModelChoice

@Composable
internal fun rememberChatModelPicker(
    store: ReaderStore,
    choices: List<ChatModelChoice>,
    settings: MobileSettings
): ChatModelPicker {
    val providers by store.aiProviders.collectAsState()
    val preferredId = settings.defaultModel.trim()
    val preferredModel = settings.defaultAiModel.trim()
    val missingDefaultKey = remember(providers, preferredId) {
        isDefaultChatProviderMissingKey(providers, preferredId)
    }
    val active = remember(choices, preferredId, preferredModel, missingDefaultKey) {
        resolveActiveChatModelChoice(
            choices = choices,
            preferredId = preferredId,
            preferredModel = preferredModel,
            missingDefaultKey = missingDefaultKey,
            allowFallback = true
        )
    }
    val thinking = active?.let {
        rememberThinkingView(
            store, it.provider, it.model, settings.chatThinkingLevel ?: "default"
        )
    }
    return remember(providers, choices, preferredId, preferredModel, thinking, settings.chatThinkingLevel) {
        buildChatModelPicker(
            providers = providers,
            preferredId = preferredId,
            preferredModel = preferredModel,
            thinking = thinking,
            overridesThinking = settings.chatThinkingLevel != null,
            choices = choices,
            allowFallback = true
        )
    }
}
