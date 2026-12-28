package com.biliscript.reader

import androidx.compose.runtime.*
import com.biliscript.mobile.settings.MobileSettings
import com.biliscript.mobile.settings.OverviewChatSettingsPanel
import platform.Foundation.NSUserDefaults

internal fun appleChatSettings(): MobileSettings {
    val preferences = NSUserDefaults.standardUserDefaults
    val defaults = defaultChatSettings
    fun flag(name: String, fallback: Boolean) =
        if (preferences.objectForKey(name) == null) fallback else preferences.boolForKey(name)
    return defaults.copy(
        overviewSummaryMode = if (preferences.stringForKey("overviewSummaryMode") == "deep") "deep" else defaults.overviewSummaryMode,
        autoGenerateOverview = flag("autoGenerateOverview", defaults.autoGenerateOverview),
        summaryIncludeComments = flag("summaryIncludeComments", defaults.summaryIncludeComments),
        summaryIncludeDanmaku = flag("summaryIncludeDanmaku", defaults.summaryIncludeDanmaku),
        autoGenerateQuestions = flag("autoGenerateQuestions", defaults.autoGenerateQuestions),
        chatFollowUpMode = if (preferences.stringForKey("chatFollowUpMode") == "steer") "steer" else defaults.chatFollowUpMode,
        chatSendOnEnter = flag("chatSendOnEnter", defaults.chatSendOnEnter)
    )
}

@Composable
internal fun AppleOverviewSettings(panel: SearchPanelState, onChanged: () -> Unit) {
    var settings by remember { mutableStateOf(appleChatSettings()) }
    fun change(name: String, value: Any) {
        val preferences = NSUserDefaults.standardUserDefaults
        if (value is Boolean) preferences.setBool(value, forKey = name)
        else preferences.setObject(value, forKey = name)
        settings = appleChatSettings()
        onChanged()
    }
    val search = panel.settings
    OverviewChatSettingsPanel(
        settings = settings.copy(
            webSearchEnabled = search.webSearchEnabled,
            activeSearchProviderId = search.activeSearchProviderId,
            allowPaidSearchProviders = search.allowPaidSearchProviders
        ),
        searchProviders = panel.providers, searchPresets = panel.presets, providerActions = panel.actions,
        onSummaryModeChange = { change("overviewSummaryMode", it) },
        onAutoOverviewChange = { change("autoGenerateOverview", it) },
        onCommentsChange = { change("summaryIncludeComments", it) },
        onDanmakuChange = { change("summaryIncludeDanmaku", it) },
        onAutoQuestionsChange = { change("autoGenerateQuestions", it) },
        onFollowUpModeChange = { change("chatFollowUpMode", it) },
        onEnterToSendChange = { change("chatSendOnEnter", it) },
        onWebSearchChange = panel::setEnabled, onSearchProviderChange = panel::setActive, onPaidSearchChange = panel::setPaid
    )
}
