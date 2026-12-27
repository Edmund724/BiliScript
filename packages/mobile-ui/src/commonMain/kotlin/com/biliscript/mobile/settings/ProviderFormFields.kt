package com.biliscript.mobile.settings

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliScriptTouchMin
import com.biliscript.mobile.theme.BiliSegmentOption
import com.biliscript.mobile.theme.BiliSegmentedControl

@Composable
internal fun ProviderBasicFields(
    family: ProviderFamily,
    options: SettingsOptions,
    presets: List<ProviderItem>,
    draft: ProviderForm,
    status: ProviderEditorStatus,
    addingAiPreset: Boolean,
    onDraftChange: (ProviderForm) -> Unit
) {
    val colors = BiliScriptTheme.colors
    var showAdvanced by rememberSaveable(draft.presetId) { mutableStateOf(false) }
    val isBcutAsr = draft.isBcutAsr(family)
    val customStream = draft.isCustomStream(family)
    SettingsTextField(
        label = "平台名称",
        value = draft.name,
        onValueChange = { onDraftChange(draft.copy(name = it)) },
        placeholder = "例如 DeepSeek / 自定义服务",
        fieldTestTag = "provider_field_name"
    )
    if (!isBcutAsr && !customStream) {
        Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
        SettingsTextField(
            label = "HTTPS 接口地址",
            value = draft.baseUrl,
            onValueChange = { onDraftChange(draft.copy(baseUrl = it)) },
            placeholder = "https://api.example.com/v1",
            monospace = true,
            errorText = status.baseUrlError,
            supportingText = if (status.baseUrlChangedWithSavedKey) {
                "修改接口地址后原密钥不会自动沿用，请重新填写密钥。"
            } else {
                "仅支持 HTTPS 端点，不含查询参数或凭据。"
            },
            fieldTestTag = "provider_field_base_url"
        )
    }

    val usePreset = draft.presetId != "custom"
    val advancedVisible = addingAiPreset || !usePreset || showAdvanced || status.idError != null
    if (usePreset && !addingAiPreset) {
        Text(
            text = if (showAdvanced) "收起高级设置" else "高级设置",
            color = colors.tintedAccentText,
            style = MaterialTheme.typography.labelLarge,
            modifier = Modifier
                .testTag("provider_advanced")
                .clickable(role = Role.Button) { showAdvanced = !showAdvanced }
                .heightIn(min = BiliScriptTouchMin)
                .wrapContentHeight()
        )
    } else if (addingAiPreset) {
        Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
    }
    if (advancedVisible) {
        SettingsTextField(
            label = "平台标识 (ID)",
            value = draft.id,
            onValueChange = { onDraftChange(draft.copy(id = it)) },
            placeholder = "唯一英文标识，如 deepseek",
            enabled = !status.isEditing,
            readOnly = status.isEditing,
            monospace = true,
            errorText = status.idError,
            supportingText = if (status.isEditing) "已保存平台的标识不可修改。" else null,
            fieldTestTag = "provider_field_id"
        )
    }
    when (family) {
        ProviderFamily.AI -> if (advancedVisible) {
            Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
            SettingsPickerRow(
                title = "接口协议",
                options = options.aiProtocols.map { SettingsOption(it.value, it.label) },
                selected = draft.protocol,
                valueBelowTitle = options.aiProtocols.firstOrNull { it.value == draft.protocol }?.label,
                enabled = !status.testing && !status.fetchingModels && !status.saving,
                onSelect = { protocol ->
                    val preset = presets.firstOrNull { it.id == draft.presetId }
                    onDraftChange(draft.withProtocol(protocol, preset))
                },
                testTag = "provider_ai_protocol_picker"
            )
        }
        ProviderFamily.ASR -> if (!isBcutAsr && !customStream) {
            Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
            SettingsPickerRow(
                title = "语音转写接口类型",
                options = options.asrTypes.filter { it.value != "custom-streaming" }.map { SettingsOption(it.value, it.label) },
                selected = draft.type.ifBlank { "openai-transcriptions" },
                onSelect = { nextType ->
                    onDraftChange(
                        draft.copy(
                            type = nextType,
                            requiresKey = nextType != "deepseek-asr"
                        )
                    )
                },
                testTag = "provider_asr_type_picker"
            )
            if (!draft.isDeepSeekAsr(family)) {
                Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
                SettingsTextField(
                    label = "转写模型",
                    value = draft.model,
                    onValueChange = { onDraftChange(draft.copy(model = it)) },
                    placeholder = if (status.isTencent) "auto / 16k_zh / 16k_en" else "模型 ID",
                    monospace = true,
                    fieldTestTag = "provider_field_asr_model"
                )
                val presetModels = presets.firstOrNull { it.id == draft.presetId }?.models.orEmpty()
                if (presetModels.isNotEmpty()) {
                    Spacer(modifier = Modifier.height(BiliScriptSpacing.related))
                    SettingsChoiceChips(
                        options = presetModels.map { SettingsOption(it, it) },
                        selected = draft.model,
                        onSelect = { onDraftChange(draft.copy(model = it)) }
                    )
                }
                if (draft.type == "openai-transcriptions") {
                    SettingsDivider()
                    SettingsToggleRow(
                        title = "接口返回句级时间戳",
                        checked = draft.supportsTimestamps,
                        onCheckedChange = { onDraftChange(draft.copy(supportsTimestamps = it)) }
                    )
                }
            }
        }
        ProviderFamily.SEARCH -> {
            Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
            Text(
                text = "搜索接口协议",
                style = MaterialTheme.typography.labelLarge,
                color = colors.textPrimary
            )
            Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
            BiliSegmentedControl(
                options = options.searchTypes.map { BiliSegmentOption(it.value, it.label) },
                selected = draft.type.ifBlank { "tavily" },
                onSelect = { nextType -> onDraftChange(draft.copy(type = nextType)) }
            )
        }
    }

    SettingsDivider()
    SettingsToggleRow(
        title = "启用此平台",
        checked = draft.enabled,
        onCheckedChange = { onDraftChange(draft.copy(enabled = it)) },
        testTag = "provider_field_enabled"
    )
}

@Composable
internal fun StreamingProviderFields(
    draft: ProviderForm,
    initialDraft: ProviderForm,
    hasSavedKey: Boolean,
    urlError: String?,
    modelMissing: Boolean,
    options: SettingsOptions,
    onDraftChange: (ProviderForm) -> Unit
) {
    SettingsGroupCard(title = "实时字幕") {
        if (draft.type == "custom-streaming") {
            SettingsTextField(
                label = "WSS 接口地址",
                value = draft.streamingUrl,
                onValueChange = { onDraftChange(draft.copy(streamingUrl = it)) },
                placeholder = "wss://api.example.com/realtime",
                monospace = true,
                errorText = urlError,
                supportingText = if (hasSavedKey && initialDraft.streamingUrl != draft.streamingUrl.trim()) {
                    "修改地址后原密钥不会沿用，请重新填写密钥。"
                } else {
                    "仅用于实时字幕。请填写公网地址，不要在地址中包含密钥。"
                },
                fieldTestTag = "provider_field_streaming_url"
            )
            SettingsPickerRow(
                title = "流式协议",
                options = options.streamingProtocols.map { SettingsOption(it.value, it.label) },
                selected = draft.streamingProtocol,
                onSelect = { protocol -> onDraftChange(draft.copy(streamingProtocol = protocol)) },
                testTag = "provider_streaming_protocol"
            )
        }
        val tencent = draft.type == "tencent-asr"
        SettingsTextField(
            label = when {
                tencent -> "实时识别引擎"
                draft.streamingProtocol == "pcm-json" -> "流式模型（可选）"
                else -> "流式模型"
            },
            value = draft.streamingModel,
            onValueChange = { onDraftChange(draft.copy(streamingModel = it)) },
            placeholder = if (tencent) "16k_zh / 16k_en" else "模型 ID",
            errorText = if (modelMissing) "请填写流式模型名。" else null,
            monospace = true,
            fieldTestTag = "provider_field_streaming_model"
        )
        if (!tencent) {
            SettingsPickerRow(
                title = "流式语言",
                options = options.streamingLanguages.map { SettingsOption(it.value, it.label) },
                selected = draft.streamingLanguage,
                onSelect = { language -> onDraftChange(draft.copy(streamingLanguage = language)) },
                testTag = "provider_streaming_language"
            )
        }
    }
}
