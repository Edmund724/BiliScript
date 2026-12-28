package com.biliscript.mobile.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliScriptTouchMin
import com.biliscript.mobile.theme.BiliSegmentOption
import com.biliscript.mobile.theme.BiliSegmentedControl
import com.biliscript.mobile.theme.codeTextStyle

@Composable
internal fun SubtitleSettingsPanel(
    settings: MobileSettings,
    aiProviders: List<ProviderItem>,
    onTranslationProviderChange: (providerId: String, model: String) -> Unit,
    onModelChange: (String) -> Unit,
    onLanguageChange: (String) -> Unit,
    onExportFormatChange: (String) -> Unit,
    onIncludeDateChange: (Boolean) -> Unit,
    onIncludeTimestampChange: (Boolean) -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    val enabledTranslateAiProviders = remember(aiProviders) {
        aiProviders.filter { it.translationAvailable }
    }
    val translateProviderOptions = remember(enabledTranslateAiProviders, settings.options) {
        buildList {
            add(
                SettingsOption(
                    value = settings.options.indexTranslateProviderId,
                    label = settings.options.indexTranslateLabel,
                    description = settings.options.indexTranslateDefaultModel,
                    leadingIcon = { ProviderLogo(settings.options.indexTranslateProviderId) }
                )
            )
            enabledTranslateAiProviders.forEach { provider ->
                add(
                    SettingsOption(
                        value = provider.id,
                        label = provider.name.ifBlank { provider.id },
                        description = provider.models.firstOrNull()?.let { provider.modelLabel(it) },
                        leadingIcon = { ProviderLogo(provider.presetId) }
                    )
                )
            }
        }
    }
    val translateProviderId = settings.subtitleTranslateProviderId.ifBlank { settings.options.indexTranslateProviderId }
    val selectedTranslateProvider = remember(settings.subtitleTranslateProviderId, enabledTranslateAiProviders) {
        enabledTranslateAiProviders.firstOrNull { it.id == settings.subtitleTranslateProviderId }
    }
    val isBuiltinTranslate = translateProviderId == settings.options.indexTranslateProviderId
    val selectedTranslateLogoId = selectedTranslateProvider?.presetId ?: translateProviderId

    Column(
        modifier = modifier
            .fillMaxWidth()
            .testTag("settings_panel_subtitle"),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.section)
    ) {
        SettingsGroupCard(
            title = "字幕翻译",
            contentPadding = PaddingValues(
                horizontal = BiliScriptSpacing.group,
                vertical = BiliScriptSpacing.detail
            )
        ) {
            SettingsPickerRow(
                title = "字幕翻译平台",
                options = translateProviderOptions,
                selected = translateProviderId,
                valueBelowTitle = translateProviderOptions.firstOrNull { it.value == translateProviderId }
                    ?.label ?: "请重新选择平台",
                leadingIcon = { ProviderLogo(selectedTranslateLogoId) },
                onSelect = { providerId ->
                    val model = if (providerId == settings.options.indexTranslateProviderId) {
                        settings.options.indexTranslateDefaultModel
                    } else {
                        enabledTranslateAiProviders.firstOrNull { it.id == providerId }?.models?.firstOrNull().orEmpty()
                    }
                    onTranslationProviderChange(providerId, model)
                },
                testTag = "settings_translate_provider_picker",
                searchKey = "subtitle.translateSource"
            )

            HorizontalDivider(
                color = colors.border,
                thickness = 1.dp,
                modifier = Modifier.padding(vertical = BiliScriptSpacing.detail)
            )

            if (isBuiltinTranslate) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = BiliScriptTouchMin)
                        .settingsSearchAnchor("subtitle.translateModel")
                        .padding(vertical = BiliScriptSpacing.detail),
                    horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    ProviderLogo(settings.options.indexTranslateProviderId)
                    Text(
                        text = "翻译模型",
                        style = MaterialTheme.typography.bodyLarge,
                        color = colors.textPrimary,
                        maxLines = 1
                    )
                    Text(
                        text = settings.subtitleTranslateModel.ifBlank { settings.options.indexTranslateDefaultModel },
                        style = codeTextStyle(MaterialTheme.typography.bodySmall),
                        color = colors.textSecondary,
                        maxLines = 1,
                        overflow = TextOverflow.StartEllipsis,
                        textAlign = TextAlign.End,
                        modifier = Modifier
                            .weight(1f)
                            .padding(end = BiliScriptSpacing.detail + SettingsPickerChevronSize)
                    )
                }
            } else {
                val translateModels = selectedTranslateProvider?.let { provider ->
                    provider.models.map { modelId ->
                        SettingsOption(
                            value = modelId,
                            label = provider.modelLabel(modelId),
                            leadingIcon = { ProviderLogo(provider.presetId) }
                        )
                    }
                }.orEmpty()
                SettingsPickerRow(
                    title = "翻译模型",
                    options = translateModels,
                    selected = settings.subtitleTranslateModel,
                    valueBelowTitle = translateModels.firstOrNull { it.value == settings.subtitleTranslateModel }?.label
                        ?: "未选择模型",
                    leadingIcon = { ProviderLogo(selectedTranslateLogoId) },
                    enabled = translateModels.isNotEmpty(),
                    onSelect = onModelChange,
                    testTag = "settings_translate_model_picker",
                    searchKey = "subtitle.translateModel"
                )
            }

            HorizontalDivider(
                color = colors.border,
                thickness = 1.dp,
                modifier = Modifier.padding(vertical = BiliScriptSpacing.detail)
            )

            SettingsPickerRow(
                title = "默认翻译语言",
                options = settings.options.targetLanguages.map { SettingsOption(it.value, it.label) },
                selected = settings.readerBilingualTargetLang,
                onSelect = onLanguageChange,
                testTag = "settings_target_lang_picker",
                searchKey = "subtitle.targetLang"
            )
        }

        SettingsGroupCard(title = "字幕导出") {
            Text(
                text = "默认字幕导出格式",
                style = MaterialTheme.typography.bodySmall,
                color = colors.textSecondary
            )
            Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
            BiliSegmentedControl(
                options = settings.options.subtitleExportFormats.map { BiliSegmentOption(it.value, it.label) },
                selected = settings.defaultSubtitleExportFormat,
                onSelect = onExportFormatChange,
                modifier = Modifier
                    .testTag("settings_subtitle_export_format_segment")
                    .settingsSearchAnchor("subtitle.exportFormat")
            )
            HorizontalDivider(
                color = colors.border,
                thickness = 1.dp,
                modifier = Modifier.padding(vertical = BiliScriptSpacing.item)
            )
            SettingsToggleRow(
                title = "导出文件名包含日期",
                checked = settings.includeDateInFilename,
                onCheckedChange = onIncludeDateChange,
                testTag = "settings_subtitle_include_date",
                searchKey = "subtitle.exportIncludeDate"
            )
            SettingsDivider()
            SettingsToggleRow(
                title = "纯文本字幕保留时间戳",
                checked = settings.includeTimestampInBody,
                onCheckedChange = onIncludeTimestampChange,
                testTag = "settings_subtitle_include_timestamp",
                searchKey = "subtitle.includeTimestamp"
            )
        }
    }
}
