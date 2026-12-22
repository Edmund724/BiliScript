package com.biliscript.android.ui.settings

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.DeleteSweep
import androidx.compose.material.icons.outlined.FileDownload
import androidx.compose.material.icons.outlined.FileUpload
import androidx.compose.material.icons.outlined.Share
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.android.ReaderHost
import com.biliscript.android.model.MobileSettings
import com.biliscript.android.model.ProviderFamily
import com.biliscript.android.model.ProviderItem
import com.biliscript.android.model.ReaderFontScale
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderThemeMode
import com.biliscript.android.model.ThinkingView
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.modelLabel
import com.biliscript.android.ui.theme.BiliConfirmDialog
import com.biliscript.android.ui.theme.BiliDangerButton
import com.biliscript.android.ui.theme.BiliPrimaryButton
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.BiliSecondaryButton
import com.biliscript.android.ui.theme.BiliSegmentOption
import com.biliscript.android.ui.theme.BiliSegmentedControl
import com.biliscript.android.ui.theme.BiliSlider
import com.biliscript.android.ui.theme.BiliStatusDot
import com.biliscript.android.ui.theme.BiliStatusTone
import com.biliscript.android.ui.theme.codeTextStyle
import com.biliscript.android.ui.theme.readingPreviewStyle
import com.biliscript.android.ui.theme.tabularNumberStyle
import kotlinx.coroutines.launch
import org.json.JSONObject
import kotlin.math.roundToInt

internal const val VOICE_SEARCH_TAB_ASR = "asr"
internal const val VOICE_SEARCH_TAB_TTS = "tts"
internal const val VOICE_SEARCH_TAB_SEARCH = "search"

@Composable
internal fun AiProvidersSettingsPanel(
    settings: MobileSettings,
    aiProviders: List<ProviderItem>,
    aiPresets: List<ProviderItem>,
    thinking: ThinkingView?,
    onUpdateSettings: suspend (JSONObject) -> Result<MobileSettings>,
    onSelectDefaultChatModel: (providerId: String, modelId: String) -> Unit,
    onToggleProviderEnabled: (ProviderFamily, ProviderItem, Boolean) -> Unit,
    onEditProvider: (ProviderFamily, String) -> Unit,
    onAddProviderFromPreset: (ProviderFamily, String) -> Unit,
    onDeleteProvider: (ProviderFamily, ProviderItem) -> Unit,
    modifier: Modifier = Modifier
) {
    val scope = rememberCoroutineScope()
    val enabledChatProviders = remember(aiProviders) {
        aiProviders.filter { it.defaultAvailable }
    }
    val modelOptions = remember(enabledChatProviders) {
        buildList {
            enabledChatProviders.forEach { provider ->
                val displayName = provider.name.ifBlank { provider.id }
                provider.models.forEach { modelId ->
                    add(
                        SettingsOption(
                            value = "${provider.id}::$modelId",
                            label = displayName,
                            description = provider.modelLabel(modelId),
                            leadingIcon = { ProviderLogo(provider.presetId) }
                        )
                    )
                }
            }
        }
    }
    val selectedComposite = remember(settings.defaultModel, settings.defaultAiModel) {
        if (settings.defaultModel.isNotBlank() && settings.defaultAiModel.isNotBlank()) {
            "${settings.defaultModel}::${settings.defaultAiModel}"
        } else {
            ""
        }
    }

    Column(
        modifier = modifier
            .fillMaxWidth()
            .testTag("settings_panel_ai"),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.section)
    ) {
        ProviderListSection(
            title = "AI 平台",
            family = ProviderFamily.AI,
            providers = aiProviders,
            presets = aiPresets,
            onToggleEnabled = { item, enabled -> onToggleProviderEnabled(ProviderFamily.AI, item, enabled) },
            onEditProvider = { id -> onEditProvider(ProviderFamily.AI, id) },
            onAddFromPreset = { presetId -> onAddProviderFromPreset(ProviderFamily.AI, presetId) },
            onDeleteProvider = { item -> onDeleteProvider(ProviderFamily.AI, item) },
            emptyHint = "添加 AI 平台后即可生成视频总结和提问。",
            addSearchKey = "ai.addProvider"
        )

        SettingsGroupCard(title = "默认模型与用量") {
            val activeDisplay = when {
                selectedComposite.isNotBlank() -> {
                    val provider = enabledChatProviders.firstOrNull { it.id == settings.defaultModel }
                    val providerName = provider?.name?.ifBlank { settings.defaultModel } ?: settings.defaultModel
                    "$providerName/${provider?.modelLabel(settings.defaultAiModel) ?: settings.defaultAiModel}"
                }
                enabledChatProviders.isEmpty() -> "请先启用 AI 平台"
                else -> "未选择模型"
            }
            SettingsPickerRow(
                title = "默认对话模型",
                subtitle = "用于视频总结和对话",
                options = modelOptions,
                selected = selectedComposite,
                valueBelowTitle = activeDisplay,
                enabled = modelOptions.isNotEmpty(),
                onSelect = { composite ->
                    val providerId = composite.substringBefore("::")
                    val modelId = composite.substringAfter("::", "")
                    if (providerId.isNotBlank() && modelId.isNotBlank()) {
                        onSelectDefaultChatModel(providerId, modelId)
                    }
                },
                testTag = "settings_default_model_picker",
                searchKey = "ai.defaultModel"
            )

            if (thinking != null) {
                SettingsDivider()
                SettingsPickerRow(
                    title = "思考强度",
                    subtitle = thinking.hint,
                    options = thinking.entries.map { SettingsOption(it.level, it.label) },
                    selected = thinking.entries.firstOrNull { it.effective }?.level ?: thinking.label,
                    enabled = thinking.entries.isNotEmpty(),
                    onSelect = { level ->
                        if (thinking.entries.any { it.level == level && it.writesPreference }) {
                            scope.launch { onUpdateSettings(JSONObject().put("aiThinkingLevel", level)) }
                        }
                    },
                    testTag = "settings_thinking_level_picker",
                    searchKey = "ai.thinkingLevel"
                )
            }

            SettingsDivider()

            SettingsToggleRow(
                title = "长视频用量较高时提醒我",
                subtitle = "超长字幕发送前提示确认，避免意外消耗额度",
                checked = settings.enableCostGuard,
                onCheckedChange = { checked ->
                    scope.launch { onUpdateSettings(JSONObject().put("enableCostGuard", checked)) }
                },
                testTag = "settings_cost_guard_toggle",
                searchKey = "ai.costGuard"
            )
        }
    }
}

@Composable
internal fun VoiceSearchSettingsPanel(
    settings: MobileSettings,
    asrProviders: List<ProviderItem>,
    asrPresets: List<ProviderItem>,
    searchProviders: List<ProviderItem>,
    searchPresets: List<ProviderItem>,
    onUpdateSettings: (JSONObject) -> Unit,
    onToggleProviderEnabled: (ProviderFamily, ProviderItem, Boolean) -> Unit,
    onEditProvider: (ProviderFamily, String) -> Unit,
    onAddProviderFromPreset: (ProviderFamily, String) -> Unit,
    onDeleteProvider: (ProviderFamily, ProviderItem) -> Unit,
    speechHost: ReaderHost,
    activeSegment: String = VOICE_SEARCH_TAB_ASR,
    onSelectSegment: (String) -> Unit = {},
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    val enabledAsrProviders = remember(asrProviders) {
        asrProviders.filter { it.enabled && it.type != "custom-streaming" }
    }
    val asrProviderOptions = remember(enabledAsrProviders) {
        buildList {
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
                        description = provider.type
                    )
                )
            }
        }
    }

    Column(
        modifier = modifier
            .fillMaxWidth()
            .testTag("settings_panel_voice_search"),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.group)
    ) {
        BiliSegmentedControl(
            options = listOf(
                BiliSegmentOption(VOICE_SEARCH_TAB_ASR, "语音转写"),
                BiliSegmentOption(VOICE_SEARCH_TAB_TTS, "语音合成"),
                BiliSegmentOption(VOICE_SEARCH_TAB_SEARCH, "联网搜索")
            ),
            selected = activeSegment,
            onSelect = onSelectSegment,
            backdropColor = colors.canvas,
            modifier = Modifier.testTag("settings_voice_search_segment")
        )

        AnimatedContent(
            targetState = activeSegment,
            transitionSpec = {
                fadeIn(animationSpec = tween(160)) togetherWith fadeOut(animationSpec = tween(120))
            },
            label = "settings_voice_search_segment_body"
        ) { segment ->
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.section)
            ) {
                if (segment == VOICE_SEARCH_TAB_ASR) {
                    LiveCaptionSettings(settings, asrProviders, asrPresets, onUpdateSettings)
                    ProviderListSection(
                        title = "语音识别平台",
                        family = ProviderFamily.ASR,
                        providers = asrProviders,
                        presets = asrPresets,
                        onToggleEnabled = { item, enabled ->
                            onToggleProviderEnabled(ProviderFamily.ASR, item, enabled)
                        },
                        onEditProvider = { id -> onEditProvider(ProviderFamily.ASR, id) },
                        onAddFromPreset = { presetId -> onAddProviderFromPreset(ProviderFamily.ASR, presetId) },
                        onDeleteProvider = { item -> onDeleteProvider(ProviderFamily.ASR, item) },
                        emptyHint = "添加语音识别平台后，可转写无字幕视频。",
                        addSearchKey = "asr.addProvider"
                    )

                    SettingsGroupCard(title = "转写策略") {
                        SettingsPickerRow(
                            title = "默认语音转写平台",
                            subtitle = "无字幕时，提问、请求总结、分享或复制字幕会自动上传音频到所选平台，可能产生费用。",
                            options = asrProviderOptions,
                            selected = settings.activeAsrProviderId,
                            valueBelowTitle = asrProviderOptions.firstOrNull { it.value == settings.activeAsrProviderId }
                                ?.label ?: "请重新选择平台",
                            onSelect = { providerId ->
                                onUpdateSettings(JSONObject().put("activeAsrProviderId", providerId))
                            },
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
                            onSelect = { lang ->
                                onUpdateSettings(JSONObject().put("asrLanguage", lang))
                            },
                            modifier = Modifier
                                .testTag("settings_asr_language_segment")
                                .settingsSearchAnchor("asr.language")
                        )
                    }
                } else if (segment == VOICE_SEARCH_TAB_TTS) {
                    SpeechSettingsPanel(speechHost)
                } else {
                    ProviderListSection(
                        title = "搜索平台",
                        family = ProviderFamily.SEARCH,
                        providers = searchProviders,
                        presets = searchPresets,
                        onToggleEnabled = { item, enabled ->
                            onToggleProviderEnabled(ProviderFamily.SEARCH, item, enabled)
                        },
                        onEditProvider = { id -> onEditProvider(ProviderFamily.SEARCH, id) },
                        onAddFromPreset = { presetId -> onAddProviderFromPreset(ProviderFamily.SEARCH, presetId) },
                        onDeleteProvider = { item -> onDeleteProvider(ProviderFamily.SEARCH, item) },
                        emptyHint = "尚未配置搜索平台，可添加 Tavily、Exa 或 Firecrawl。",
                        addSearchKey = "search.addProvider"
                    )

                    SettingsGroupCard(title = "搜索策略") {
                        SettingsToggleRow(
                            title = "启用联网搜索",
                            subtitle = "允许对话按需检索实时资料",
                            checked = settings.webSearchEnabled,
                            onCheckedChange = { checked ->
                                onUpdateSettings(JSONObject().put("webSearchEnabled", checked))
                            },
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
                                    onSelect = { providerId ->
                                        onUpdateSettings(JSONObject().put("activeSearchProviderId", providerId))
                                    },
                                    testTag = "settings_active_search_picker",
                                    searchKey = "search.defaultProvider"
                                )
                                SettingsDivider()
                                SettingsToggleRow(
                                    title = "允许使用付费搜索平台",
                                    subtitle = "开启后可在无免费额度时调用付费搜索接口",
                                    checked = settings.allowPaidSearchProviders,
                                    onCheckedChange = { checked ->
                                        onUpdateSettings(JSONObject().put("allowPaidSearchProviders", checked))
                                    },
                                    testTag = "settings_allow_paid_search_toggle",
                                    searchKey = "search.allowPaid"
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun AppearanceSettingsPanel(
    settings: MobileSettings,
    onUpdateSettings: (JSONObject) -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    var localFontScale by remember { mutableIntStateOf(settings.readerFontSizeScale) }
    LaunchedEffect(settings.readerFontSizeScale) {
        localFontScale = settings.readerFontSizeScale
    }

    Column(
        modifier = modifier
            .fillMaxWidth()
            .testTag("settings_panel_appearance"),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.section)
    ) {
        SettingsGroupCard(title = "主题与色板") {
            Text(
                text = "明暗模式",
                style = MaterialTheme.typography.bodySmall,
                color = colors.textSecondary
            )
            Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
            BiliSegmentedControl(
                options = listOf(
                    BiliSegmentOption(ReaderThemeMode.SYSTEM, "跟随系统"),
                    BiliSegmentOption(ReaderThemeMode.LIGHT, "浅色"),
                    BiliSegmentOption(ReaderThemeMode.DARK, "深色")
                ),
                selected = settings.readerTheme,
                onSelect = { mode ->
                    onUpdateSettings(JSONObject().put("readerTheme", mode.wireValue))
                },
                modifier = Modifier
                    .testTag("settings_theme_segment")
                    .settingsSearchAnchor("appearance.theme")
            )

            Spacer(modifier = Modifier.height(BiliScriptSpacing.item))

            Text(
                text = "外观色板",
                style = MaterialTheme.typography.bodySmall,
                color = colors.textSecondary
            )
            Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
            BiliSegmentedControl(
                options = listOf(
                    BiliSegmentOption(ReaderPalette.FLYME, "Flyme"),
                    BiliSegmentOption(ReaderPalette.EDITORIAL, "Editorial")
                ),
                selected = settings.readerPalette,
                onSelect = { palette ->
                    onUpdateSettings(JSONObject().put("readerPalette", palette.wireValue))
                },
                modifier = Modifier
                    .testTag("settings_palette_segment")
                    .settingsSearchAnchor("appearance.palette")
            )
        }

        QuickCompanionSettings()

        SettingsGroupCard(title = "阅读字号") {
            val canReset = localFontScale != ReaderFontScale.DEFAULT || settings.readerFontSizeScale != ReaderFontScale.DEFAULT
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .settingsSearchAnchor("appearance.fontSizeScale"),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Text(
                    text = "阅读字号缩放",
                    style = MaterialTheme.typography.bodyLarge,
                    color = colors.textPrimary
                )
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                ) {
                    if (canReset) {
                        Box(
                            contentAlignment = Alignment.Center,
                            modifier = Modifier
                                .heightIn(min = BiliScriptTouchMin)
                                .clip(RoundedCornerShape(BiliScriptRadius.pill))
                                .clickable(role = Role.Button) {
                                    localFontScale = ReaderFontScale.DEFAULT
                                    onUpdateSettings(JSONObject().put("readerFontSizeScale", ReaderFontScale.DEFAULT))
                                }
                                .padding(horizontal = BiliScriptSpacing.related)
                                .testTag("settings_font_scale_reset")
                        ) {
                            Text(
                                text = "重置",
                                style = MaterialTheme.typography.labelLarge,
                                color = colors.tintedAccentText
                            )
                        }
                    }
                    Text(
                        text = "$localFontScale%",
                        style = tabularNumberStyle(BiliScriptTheme.typography.strongTitle),
                        color = colors.tintedAccentText,
                        modifier = Modifier.testTag("settings_font_scale_value")
                    )
                }
            }
            Spacer(modifier = Modifier.height(BiliScriptSpacing.related))
            Text(
                text = "打开视频后，点按字幕旁的时间即可跳到对应片段。",
                style = readingPreviewStyle(localFontScale),
                color = colors.textSecondary,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("settings_font_scale_preview")
            )
            Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
            BiliSlider(
                value = localFontScale.toFloat(),
                onValueChange = { value ->
                    localFontScale = value.roundToInt().coerceIn(ReaderFontScale.range)
                },
                onValueChangeFinished = {
                    if (localFontScale != settings.readerFontSizeScale) {
                        onUpdateSettings(JSONObject().put("readerFontSizeScale", localFontScale))
                    }
                },
                valueRange = ReaderFontScale.range.first.toFloat()..ReaderFontScale.range.last.toFloat(),
                steps = 11,
                modifier = Modifier.testTag("settings_font_scale_slider")
            )
            Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Text(
                    text = "${ReaderFontScale.range.first}%",
                    style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                    color = colors.textFaint
                )
                Text(
                    text = "${ReaderFontScale.range.last}%",
                    style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                    color = colors.textFaint
                )
            }
        }
    }
}

@Composable
internal fun OverviewChatSettingsPanel(
    store: ReaderStore,
    settings: MobileSettings,
    onUpdateSettings: suspend (JSONObject) -> Result<MobileSettings>,
    modifier: Modifier = Modifier
) {
    val scope = rememberCoroutineScope()

    Column(
        modifier = modifier
            .fillMaxWidth()
            .testTag("settings_panel_overview_chat"),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.section)
    ) {
        VideoOpeningSettings(store)
        SettingsGroupCard(title = "应用内总结") {
            SettingsToggleRow(
                title = "打开视频时自动总结",
                subtitle = "在应用内打开时生成摘要和章节，会消耗所选平台的额度。",
                checked = settings.autoGenerateOverview,
                onCheckedChange = { checked ->
                    scope.launch { onUpdateSettings(JSONObject().put("autoGenerateOverview", checked)) }
                },
                testTag = "settings_auto_overview_toggle",
                searchKey = "overview.autoGenerate"
            )
            SettingsDivider()
            SettingsToggleRow(
                title = "参考热门评论",
                subtitle = "综合高赞评论补充纠错与争议观点",
                checked = settings.summaryIncludeComments,
                onCheckedChange = { checked ->
                    scope.launch { onUpdateSettings(JSONObject().put("summaryIncludeComments", checked)) }
                },
                testTag = "settings_overview_comments_toggle",
                searchKey = "overview.includeComments"
            )
            Spacer(modifier = Modifier.height(BiliScriptSpacing.related))
            SettingsToggleRow(
                title = "参考弹幕",
                subtitle = "补充观众对视频片段的反应",
                checked = settings.summaryIncludeDanmaku,
                onCheckedChange = { checked ->
                    scope.launch { onUpdateSettings(JSONObject().put("summaryIncludeDanmaku", checked)) }
                },
                testTag = "settings_overview_danmaku_toggle",
                searchKey = "overview.includeDanmaku"
            )
        }
    }
}

@Composable
internal fun SubtitleSettingsPanel(
    settings: MobileSettings,
    aiProviders: List<ProviderItem>,
    onUpdateSettings: suspend (JSONObject) -> Result<MobileSettings>,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    val scope = rememberCoroutineScope()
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
                onSelect = { providerId ->
                    scope.launch {
                        if (providerId == settings.options.indexTranslateProviderId) {
                            onUpdateSettings(
                                JSONObject()
                                    .put("subtitleTranslateProviderId", settings.options.indexTranslateProviderId)
                                    .put("subtitleTranslateModel", settings.options.indexTranslateDefaultModel)
                            )
                        } else {
                            val target = enabledTranslateAiProviders.firstOrNull { it.id == providerId }
                            val firstModel = target?.models?.firstOrNull().orEmpty()
                            onUpdateSettings(
                                JSONObject()
                                    .put("subtitleTranslateProviderId", providerId)
                                    .put("subtitleTranslateModel", firstModel)
                            )
                        }
                    }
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
                    provider.models.map { SettingsOption(it, provider.modelLabel(it)) }
                }.orEmpty()
                SettingsPickerRow(
                    title = "翻译模型",
                    options = translateModels,
                    selected = settings.subtitleTranslateModel,
                    valueBelowTitle = translateModels.firstOrNull { it.value == settings.subtitleTranslateModel }?.label
                        ?: "未选择模型",
                    enabled = translateModels.isNotEmpty(),
                    onSelect = { modelId ->
                        scope.launch { onUpdateSettings(JSONObject().put("subtitleTranslateModel", modelId)) }
                    },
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
                onSelect = { lang ->
                    scope.launch { onUpdateSettings(JSONObject().put("readerBilingualTargetLang", lang)) }
                },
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
                onSelect = { format ->
                    scope.launch { onUpdateSettings(JSONObject().put("defaultSubtitleExportFormat", format)) }
                },
                modifier = Modifier
                    .testTag("settings_subtitle_export_format_segment")
                    .settingsSearchAnchor("subtitle.exportFormat")
            )
        }
    }
}

@Composable
internal fun StorageAccountSettingsPanel(
    @Suppress("UNUSED_PARAMETER") store: ReaderStore,
    settings: MobileSettings,
    cacheBytes: Long,
    clearingCache: Boolean,
    clearCacheFailed: Boolean,
    backupBusy: Boolean,
    backupFeedback: Pair<String, Boolean>?,
    onUpdateSettings: (JSONObject) -> Unit,
    onClearDerivedCache: () -> Unit,
    onShareRedactedBackup: () -> Unit,
    onSaveRedactedBackupToSaf: () -> Unit,
    onImportBackupJson: () -> Unit,
    @Suppress("UNUSED_PARAMETER") onOpenAuthLogin: () -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors

    var showClearCacheDialog by remember { mutableStateOf(false) }

    Column(
        modifier = modifier
            .fillMaxWidth()
            .testTag("settings_panel_storage"),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.section)
    ) {
        SettingsGroupCard(title = "存储与缓存") {
            Text(
                text = "视频缓存上限",
                style = MaterialTheme.typography.bodyLarge,
                color = colors.textPrimary
            )
            Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
            Text(
                text = "修改后立即生效，超出上限时优先清理最久未使用的缓存。",
                style = MaterialTheme.typography.bodySmall,
                color = colors.textSecondary
            )
            Spacer(modifier = Modifier.height(BiliScriptSpacing.related))
            SettingsChoiceChips(
                options = settings.options.videoCacheMb.map { mb -> SettingsOption(mb, formatCacheLimitMb(mb)) },
                selected = settings.videoCacheMaxMb,
                onSelect = { mb ->
                    onUpdateSettings(JSONObject().put("videoCacheMaxMb", mb))
                },
                tabular = true,
                tagPrefix = "settings_cache_mb",
                modifier = Modifier.settingsSearchAnchor("storage.cacheMax")
            )

            SettingsDivider()

            Text(
                text = "历史会话保留上限",
                style = MaterialTheme.typography.bodyLarge,
                color = colors.textPrimary
            )
            Spacer(modifier = Modifier.height(BiliScriptSpacing.related))
            SettingsChoiceChips(
                options = settings.options.chatHistoryMaxCount.map { count ->
                    SettingsOption(count, if (count == 0) "不限" else "$count 条")
                },
                selected = settings.chatHistoryMaxCount,
                onSelect = { count ->
                    onUpdateSettings(JSONObject().put("chatHistoryMaxCount", count))
                },
                tabular = true,
                tagPrefix = "settings_chat_history",
                modifier = Modifier.settingsSearchAnchor("storage.chatHistoryMax")
            )

            SettingsDivider()

            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = "已用视频缓存",
                        style = MaterialTheme.typography.bodyLarge,
                        color = colors.textPrimary
                    )
                    Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
                    Text(
                        text = "不含字幕高亮与历史对话",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.textSecondary
                    )
                }
                Text(
                    text = formatByteCount(cacheBytes),
                    style = tabularNumberStyle(MaterialTheme.typography.titleMedium),
                    color = colors.textPrimary,
                    modifier = Modifier.testTag("settings_cache_bytes")
                )
            }
            Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
            BiliDangerButton(
                text = "清空视频缓存",
                onClick = { showClearCacheDialog = true },
                busy = clearingCache,
                leadingIcon = {
                    Icon(
                        imageVector = Icons.Outlined.DeleteSweep,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp)
                    )
                },
                modifier = Modifier
                    .testTag("settings_clear_cache_button")
                    .settingsSearchAnchor("storage.clearCache")
            )
            if (clearCacheFailed) {
                Spacer(modifier = Modifier.height(BiliScriptSpacing.related))
                BiliStatusDot(
                    label = "无法确认清理结果，请重新打开设置查看缓存占用。",
                    tone = BiliStatusTone.WARN
                )
            }
        }

        SettingsGroupCard(title = "配置备份与迁移") {
            Text(
                text = "导出的配置备份自动剔除所有 API 密钥与 B 站登录凭据，兼容桌面端导入；单文件上限 1 MB。",
                style = MaterialTheme.typography.bodySmall,
                color = colors.textSecondary
            )
            Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
            BiliPrimaryButton(
                text = "分享脱敏配置 JSON",
                onClick = onShareRedactedBackup,
                busy = backupBusy,
                leadingIcon = {
                    Icon(
                        imageVector = Icons.Outlined.Share,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp)
                    )
                },
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("settings_export_share_button")
                    .settingsSearchAnchor("backup.share")
            )
            Spacer(modifier = Modifier.height(BiliScriptSpacing.related))
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
            ) {
                BiliSecondaryButton(
                    text = "另存到本地",
                    onClick = onSaveRedactedBackupToSaf,
                    enabled = !backupBusy,
                    leadingIcon = {
                        Icon(
                            imageVector = Icons.Outlined.FileDownload,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp)
                        )
                    },
                    modifier = Modifier
                        .weight(1f)
                        .testTag("settings_export_saf_button")
                        .settingsSearchAnchor("backup.saveLocal")
                )
                BiliSecondaryButton(
                    text = "导入配置 JSON",
                    onClick = onImportBackupJson,
                    enabled = !backupBusy,
                    leadingIcon = {
                        Icon(
                            imageVector = Icons.Outlined.FileUpload,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp)
                        )
                    },
                    modifier = Modifier
                        .weight(1f)
                        .testTag("settings_import_button")
                        .settingsSearchAnchor("backup.import")
                )
            }
            if (backupFeedback != null) {
                val (message, isError) = backupFeedback
                Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(BiliScriptRadius.sm))
                        .background(if (isError) colors.warnSoft else colors.surface2)
                        .padding(BiliScriptSpacing.item)
                        .testTag("settings_backup_feedback"),
                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                ) {
                    BiliStatusDot(
                        label = if (isError) "操作未完成" else "已完成",
                        tone = if (isError) BiliStatusTone.WARN else BiliStatusTone.SUCCESS
                    )
                    Text(
                        text = message,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.textPrimary
                    )
                }
            }
        }
    }

    if (showClearCacheDialog) {
        BiliConfirmDialog(
            title = "清空视频缓存？",
            message = "将清理视频历史记录、字幕、译文和总结。保留字幕高亮和历史对话。",
            confirmLabel = "确认清空",
            destructive = true,
            busy = clearingCache,
            onConfirm = {
                showClearCacheDialog = false
                onClearDerivedCache()
            },
            onDismiss = { showClearCacheDialog = false }
        )
    }
}
