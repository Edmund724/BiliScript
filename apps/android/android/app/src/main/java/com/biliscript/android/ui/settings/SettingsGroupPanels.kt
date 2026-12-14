package com.biliscript.android.ui.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.DeleteSweep
import androidx.compose.material.icons.rounded.FileDownload
import androidx.compose.material.icons.rounded.FileUpload
import androidx.compose.material.icons.rounded.Share
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.biliscript.android.model.MobileSettings
import com.biliscript.android.model.ProviderFamily
import com.biliscript.android.model.ProviderItem
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderThemeMode
import com.biliscript.android.model.SlashSkillItem
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.auth.AccountStatusCard
import com.biliscript.android.ui.theme.BiliConfirmDialog
import com.biliscript.android.ui.theme.BiliDangerButton
import com.biliscript.android.ui.theme.BiliPrimaryButton
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliSecondaryButton
import com.biliscript.android.ui.theme.BiliSegmentOption
import com.biliscript.android.ui.theme.BiliSegmentedControl
import com.biliscript.android.ui.theme.BiliStatusDot
import com.biliscript.android.ui.theme.BiliStatusTone
import com.biliscript.android.ui.theme.tabularNumberStyle
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.roundToInt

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
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.lg)
    ) {
        SettingsGroupCard(title = "主题与色板") {
            Text(
                text = "明暗模式",
                style = MaterialTheme.typography.bodySmall,
                color = colors.textSecondary
            )
            Spacer(modifier = Modifier.height(BiliScriptSpacing.xs))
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
                modifier = Modifier.testTag("settings_theme_segment")
            )

            Spacer(modifier = Modifier.height(BiliScriptSpacing.md))

            Text(
                text = "外观色板",
                style = MaterialTheme.typography.bodySmall,
                color = colors.textSecondary
            )
            Spacer(modifier = Modifier.height(BiliScriptSpacing.xs))
            BiliSegmentedControl(
                options = listOf(
                    BiliSegmentOption(ReaderPalette.FLYME, "Flyme"),
                    BiliSegmentOption(ReaderPalette.EDITORIAL, "Editorial")
                ),
                selected = settings.readerPalette,
                onSelect = { palette ->
                    onUpdateSettings(JSONObject().put("readerPalette", palette.wireValue))
                },
                modifier = Modifier.testTag("settings_palette_segment")
            )
        }

        SettingsGroupCard(title = "阅读字号") {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Text(
                    text = "阅读字号缩放",
                    style = MaterialTheme.typography.bodyLarge,
                    color = colors.textPrimary
                )
                Text(
                    text = "$localFontScale%",
                    style = tabularNumberStyle(MaterialTheme.typography.titleMedium),
                    color = colors.accent,
                    modifier = Modifier.testTag("settings_font_scale_value")
                )
            }
            Spacer(modifier = Modifier.height(BiliScriptSpacing.xs))
            Slider(
                value = localFontScale.toFloat(),
                onValueChange = { value ->
                    localFontScale = value.roundToInt().coerceIn(70, 130)
                },
                onValueChangeFinished = {
                    if (localFontScale != settings.readerFontSizeScale) {
                        onUpdateSettings(JSONObject().put("readerFontSizeScale", localFontScale))
                    }
                },
                valueRange = 70f..130f,
                steps = 11,
                colors = SliderDefaults.colors(
                    thumbColor = colors.accent,
                    activeTrackColor = colors.accent,
                    inactiveTrackColor = colors.surface3
                ),
                modifier = Modifier.testTag("settings_font_scale_slider")
            )
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Text(
                    text = "70%",
                    style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                    color = colors.textFaint
                )
                BiliSecondaryButton(
                    text = "重置为 100%",
                    enabled = localFontScale != 100 || settings.readerFontSizeScale != 100,
                    onClick = {
                        localFontScale = 100
                        onUpdateSettings(JSONObject().put("readerFontSizeScale", 100))
                    },
                    modifier = Modifier.testTag("settings_font_scale_reset")
                )
                Text(
                    text = "130%",
                    style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                    color = colors.textFaint
                )
            }
        }

        SettingsGroupCard(title = "双语字幕排版") {
            SettingsToggleRow(
                title = "默认开启双语字幕",
                subtitle = "打开视频时自动加载并展示译文副轨",
                checked = settings.bilingualSubtitles,
                onCheckedChange = { checked ->
                    onUpdateSettings(JSONObject().put("bilingualSubtitles", checked))
                },
                testTag = "settings_bilingual_subtitles_toggle"
            )
            SettingsDivider()
            Text(
                text = "双语字幕上下主次顺序",
                style = MaterialTheme.typography.bodySmall,
                color = colors.textSecondary
            )
            Spacer(modifier = Modifier.height(BiliScriptSpacing.xs))
            BiliSegmentedControl(
                options = listOf(
                    BiliSegmentOption("original-first", "原文优先"),
                    BiliSegmentOption("translation-first", "译文优先")
                ),
                selected = settings.bilingualDisplayOrder,
                onSelect = { order ->
                    onUpdateSettings(JSONObject().put("bilingualDisplayOrder", order))
                },
                modifier = Modifier.testTag("settings_bilingual_order_segment")
            )
        }
    }
}

@Composable
internal fun AiSettingsPanel(
    settings: MobileSettings,
    aiProviders: List<ProviderItem>,
    aiPresets: List<ProviderItem>,
    onUpdateSettings: suspend (JSONObject) -> Result<MobileSettings>,
    onSelectDefaultChatModel: (providerId: String, modelId: String) -> Unit,
    onToggleProviderEnabled: (ProviderFamily, ProviderItem, Boolean) -> Unit,
    onEditProvider: (ProviderFamily, String) -> Unit,
    onAddProviderFromPreset: (ProviderFamily, String) -> Unit,
    onDeleteProvider: (ProviderFamily, ProviderItem) -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    val scope = rememberCoroutineScope()
    val enabledChatProviders = remember(aiProviders) {
        aiProviders.filter { it.enabled && it.id != SILICONFLOW_TRANSLATE_PROVIDER_ID }
    }
    val modelOptions = remember(enabledChatProviders) {
        buildList {
            enabledChatProviders.forEach { provider ->
                val displayName = provider.name.ifBlank { provider.id }
                provider.models.forEach { modelId ->
                    add(
                        SettingsOption(
                            value = "${provider.id}::$modelId",
                            label = "$displayName · $modelId",
                            description = provider.id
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

    var manualModelInput by remember { mutableStateOf("") }
    var systemPromptDraft by remember { mutableStateOf(settings.aiSystemPrompt) }
    var savingPrompt by remember { mutableStateOf(false) }

    LaunchedEffect(settings.aiSystemPrompt) {
        systemPromptDraft = settings.aiSystemPrompt
        savingPrompt = false
    }

    Column(
        modifier = modifier
            .fillMaxWidth()
            .testTag("settings_panel_ai"),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.lg)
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
            emptyHint = "尚未配置 AI 平台，添加后即可启用视频概览、对话与 AI 字幕翻译。"
        )

        SettingsGroupCard(title = "默认模型与思考强度") {
            val activeDisplay = when {
                selectedComposite.isNotBlank() -> {
                    val providerName = enabledChatProviders
                        .firstOrNull { it.id == settings.defaultModel }
                        ?.name
                        ?.ifBlank { settings.defaultModel }
                        ?: settings.defaultModel
                    "$providerName · ${settings.defaultAiModel}"
                }
                enabledChatProviders.isEmpty() -> "请先启用 AI 平台"
                else -> "未选择模型"
            }
            SettingsPickerRow(
                title = "默认对话模型",
                subtitle = "用于视频概览、对话与笔记生成",
                options = modelOptions,
                selected = selectedComposite,
                selectedDisplayOverride = activeDisplay,
                enabled = modelOptions.isNotEmpty(),
                monospaceValue = selectedComposite.isNotBlank(),
                onSelect = { composite ->
                    val providerId = composite.substringBefore("::")
                    val modelId = composite.substringAfter("::", "")
                    if (providerId.isNotBlank() && modelId.isNotBlank()) {
                        onSelectDefaultChatModel(providerId, modelId)
                    }
                },
                testTag = "settings_default_model_picker"
            )

            if (enabledChatProviders.isNotEmpty()) {
                Spacer(modifier = Modifier.height(BiliScriptSpacing.sm))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.Bottom,
                    horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)
                ) {
                    SettingsTextField(
                        label = "自由指定模型（model 或 providerId::model）",
                        value = manualModelInput,
                        onValueChange = { manualModelInput = it },
                        placeholder = "例如 deepseek::deepseek-chat",
                        monospace = true,
                        modifier = Modifier.weight(1f),
                        fieldTestTag = "settings_manual_default_model_input"
                    )
                    BiliSecondaryButton(
                        text = "应用",
                        enabled = manualModelInput.trim().isNotEmpty(),
                        onClick = {
                            val raw = manualModelInput.trim()
                            val (targetProviderId, targetModelId) = if (raw.contains("::")) {
                                raw.substringBefore("::").trim() to raw.substringAfter("::").trim()
                            } else {
                                val fallbackProvider = settings.defaultModel.ifBlank {
                                    enabledChatProviders.firstOrNull()?.id.orEmpty()
                                }
                                fallbackProvider to raw
                            }
                            if (targetProviderId.isNotBlank() && targetModelId.isNotBlank()) {
                                onSelectDefaultChatModel(targetProviderId, targetModelId)
                                manualModelInput = ""
                            }
                        },
                        modifier = Modifier.testTag("settings_manual_default_model_apply")
                    )
                }
            }

            SettingsDivider()

            SettingsPickerRow(
                title = "思考强度",
                subtitle = "控制支持推理链的模型的思考深度",
                options = THINKING_LEVEL_OPTIONS,
                selected = settings.aiThinkingLevel,
                onSelect = { level ->
                    scope.launch { onUpdateSettings(JSONObject().put("aiThinkingLevel", level)) }
                },
                testTag = "settings_thinking_level_picker"
            )
        }

        SettingsGroupCard(title = "视频概览") {
            SettingsToggleRow(
                title = "打开视频自动生成概览",
                subtitle = "字幕就绪后自动触发视频概览",
                checked = settings.autoGenerateOverview,
                onCheckedChange = { checked ->
                    scope.launch { onUpdateSettings(JSONObject().put("autoGenerateOverview", checked)) }
                },
                testTag = "settings_auto_overview_toggle"
            )
            SettingsDivider()
            SettingsToggleRow(
                title = "生成摘要",
                checked = settings.overviewAiSummary,
                onCheckedChange = { checked ->
                    scope.launch { onUpdateSettings(JSONObject().put("overviewAiSummary", checked)) }
                },
                testTag = "settings_overview_summary_toggle"
            )
            SettingsToggleRow(
                title = "生成章节",
                checked = settings.overviewAiChapters,
                onCheckedChange = { checked ->
                    scope.launch { onUpdateSettings(JSONObject().put("overviewAiChapters", checked)) }
                },
                testTag = "settings_overview_chapters_toggle"
            )
            SettingsToggleRow(
                title = "生成金句",
                checked = settings.overviewAiQuotes,
                onCheckedChange = { checked ->
                    scope.launch { onUpdateSettings(JSONObject().put("overviewAiQuotes", checked)) }
                },
                testTag = "settings_overview_quotes_toggle"
            )
            SettingsDivider()
            SettingsToggleRow(
                title = "概览纳入热评",
                subtitle = "综合高赞评论补充纠错与争议观点",
                checked = settings.summaryIncludeComments,
                onCheckedChange = { checked ->
                    scope.launch { onUpdateSettings(JSONObject().put("summaryIncludeComments", checked)) }
                },
                testTag = "settings_overview_comments_toggle"
            )
            SettingsToggleRow(
                title = "概览纳入弹幕",
                subtitle = "参考高频弹幕捕捉高能与关键吐槽",
                checked = settings.summaryIncludeDanmaku,
                onCheckedChange = { checked ->
                    scope.launch { onUpdateSettings(JSONObject().put("summaryIncludeDanmaku", checked)) }
                },
                testTag = "settings_overview_danmaku_toggle"
            )
        }

        SettingsGroupCard(title = "护栏与系统提示词") {
            SettingsToggleRow(
                title = "长视频高消耗确认护栏",
                subtitle = "超长字幕发送前提示确认，避免意外消耗额度",
                checked = settings.enableCostGuard,
                onCheckedChange = { checked ->
                    scope.launch { onUpdateSettings(JSONObject().put("enableCostGuard", checked)) }
                },
                testTag = "settings_cost_guard_toggle"
            )
            SettingsDivider()
            SettingsMultilineEditor(
                label = "自定义系统提示词",
                value = systemPromptDraft,
                onValueChange = { systemPromptDraft = it },
                onSave = {
                    scope.launch {
                        savingPrompt = true
                        onUpdateSettings(JSONObject().put("aiSystemPrompt", systemPromptDraft.trim()))
                            .onSuccess { updated -> systemPromptDraft = updated.aiSystemPrompt }
                        savingPrompt = false
                    }
                },
                hasUnsavedChanges = systemPromptDraft.trim() != settings.aiSystemPrompt.trim(),
                placeholder = "留空或恢复默认以使用内置视频分析系统提示词",
                helperText = "UTF-8 编码上限 4096 字节。",
                maxBytes = MAX_PROMPT_FIELD_BYTES,
                saving = savingPrompt,
                secondaryActionLabel = "恢复默认",
                onSecondaryAction = {
                    scope.launch {
                        savingPrompt = true
                        onUpdateSettings(JSONObject().put("aiSystemPrompt", ""))
                            .onSuccess { updated -> systemPromptDraft = updated.aiSystemPrompt }
                        savingPrompt = false
                    }
                },
                fieldTestTag = "settings_ai_system_prompt_input",
                saveButtonTestTag = "settings_ai_system_prompt_save"
            )
        }

        SlashSkillsSection(
            skills = settings.slashSkills,
            onUpdateSkills = { nextSkills: List<SlashSkillItem> ->
                val array = JSONArray().apply { nextSkills.forEach { put(it.toJson()) } }
                scope.launch { onUpdateSettings(JSONObject().put("slashSkills", array)) }
            }
        )
    }
}

@Composable
internal fun SubtitleAsrSettingsPanel(
    settings: MobileSettings,
    aiProviders: List<ProviderItem>,
    asrProviders: List<ProviderItem>,
    asrPresets: List<ProviderItem>,
    onUpdateSettings: suspend (JSONObject) -> Result<MobileSettings>,
    onSelectTranslateModel: (providerId: String, modelId: String) -> Unit,
    onToggleProviderEnabled: (ProviderFamily, ProviderItem, Boolean) -> Unit,
    onEditProvider: (ProviderFamily, String) -> Unit,
    onAddProviderFromPreset: (ProviderFamily, String) -> Unit,
    onDeleteProvider: (ProviderFamily, ProviderItem) -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    val scope = rememberCoroutineScope()
    val enabledTranslateAiProviders = remember(aiProviders) {
        aiProviders.filter { it.enabled }
    }
    val translateProviderOptions = remember(enabledTranslateAiProviders) {
        buildList {
            add(
                SettingsOption(
                    value = INDEX_TRANSLATE_PROVIDER_ID,
                    label = "Bilibili Index-Translate（内置免密钥）",
                    description = INDEX_TRANSLATE_DEFAULT_MODEL
                )
            )
            enabledTranslateAiProviders.forEach { provider ->
                add(
                    SettingsOption(
                        value = provider.id,
                        label = provider.name.ifBlank { provider.id },
                        description = provider.models.firstOrNull()
                    )
                )
            }
        }
    }
    val selectedTranslateProvider = remember(settings.subtitleTranslateProviderId, enabledTranslateAiProviders) {
        enabledTranslateAiProviders.firstOrNull { it.id == settings.subtitleTranslateProviderId }
    }
    val isBuiltinTranslate = settings.subtitleTranslateProviderId.isBlank() ||
        settings.subtitleTranslateProviderId == INDEX_TRANSLATE_PROVIDER_ID

    var customTranslateModelInput by remember { mutableStateOf("") }
    var glossaryDraft by remember { mutableStateOf(settings.subtitleTranslateGlossary) }
    var savingGlossary by remember { mutableStateOf(false) }

    LaunchedEffect(settings.subtitleTranslateGlossary) {
        glossaryDraft = settings.subtitleTranslateGlossary
        savingGlossary = false
    }

    val enabledAsrProviders = remember(asrProviders) {
        asrProviders.filter { it.enabled }
    }
    val asrProviderOptions = remember(enabledAsrProviders) {
        buildList {
            add(SettingsOption("", "自动选择首个已启用平台"))
            enabledAsrProviders.forEach { provider ->
                add(
                    SettingsOption(
                        value = provider.id,
                        label = provider.name.ifBlank { provider.id },
                        description = provider.model?.takeIf { it.isNotBlank() } ?: provider.type
                    )
                )
            }
        }
    }

    Column(
        modifier = modifier
            .fillMaxWidth()
            .testTag("settings_panel_subtitle_asr"),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.lg)
    ) {
        SettingsGroupCard(title = "字幕翻译与断句") {
            SettingsPickerRow(
                title = "字幕翻译平台",
                options = translateProviderOptions,
                selected = settings.subtitleTranslateProviderId.ifBlank { INDEX_TRANSLATE_PROVIDER_ID },
                onSelect = { providerId ->
                    scope.launch {
                        if (providerId == INDEX_TRANSLATE_PROVIDER_ID) {
                            onUpdateSettings(
                                JSONObject()
                                    .put("subtitleTranslateProviderId", INDEX_TRANSLATE_PROVIDER_ID)
                                    .put("subtitleTranslateModel", INDEX_TRANSLATE_DEFAULT_MODEL)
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
                testTag = "settings_translate_provider_picker"
            )

            SettingsDivider()

            if (isBuiltinTranslate) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = "翻译模型",
                        style = MaterialTheme.typography.bodyLarge,
                        color = colors.textPrimary
                    )
                    Text(
                        text = settings.subtitleTranslateModel.ifBlank { INDEX_TRANSLATE_DEFAULT_MODEL },
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.textSecondary
                    )
                }
            } else {
                val translateModels = selectedTranslateProvider?.models.orEmpty()
                SettingsPickerRow(
                    title = "翻译模型",
                    options = translateModels.map { SettingsOption(it, it) },
                    selected = settings.subtitleTranslateModel,
                    selectedDisplayOverride = settings.subtitleTranslateModel.ifBlank { "未选择模型" },
                    enabled = translateModels.isNotEmpty(),
                    monospaceValue = true,
                    onSelect = { modelId ->
                        scope.launch { onUpdateSettings(JSONObject().put("subtitleTranslateModel", modelId)) }
                    },
                    testTag = "settings_translate_model_picker"
                )
                Spacer(modifier = Modifier.height(BiliScriptSpacing.sm))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.Bottom,
                    horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)
                ) {
                    SettingsTextField(
                        label = "自由指定翻译模型",
                        value = customTranslateModelInput,
                        onValueChange = { customTranslateModelInput = it },
                        placeholder = "输入模型 ID",
                        monospace = true,
                        modifier = Modifier.weight(1f)
                    )
                    BiliSecondaryButton(
                        text = "应用",
                        enabled = customTranslateModelInput.trim().isNotEmpty(),
                        onClick = {
                            val modelId = customTranslateModelInput.trim()
                            if (modelId.isNotEmpty()) {
                                onSelectTranslateModel(settings.subtitleTranslateProviderId, modelId)
                                customTranslateModelInput = ""
                            }
                        }
                    )
                }
            }

            SettingsDivider()

            SettingsPickerRow(
                title = "默认双语目标语种",
                options = TARGET_LANG_OPTIONS,
                selected = settings.readerBilingualTargetLang,
                onSelect = { lang ->
                    scope.launch { onUpdateSettings(JSONObject().put("readerBilingualTargetLang", lang)) }
                },
                testTag = "settings_target_lang_picker"
            )

            SettingsDivider()

            SettingsPickerRow(
                title = "字幕断句策略",
                options = SEGMENTATION_STRATEGY_OPTIONS,
                selected = settings.subtitleSegmentationStrategy,
                onSelect = { strategy ->
                    scope.launch { onUpdateSettings(JSONObject().put("subtitleSegmentationStrategy", strategy)) }
                },
                testTag = "settings_segmentation_picker"
            )

            SettingsDivider()

            SettingsMultilineEditor(
                label = "翻译自定义术语表",
                value = glossaryDraft,
                onValueChange = { glossaryDraft = it },
                onSave = {
                    scope.launch {
                        savingGlossary = true
                        onUpdateSettings(JSONObject().put("subtitleTranslateGlossary", glossaryDraft))
                            .onSuccess { updated -> glossaryDraft = updated.subtitleTranslateGlossary }
                        savingGlossary = false
                    }
                },
                hasUnsavedChanges = glossaryDraft != settings.subtitleTranslateGlossary,
                placeholder = "每行一条，例如：\nAgent = 智能体\nLLM = 大语言模型",
                helperText = "按「原文 = 译文」格式每行填写一条，上限 4096 字节。",
                maxBytes = MAX_PROMPT_FIELD_BYTES,
                saving = savingGlossary,
                fieldTestTag = "settings_glossary_input",
                saveButtonTestTag = "settings_glossary_save"
            )
        }

        ProviderListSection(
            title = "语音识别平台",
            family = ProviderFamily.ASR,
            providers = asrProviders,
            presets = asrPresets,
            onToggleEnabled = { item, enabled -> onToggleProviderEnabled(ProviderFamily.ASR, item, enabled) },
            onEditProvider = { id -> onEditProvider(ProviderFamily.ASR, id) },
            onAddFromPreset = { presetId -> onAddProviderFromPreset(ProviderFamily.ASR, presetId) },
            onDeleteProvider = { item -> onDeleteProvider(ProviderFamily.ASR, item) },
            emptyHint = "尚未配置语音识别平台，添加后可在视频无原生字幕时自动转写。"
        )

        SettingsGroupCard(title = "语音转写与导出") {
            SettingsPickerRow(
                title = "默认语音转写平台",
                options = asrProviderOptions,
                selected = settings.activeAsrProviderId,
                onSelect = { providerId ->
                    scope.launch { onUpdateSettings(JSONObject().put("activeAsrProviderId", providerId)) }
                },
                testTag = "settings_active_asr_picker"
            )
            SettingsDivider()
            Text(
                text = "语音识别语种",
                style = MaterialTheme.typography.bodySmall,
                color = colors.textSecondary
            )
            Spacer(modifier = Modifier.height(BiliScriptSpacing.xs))
            BiliSegmentedControl(
                options = ASR_LANGUAGE_OPTIONS.map { BiliSegmentOption(it.value, it.label) },
                selected = settings.asrLanguage,
                onSelect = { lang ->
                    scope.launch { onUpdateSettings(JSONObject().put("asrLanguage", lang)) }
                },
                modifier = Modifier.testTag("settings_asr_language_segment")
            )
            Spacer(modifier = Modifier.height(BiliScriptSpacing.md))
            Text(
                text = "无字幕语音转写策略",
                style = MaterialTheme.typography.bodySmall,
                color = colors.textSecondary
            )
            Spacer(modifier = Modifier.height(BiliScriptSpacing.xs))
            BiliSegmentedControl(
                options = ASR_FALLBACK_OPTIONS.map { BiliSegmentOption(it.value, it.label) },
                selected = settings.asrAutoFallback,
                onSelect = { mode ->
                    scope.launch { onUpdateSettings(JSONObject().put("asrAutoFallback", mode)) }
                },
                modifier = Modifier.testTag("settings_asr_fallback_segment")
            )
            SettingsDivider()
            Text(
                text = "默认字幕导出格式",
                style = MaterialTheme.typography.bodySmall,
                color = colors.textSecondary
            )
            Spacer(modifier = Modifier.height(BiliScriptSpacing.xs))
            BiliSegmentedControl(
                options = SUBTITLE_EXPORT_FORMAT_OPTIONS.map { BiliSegmentOption(it.value, it.label) },
                selected = settings.defaultSubtitleExportFormat,
                onSelect = { format ->
                    scope.launch { onUpdateSettings(JSONObject().put("defaultSubtitleExportFormat", format)) }
                },
                modifier = Modifier.testTag("settings_subtitle_export_format_segment")
            )
        }
    }
}

@Composable
internal fun NotesSettingsPanel(
    settings: MobileSettings,
    onUpdateSettings: suspend (JSONObject) -> Result<MobileSettings>,
    modifier: Modifier = Modifier
) {
    val scope = rememberCoroutineScope()
    var notePromptDraft by remember { mutableStateOf(settings.noteCustomPrompt) }
    var savingNotePrompt by remember { mutableStateOf(false) }
    var templateDraft by remember {
        mutableStateOf(settings.noteExportTemplate.ifBlank { DEFAULT_NOTE_EXPORT_TEMPLATE })
    }
    var savingTemplate by remember { mutableStateOf(false) }
    var obsidianVaultDraft by remember { mutableStateOf(settings.obsidianVaultName) }
    var obsidianFolderDraft by remember { mutableStateOf(settings.obsidianFolder) }
    var savingObsidian by remember { mutableStateOf(false) }

    LaunchedEffect(settings.noteCustomPrompt) {
        notePromptDraft = settings.noteCustomPrompt
        savingNotePrompt = false
    }
    LaunchedEffect(settings.noteExportTemplate) {
        templateDraft = settings.noteExportTemplate.ifBlank { DEFAULT_NOTE_EXPORT_TEMPLATE }
        savingTemplate = false
    }
    LaunchedEffect(settings.obsidianVaultName, settings.obsidianFolder) {
        obsidianVaultDraft = settings.obsidianVaultName
        obsidianFolderDraft = settings.obsidianFolder
        savingObsidian = false
    }

    val effectiveSavedTemplate = settings.noteExportTemplate.ifBlank { DEFAULT_NOTE_EXPORT_TEMPLATE }
    val obsidianDirty = obsidianVaultDraft.trim() != settings.obsidianVaultName.trim() ||
        obsidianFolderDraft.trim() != settings.obsidianFolder.trim()

    Column(
        modifier = modifier
            .fillMaxWidth()
            .testTag("settings_panel_notes"),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.lg)
    ) {
        SettingsGroupCard(title = "笔记生成") {
            SettingsPickerRow(
                title = "笔记提示词预设",
                options = NOTE_PROMPT_PRESET_OPTIONS,
                selected = settings.notePromptPreset,
                onSelect = { preset ->
                    scope.launch { onUpdateSettings(JSONObject().put("notePromptPreset", preset)) }
                },
                testTag = "settings_note_preset_picker"
            )
            SettingsDivider()
            SettingsMultilineEditor(
                label = "自定义笔记提示词",
                value = notePromptDraft,
                onValueChange = { notePromptDraft = it },
                onSave = {
                    scope.launch {
                        savingNotePrompt = true
                        onUpdateSettings(JSONObject().put("noteCustomPrompt", notePromptDraft.trim()))
                            .onSuccess { updated -> notePromptDraft = updated.noteCustomPrompt }
                        savingNotePrompt = false
                    }
                },
                hasUnsavedChanges = notePromptDraft.trim() != settings.noteCustomPrompt.trim(),
                placeholder = "在「自定义提示词」预设下生效，或作为笔记风格补充说明",
                helperText = "UTF-8 编码上限 4096 字节。",
                maxBytes = MAX_PROMPT_FIELD_BYTES,
                saving = savingNotePrompt,
                fieldTestTag = "settings_note_custom_prompt_input",
                saveButtonTestTag = "settings_note_custom_prompt_save"
            )
        }

        SettingsGroupCard(title = "Markdown 导出") {
            SettingsToggleRow(
                title = "导出文件名附加日期",
                subtitle = "导出时自动在文件名前添加 YYYY-MM-DD 日期前缀",
                checked = settings.noteIncludeDateInFilename,
                onCheckedChange = { checked ->
                    scope.launch { onUpdateSettings(JSONObject().put("noteIncludeDateInFilename", checked)) }
                },
                testTag = "settings_note_date_filename_toggle"
            )
            SettingsDivider()
            SettingsMultilineEditor(
                label = "笔记 Markdown 导出模板",
                value = templateDraft,
                onValueChange = { templateDraft = it },
                onSave = {
                    scope.launch {
                        savingTemplate = true
                        onUpdateSettings(JSONObject().put("noteExportTemplate", templateDraft))
                            .onSuccess { updated ->
                                templateDraft = updated.noteExportTemplate.ifBlank { DEFAULT_NOTE_EXPORT_TEMPLATE }
                            }
                        savingTemplate = false
                    }
                },
                hasUnsavedChanges = templateDraft.trim() != effectiveSavedTemplate.trim(),
                helperText = NOTE_TEMPLATE_VARIABLES_HELP,
                maxBytes = MAX_PROMPT_FIELD_BYTES,
                saving = savingTemplate,
                monospace = true,
                secondaryActionLabel = "恢复默认模板",
                onSecondaryAction = {
                    scope.launch {
                        savingTemplate = true
                        onUpdateSettings(JSONObject().put("noteExportTemplate", DEFAULT_NOTE_EXPORT_TEMPLATE))
                            .onSuccess { updated ->
                                templateDraft = updated.noteExportTemplate.ifBlank { DEFAULT_NOTE_EXPORT_TEMPLATE }
                            }
                        savingTemplate = false
                    }
                },
                fieldTestTag = "settings_note_template_input",
                saveButtonTestTag = "settings_note_template_save"
            )
        }

        SettingsGroupCard(title = "Obsidian 集成") {
            SettingsTextField(
                label = "本机 Obsidian 库名",
                value = obsidianVaultDraft,
                onValueChange = { if (it.length <= MAX_OBSIDIAN_FIELD_CHARS) obsidianVaultDraft = it },
                placeholder = "例如 MyVault（留空则使用默认库）",
                fieldTestTag = "settings_obsidian_vault_input"
            )
            Spacer(modifier = Modifier.height(BiliScriptSpacing.md))
            SettingsTextField(
                label = "目标目录",
                value = obsidianFolderDraft,
                onValueChange = { if (it.length <= MAX_OBSIDIAN_FIELD_CHARS) obsidianFolderDraft = it },
                placeholder = "例如 BiliScript/Notes",
                supportingText = "相对库根目录的路径，无需首尾斜杠。",
                fieldTestTag = "settings_obsidian_folder_input"
            )
            Spacer(modifier = Modifier.height(BiliScriptSpacing.md))
            BiliSecondaryButton(
                text = if (obsidianDirty) "保存 Obsidian 配置" else "已保存",
                enabled = obsidianDirty,
                busy = savingObsidian,
                onClick = {
                    scope.launch {
                        savingObsidian = true
                        onUpdateSettings(
                            JSONObject()
                                .put("obsidianVaultName", obsidianVaultDraft.trim())
                                .put("obsidianFolder", obsidianFolderDraft.trim())
                        ).onSuccess { updated ->
                            obsidianVaultDraft = updated.obsidianVaultName
                            obsidianFolderDraft = updated.obsidianFolder
                        }
                        savingObsidian = false
                    }
                },
                modifier = Modifier.testTag("settings_obsidian_save")
            )
        }
    }
}

@Composable
internal fun StorageBackupSettingsPanel(
    store: ReaderStore,
    settings: MobileSettings,
    searchProviders: List<ProviderItem>,
    searchPresets: List<ProviderItem>,
    cacheBytes: Long,
    clearingCache: Boolean,
    backupBusy: Boolean,
    backupFeedback: Pair<String, Boolean>?,
    onUpdateSettings: (JSONObject) -> Unit,
    onToggleProviderEnabled: (ProviderFamily, ProviderItem, Boolean) -> Unit,
    onEditProvider: (ProviderFamily, String) -> Unit,
    onAddProviderFromPreset: (ProviderFamily, String) -> Unit,
    onDeleteProvider: (ProviderFamily, ProviderItem) -> Unit,
    onClearDerivedCache: () -> Unit,
    onShareRedactedBackup: () -> Unit,
    onSaveRedactedBackupToSaf: () -> Unit,
    onImportBackupJson: () -> Unit,
    onOpenAuthLogin: () -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    val context = LocalContext.current
    val versionName = remember(context) { resolveAppVersionName(context) }

    var showClearCacheDialog by remember { mutableStateOf(false) }
    var localMaxToolCalls by remember { mutableIntStateOf(settings.webSearchMaxToolCalls) }
    LaunchedEffect(settings.webSearchMaxToolCalls) {
        localMaxToolCalls = settings.webSearchMaxToolCalls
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
            .testTag("settings_panel_storage"),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.lg)
    ) {
        SettingsGroupCard(title = "联网搜索") {
            SettingsToggleRow(
                title = "启用联网搜索",
                subtitle = "允许对话与概览按需检索实时资料",
                checked = settings.webSearchEnabled,
                onCheckedChange = { checked ->
                    onUpdateSettings(JSONObject().put("webSearchEnabled", checked))
                },
                testTag = "settings_web_search_toggle"
            )
            SettingsDivider()
            SettingsPickerRow(
                title = "默认搜索平台",
                options = searchProviderOptions,
                selected = settings.activeSearchProviderId,
                enabled = settings.webSearchEnabled,
                onSelect = { providerId ->
                    onUpdateSettings(JSONObject().put("activeSearchProviderId", providerId))
                },
                testTag = "settings_active_search_picker"
            )
            SettingsDivider()
            SettingsToggleRow(
                title = "允许使用付费搜索平台",
                subtitle = "开启后可在无免费额度时调用付费搜索接口",
                checked = settings.allowPaidSearchProviders,
                enabled = settings.webSearchEnabled,
                onCheckedChange = { checked ->
                    onUpdateSettings(JSONObject().put("allowPaidSearchProviders", checked))
                },
                testTag = "settings_allow_paid_search_toggle"
            )
            SettingsDivider()
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Text(
                    text = "单轮最大搜索调用次数",
                    style = MaterialTheme.typography.bodyLarge,
                    color = if (settings.webSearchEnabled) colors.textPrimary else colors.textFaint
                )
                Text(
                    text = "$localMaxToolCalls 次",
                    style = tabularNumberStyle(MaterialTheme.typography.titleMedium),
                    color = if (settings.webSearchEnabled) colors.accent else colors.textFaint,
                    modifier = Modifier.testTag("settings_max_tool_calls_value")
                )
            }
            Slider(
                value = localMaxToolCalls.toFloat(),
                onValueChange = { value -> localMaxToolCalls = value.roundToInt().coerceIn(1, 20) },
                onValueChangeFinished = {
                    if (localMaxToolCalls != settings.webSearchMaxToolCalls) {
                        onUpdateSettings(JSONObject().put("webSearchMaxToolCalls", localMaxToolCalls))
                    }
                },
                enabled = settings.webSearchEnabled,
                valueRange = 1f..20f,
                steps = 18,
                colors = SliderDefaults.colors(
                    thumbColor = colors.accent,
                    activeTrackColor = colors.accent,
                    inactiveTrackColor = colors.surface3
                )
            )
        }

        ProviderListSection(
            title = "搜索平台",
            family = ProviderFamily.SEARCH,
            providers = searchProviders,
            presets = searchPresets,
            onToggleEnabled = { item, enabled -> onToggleProviderEnabled(ProviderFamily.SEARCH, item, enabled) },
            onEditProvider = { id -> onEditProvider(ProviderFamily.SEARCH, id) },
            onAddFromPreset = { presetId -> onAddProviderFromPreset(ProviderFamily.SEARCH, presetId) },
            onDeleteProvider = { item -> onDeleteProvider(ProviderFamily.SEARCH, item) },
            emptyHint = "尚未配置搜索平台，可添加 Tavily、Exa 或 Firecrawl。"
        )

        SettingsGroupCard(title = "存储与缓存") {
            Text(
                text = "可淘汰视频缓存容量上限",
                style = MaterialTheme.typography.bodyLarge,
                color = colors.textPrimary
            )
            Spacer(modifier = Modifier.height(BiliScriptSpacing.xs))
            Text(
                text = "修改后将立即按新容量执行 LRU 裁剪，仅淘汰派生缓存。",
                style = MaterialTheme.typography.bodySmall,
                color = colors.textSecondary
            )
            Spacer(modifier = Modifier.height(BiliScriptSpacing.sm))
            SettingsChoiceChips(
                options = VIDEO_CACHE_MB_OPTIONS.map { mb -> SettingsOption(mb, "$mb MB") },
                selected = settings.videoCacheMaxMb,
                onSelect = { mb ->
                    onUpdateSettings(JSONObject().put("videoCacheMaxMb", mb))
                },
                tabular = true,
                tagPrefix = "settings_cache_mb"
            )

            SettingsDivider()

            Text(
                text = "历史会话保留上限",
                style = MaterialTheme.typography.bodyLarge,
                color = colors.textPrimary
            )
            Spacer(modifier = Modifier.height(BiliScriptSpacing.sm))
            SettingsChoiceChips(
                options = CHAT_HISTORY_MAX_OPTIONS.map { count ->
                    SettingsOption(count, if (count == 0) "不限" else "$count 条")
                },
                selected = settings.chatHistoryMaxCount,
                onSelect = { count ->
                    onUpdateSettings(JSONObject().put("chatHistoryMaxCount", count))
                },
                tabular = true,
                tagPrefix = "settings_chat_history"
            )

            SettingsDivider()

            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = "当前派生缓存占用",
                        style = MaterialTheme.typography.bodyLarge,
                        color = colors.textPrimary
                    )
                    Spacer(modifier = Modifier.height(2.dp))
                    Text(
                        text = "不含本地笔记与历史对话",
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
            Spacer(modifier = Modifier.height(BiliScriptSpacing.md))
            BiliDangerButton(
                text = "清空派生缓存",
                onClick = { showClearCacheDialog = true },
                busy = clearingCache,
                leadingIcon = {
                    Icon(
                        imageVector = Icons.Rounded.DeleteSweep,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp)
                    )
                },
                modifier = Modifier.testTag("settings_clear_cache_button")
            )
        }

        SettingsGroupCard(title = "配置备份与迁移") {
            Text(
                text = "导出的配置备份自动剔除所有 API 密钥与 B 站登录凭据，兼容桌面端导入；单文件上限 1 MB。",
                style = MaterialTheme.typography.bodySmall,
                color = colors.textSecondary
            )
            Spacer(modifier = Modifier.height(BiliScriptSpacing.md))
            BiliPrimaryButton(
                text = "分享脱敏配置 JSON",
                onClick = onShareRedactedBackup,
                busy = backupBusy,
                leadingIcon = {
                    Icon(
                        imageVector = Icons.Rounded.Share,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp)
                    )
                },
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("settings_export_share_button")
            )
            Spacer(modifier = Modifier.height(BiliScriptSpacing.sm))
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)
            ) {
                BiliSecondaryButton(
                    text = "另存到本地",
                    onClick = onSaveRedactedBackupToSaf,
                    enabled = !backupBusy,
                    leadingIcon = {
                        Icon(
                            imageVector = Icons.Rounded.FileDownload,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp)
                        )
                    },
                    modifier = Modifier
                        .weight(1f)
                        .testTag("settings_export_saf_button")
                )
                BiliSecondaryButton(
                    text = "导入配置 JSON",
                    onClick = onImportBackupJson,
                    enabled = !backupBusy,
                    leadingIcon = {
                        Icon(
                            imageVector = Icons.Rounded.FileUpload,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp)
                        )
                    },
                    modifier = Modifier
                        .weight(1f)
                        .testTag("settings_import_button")
                )
            }
            if (backupFeedback != null) {
                val (message, isError) = backupFeedback
                Spacer(modifier = Modifier.height(BiliScriptSpacing.md))
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(BiliScriptRadius.sm))
                        .background(if (isError) colors.dangerSoft else colors.surface2)
                        .padding(BiliScriptSpacing.md)
                        .testTag("settings_backup_feedback"),
                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.xs)
                ) {
                    BiliStatusDot(
                        label = if (isError) "操作未完成" else "已完成",
                        tone = if (isError) BiliStatusTone.DANGER else BiliStatusTone.SUCCESS
                    )
                    Text(
                        text = message,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.textPrimary
                    )
                }
            }
        }

        AccountStatusCard(
            store = store,
            onOpenAuthLogin = onOpenAuthLogin,
            compact = false
        )

        SettingsGroupCard(title = "关于") {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = "BiliScript",
                        style = MaterialTheme.typography.titleMedium,
                        color = colors.textPrimary
                    )
                    Spacer(modifier = Modifier.height(2.dp))
                    Text(
                        text = "Android 原生视频伴读工作台",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.textSecondary
                    )
                }
                Text(
                    text = "v$versionName",
                    style = tabularNumberStyle(MaterialTheme.typography.labelLarge),
                    color = colors.textSecondary,
                    modifier = Modifier.testTag("settings_about_version")
                )
            }
        }
    }

    if (showClearCacheDialog) {
        BiliConfirmDialog(
            title = "清空派生缓存？",
            message = "将清理视频历史缓存、字幕、译文与概览等可淘汰缓存；本地笔记与历史对话不受影响。",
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
