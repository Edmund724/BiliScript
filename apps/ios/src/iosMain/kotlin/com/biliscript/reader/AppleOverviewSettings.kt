package com.biliscript.reader

import com.biliscript.mobile.settings.VideoOpenMode
import androidx.compose.runtime.*
import com.biliscript.mobile.settings.MobileSettings
import com.biliscript.mobile.settings.VideoOpeningCard
import com.biliscript.mobile.settings.SettingsGroupCard
import com.biliscript.mobile.settings.SettingsToggleRow
import com.biliscript.mobile.settings.OverviewChatSettingsPanel
import platform.Foundation.NSUserDefaults

private const val OPEN_MODE = "videoOpenMode"

internal fun saveVideoOpenMode(mode: VideoOpenMode) {
    NSUserDefaults.standardUserDefaults.setObject(mode.name, forKey = OPEN_MODE)
}

internal fun appleVideoOpenMode(): VideoOpenMode {
    val selected = NSUserDefaults.standardUserDefaults.stringForKey(OPEN_MODE)
    return VideoOpenMode.entries.firstOrNull { it.name == selected } ?: VideoOpenMode.READER
}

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
    var opening by remember { mutableStateOf(appleVideoOpenMode()) }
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
        videoOpening = {
            VideoOpeningCard(opening, select = {
                saveVideoOpenMode(it)
                opening = it
                onChanged()
            })
        },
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

@Composable
internal fun AppleTaskAlerts(tasks: TaskHost, revision: Int) {
    var enabled by remember(tasks) { mutableStateOf(false) }
    var checking by remember(tasks) { mutableStateOf(true) }
    var denied by remember(tasks) { mutableStateOf(false) }
    LaunchedEffect(tasks, revision) {
        tasks.readAlerts {
            enabled = it
            checking = false
        }
    }
    SettingsGroupCard(title = "后台任务") {
        SettingsToggleRow(
            title = "任务通知",
            subtitle = if (denied && !enabled) "请在系统设置中允许通知和提醒，然后重新开启。"
                else "离开应用后，转写、总结或对话结束时提醒。系统可能提前暂停任务。",
            checked = enabled, enabled = !checking,
            onCheckedChange = { requested ->
                checking = true
                tasks.setAlerts(requested) {
                    enabled = it
                    denied = requested && !it
                    checking = false
                }
            },
            testTag = "settings_task_notifications"
        )
    }
}
