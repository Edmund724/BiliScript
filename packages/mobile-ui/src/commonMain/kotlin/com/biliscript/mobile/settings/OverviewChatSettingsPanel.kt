package com.biliscript.mobile.settings

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliSegmentOption

internal enum class VideoOpenMode(val label: String) {
    READER("应用内"), COPY("复制字幕"), SHARE("发给 AI")
}

@Composable
internal fun VideoOpeningCard(
    mode: VideoOpenMode, select: (VideoOpenMode) -> Unit, shareOptions: (@Composable () -> Unit)? = null
) {
    SettingsGroupCard(title = "打开视频") {
        SettingsSegmentedField(
            title = "视频打开方式",
            options = VideoOpenMode.entries.map { BiliSegmentOption(it, it.label) },
            selected = mode,
            onSelect = select,
            testTag = "settings_video_open_mode_segment",
            searchKey = "overview.videoOpenMode"
        )
        if (mode == VideoOpenMode.SHARE) shareOptions?.invoke()
    }
}

@Composable
internal fun OverviewChatSettingsPanel(
    settings: MobileSettings,
    searchProviders: List<ProviderItem>,
    searchPresets: List<ProviderItem>,
    providerActions: ProviderActions,
    onSummaryModeChange: (String) -> Unit,
    onAutoOverviewChange: (Boolean) -> Unit,
    onCommentsChange: (Boolean) -> Unit,
    onDanmakuChange: (Boolean) -> Unit,
    onAutoQuestionsChange: (Boolean) -> Unit,
    onFollowUpModeChange: (String) -> Unit,
    onEnterToSendChange: (Boolean) -> Unit,
    onWebSearchChange: (Boolean) -> Unit,
    onSearchProviderChange: (String) -> Unit,
    onPaidSearchChange: (Boolean) -> Unit,
    modifier: Modifier = Modifier,
    onPersonalMemoriesChange: ((List<PersonalMemoryEntry>) -> Unit)? = null,
    videoOpening: @Composable () -> Unit = {}
) {
    val summaryModeOptions = listOf(
        BiliSegmentOption("fast", "快速"),
        BiliSegmentOption("deep", "深入")
    )
    Column(
        modifier = modifier
            .fillMaxWidth()
            .testTag("settings_panel_overview_chat"),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.section)
    ) {
        videoOpening()
        SettingsGroupCard(title = "应用内总结") {
            SettingsSegmentedField(
                title = "总结默认",
                subtitle = "深入的档位跟随对话",
                options = summaryModeOptions,
                selected = settings.overviewSummaryMode,
                onSelect = onSummaryModeChange,
                testTag = "settings_overview_summary_mode_segment",
                searchKey = "overview.summaryMode"
            )
            SettingsDivider()
            SettingsToggleRow(
                title = "打开视频时自动总结",
                subtitle = "在应用内打开时生成摘要和章节，会消耗所选平台的额度。",
                checked = settings.autoGenerateOverview,
                onCheckedChange = onAutoOverviewChange,
                testTag = "settings_auto_overview_toggle",
                searchKey = "overview.autoGenerate"
            )
            SettingsDivider()
            SettingsToggleRow(
                title = "参考评论",
                subtitle = "从置顶评论、热评及回复、最新评论中补充勘误",
                checked = settings.summaryIncludeComments,
                onCheckedChange = onCommentsChange,
                testTag = "settings_overview_comments_toggle",
                searchKey = "overview.includeComments"
            )
            Spacer(modifier = Modifier.height(BiliScriptSpacing.related))
            SettingsToggleRow(
                title = "参考弹幕",
                subtitle = "补充观众对视频片段的反应",
                checked = settings.summaryIncludeDanmaku,
                onCheckedChange = onDanmakuChange,
                testTag = "settings_overview_danmaku_toggle",
                searchKey = "overview.includeDanmaku"
            )
        }

        SettingsGroupCard(title = "AI 对话") {
            SettingsToggleRow(
                title = "自动生成推荐问题",
                subtitle = "随视频总结和每轮回答生成推荐问题。关闭后，仅在新对话中显示固定提问。",
                checked = settings.autoGenerateQuestions,
                onCheckedChange = onAutoQuestionsChange,
                testTag = "settings_auto_questions_toggle",
                searchKey = "chat.autoGenerateQuestions"
            )
            SettingsDivider()
            SettingsSegmentedField(
                title = "排队消息",
                subtitle = "生成回复时，按 Ctrl + Shift + Enter 或 ⌘ + Shift + Enter 临时切换发送方式",
                options = listOf(BiliSegmentOption("queue", "排队"), BiliSegmentOption("steer", "立即发送")),
                selected = settings.chatFollowUpMode,
                onSelect = onFollowUpModeChange,
                testTag = "settings_chat_follow_up_mode",
                searchKey = "chat.followUpMode"
            )
            SettingsDivider()
            SettingsToggleRow(
                title = "回车键发送",
                subtitle = "关闭后按回车键换行",
                checked = settings.chatSendOnEnter,
                onCheckedChange = onEnterToSendChange,
                testTag = "settings_chat_send_on_enter",
                searchKey = "chat.sendOnEnter"
            )
        }

        if (onPersonalMemoriesChange != null) {
            PersonalMemorySettingsCard(
                items = settings.personalMemories,
                onSave = onPersonalMemoriesChange
            )
        }

        SearchSettingsGroups(
            settings, searchProviders, searchPresets, providerActions, onWebSearchChange,
            onSearchProviderChange, onPaidSearchChange
        )
    }
}

@Composable
internal fun SearchSettingsGroups(
    settings: MobileSettings,
    searchProviders: List<ProviderItem>,
    searchPresets: List<ProviderItem>,
    providerActions: ProviderActions,
    onWebSearchChange: (Boolean) -> Unit,
    onSearchProviderChange: (String) -> Unit,
    onPaidSearchChange: (Boolean) -> Unit
) {
    val enabledSearchProviders = remember(searchProviders) {
        searchProviders.filter { it.enabled }
    }
    val searchProviderOptions = remember(enabledSearchProviders) {
        buildList {
            add(SettingsOption("", "智能调度（自动）", "按可用性与额度自动选择搜索平台"))
            enabledSearchProviders.forEach { provider ->
                add(
                    SettingsOption(
                        value = provider.id,
                        label = provider.name.ifBlank { provider.id },
                        description = provider.type,
                        leadingIcon = { ProviderLogo(provider.presetId) }
                    )
                )
            }
        }
    }

    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.section)
    ) {
        ProviderListSection(
            actions = providerActions,
            title = "搜索平台",
            family = ProviderFamily.SEARCH,
            providers = searchProviders,
            presets = searchPresets,
            emptyHint = "尚未配置搜索平台，可添加 Tavily、Exa 或 Firecrawl。",
            addSearchKey = "search.addProvider"
        )

        SettingsGroupCard(title = "搜索策略") {
            SettingsToggleRow(
                title = "启用联网搜索",
                subtitle = "允许对话按需检索实时资料",
                checked = settings.webSearchEnabled,
                onCheckedChange = onWebSearchChange,
                testTag = "settings_web_search_toggle",
                searchKey = "search.enabled"
            )

            AnimatedVisibility(
                visible = settings.webSearchEnabled,
                enter = expandVertically(animationSpec = tween(200)) + fadeIn(animationSpec = tween(180)),
                exit = shrinkVertically(animationSpec = tween(180)) + fadeOut(animationSpec = tween(140))
            ) {
                Column(modifier = Modifier.fillMaxWidth()) {
                    SettingsDivider()
                    SettingsPickerRow(
                        title = "默认搜索平台",
                        options = searchProviderOptions,
                        selected = settings.activeSearchProviderId,
                        onSelect = onSearchProviderChange,
                        testTag = "settings_active_search_picker",
                        searchKey = "search.defaultProvider"
                    )
                    SettingsDivider()
                    SettingsToggleRow(
                        title = "允许使用付费搜索平台",
                        subtitle = "开启后可在无免费额度时调用付费搜索接口",
                        checked = settings.allowPaidSearchProviders,
                        onCheckedChange = onPaidSearchChange,
                        testTag = "settings_allow_paid_search_toggle",
                        searchKey = "search.allowPaid"
                    )
                }
            }
        }
    }
}
