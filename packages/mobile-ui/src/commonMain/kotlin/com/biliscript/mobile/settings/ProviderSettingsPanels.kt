package com.biliscript.mobile.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliSegmentOption
import com.biliscript.mobile.theme.BiliSegmentedControl

@Composable
internal fun AiProvidersSettingsPanel(
    settings: MobileSettings,
    aiProviders: List<ProviderItem>,
    aiPresets: List<ProviderItem>,
    providerActions: ProviderActions,
    onCostGuardChange: (Boolean) -> Unit,
    modifier: Modifier = Modifier,
    costGuardEnabled: Boolean = true,
    costGuardTitle: String = "分析长视频用量较大时先确认"
) {
    Column(
        modifier = modifier
            .fillMaxWidth()
            .testTag("settings_panel_ai"),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.section)
    ) {
        ProviderListSection(
            actions = providerActions,
            title = "已配置平台",
            family = ProviderFamily.AI,
            providers = aiProviders,
            presets = aiPresets,
            emptyHint = "暂无已配置平台",
            addSearchKey = "ai.addProvider"
        )

        CostGuardSettings(
            checked = settings.enableCostGuard,
            onChange = onCostGuardChange,
            enabled = costGuardEnabled,
            title = costGuardTitle
        )
    }
}

@Composable
internal fun SubtitleRecognitionSettingsPanel(
    settings: MobileSettings,
    asrProviders: List<ProviderItem>,
    asrPresets: List<ProviderItem>,
    providerActions: ProviderActions,
    onProviderChange: (String) -> Unit,
    onLanguageChange: (String) -> Unit,
    modifier: Modifier = Modifier,
    selectedProviderId: String? = settings.activeAsrProviderId,
    uploadNotice: String = "无字幕时，提问、请求总结、分享或复制字幕会自动上传音频到所选平台，可能产生费用。",
    liveCaption: @Composable () -> Unit = {}
) {
    val colors = BiliScriptTheme.colors
    val enabledAsrProviders = remember(asrProviders) {
        asrProviders.filter { it.enabled && it.type != "custom-streaming" }
    }
    val asrProviderOptions = remember(enabledAsrProviders) {
        buildList<SettingsOption<String?>> {
            add(SettingsOption("", "自动（首个已启用）"))
            enabledAsrProviders.forEach { provider ->
                add(
                    SettingsOption(
                        value = provider.id,
                        label = provider.name.ifBlank { provider.id },
                        description = provider.asrModelLabel(),
                        leadingIcon = { ProviderLogo(provider.presetId) }
                    )
                )
            }
        }
    }
    val showSiliconFlowHint = remember(asrPresets, asrProviders) {
        asrPresets.any { it.id == SILICONFLOW_ASR_PRESET_ID } ||
            asrProviders.any { it.presetId == SILICONFLOW_ASR_PRESET_ID }
    }

    Column(
        modifier = modifier
            .fillMaxWidth()
            .testTag("settings_panel_subtitle_recognition"),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.section)
    ) {
        ProviderListSection(
            actions = providerActions,
            title = "语音识别平台",
            family = ProviderFamily.ASR,
            providers = asrProviders,
            presets = asrPresets,
            emptyHint = "添加语音识别平台后，可转写无字幕视频。",
            addSearchKey = "asr.addProvider",
            footnote = if (showSiliconFlowHint) SILICONFLOW_ASR_FREE_HINT else null
        )

        SettingsGroupCard(title = "转写策略") {
            SettingsPickerRow(
                title = "默认语音转写平台",
                subtitle = uploadNotice,
                options = asrProviderOptions,
                selected = selectedProviderId,
                valueBelowTitle = asrProviderOptions.firstOrNull { it.value == selectedProviderId }
                    ?.label ?: "请重新选择平台",
                onSelect = { it?.let(onProviderChange) },
                testTag = "settings_active_asr_picker",
                searchKey = "asr.defaultProvider"
            )
            SettingsDivider()
            Text(
                text = "语音识别语种",
                style = MaterialTheme.typography.bodySmall,
                color = colors.textSecondary
            )
            Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
            BiliSegmentedControl(
                options = settings.options.asrLanguages.map { BiliSegmentOption(it.value, it.label) },
                selected = settings.asrLanguage,
                onSelect = onLanguageChange,
                modifier = Modifier
                    .testTag("settings_asr_language_segment")
                    .settingsSearchAnchor("asr.language")
            )
        }

        liveCaption()
    }
}
