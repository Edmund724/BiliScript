package com.biliscript.android.ui.chat

import com.biliscript.android.model.MobileSettings
import org.json.JSONObject

internal data class ChatTurnSettings(
    val providerId: String,
    val model: String,
    val thinkingLevel: String?,
    val webSearchEnabled: Boolean,
    val activeSearchProviderId: String,
    val allowPaidSearchProviders: Boolean
) {
    constructor(settings: MobileSettings, draft: ChatComposerDraft) : this(
        draft.overrideProviderId ?: settings.defaultModel,
        draft.overrideModel ?: settings.defaultAiModel,
        settings.chatThinkingLevel,
        settings.webSearchEnabled,
        settings.activeSearchProviderId,
        settings.allowPaidSearchProviders
    )

    fun searchJson() = JSONObject()
        .put("webSearchEnabled", webSearchEnabled)
        .put("activeSearchProviderId", activeSearchProviderId)
        .put("allowPaidSearchProviders", allowPaidSearchProviders)
}

internal class AndroidFollowUp(val target: ChatTarget, val settings: ChatTurnSettings) {
    fun compatibleWith(current: AndroidFollowUp): Boolean =
        settings == current.settings &&
            target.clip?.selectedSubtitleId == current.target.clip?.selectedSubtitleId &&
            target.clip?.subtitleBody == current.target.clip?.subtitleBody &&
            target.displayedOverview?.toString() == current.target.displayedOverview?.toString()
}
