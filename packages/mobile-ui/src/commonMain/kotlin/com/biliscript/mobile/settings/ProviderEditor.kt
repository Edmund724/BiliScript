package com.biliscript.mobile.settings

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.theme.BiliConfirmDialog
import com.biliscript.mobile.theme.BiliPrimaryButton
import com.biliscript.mobile.theme.BiliScriptRadius
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliScriptTouchMin
import com.biliscript.mobile.theme.BiliSecondaryButton
import com.biliscript.mobile.theme.BiliStatusDot
import com.biliscript.mobile.theme.BiliStatusTone
import com.biliscript.mobile.theme.BiliSubpageScaffold
import com.biliscript.mobile.theme.BiliSurfaceCard
import com.biliscript.mobile.theme.biliVerticalScroll
import kotlin.time.TimeSource

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ProviderEditor(
    options: SettingsOptions,
    family: ProviderFamily,
    presets: List<ProviderItem>,
    draft: ProviderForm,
    initialDraft: ProviderForm,
    status: ProviderEditorStatus,
    remoteModels: List<String>,
    providerHost: (String) -> String,
    onDraftChange: (ProviderForm) -> Unit,
    onSelectPresetForCreate: (ProviderItem) -> Unit,
    onTestConnection: () -> Unit,
    onFetchRemoteModels: () -> Unit,
    onSave: () -> Unit,
    onBack: () -> Unit,
    onOpenKeyPage: (String) -> Unit,
    backHandler: @Composable (Boolean, () -> Unit) -> Unit = { _, _ -> },
    beforeDiscard: () -> Unit = {},
    discardDismissGuardMillis: Long = 0,
    trailing: (@Composable () -> Unit)? = null,
    extraFields: (@Composable () -> Unit)? = null,
    credentials: @Composable () -> Unit
) {
    val colors = BiliScriptTheme.colors
    var customModelInput by rememberSaveable(draft.presetId) { mutableStateOf("") }
    val hasChanges = status.isDirty || customModelInput.isNotBlank()
    var confirmDiscard by rememberSaveable { mutableStateOf(false) }
    fun requestBack() {
        if (status.saving) return
        if (!hasChanges) return onBack()
        beforeDiscard()
        confirmDiscard = true
    }
    backHandler(hasChanges && !status.saving, ::requestBack)

    val addingAiPreset = !status.isEditing && family == ProviderFamily.AI && draft.presetId != "custom"
    val customStream = draft.isCustomStream(family)
    val isDeepSeekAsr = remember(draft, family) { draft.isDeepSeekAsr(family) }
    val isBcutAsr = draft.isBcutAsr(family)
    val isSiliconFlowAsr = family == ProviderFamily.ASR && (
        draft.presetId == SILICONFLOW_ASR_PRESET_ID ||
            draft.baseUrl.trim().trimEnd('/').equals("https://api.siliconflow.cn/v1", ignoreCase = true)
        )
    val siliconFlowAsrNote = when {
        !isSiliconFlowAsr -> null
        draft.model.trim() == SILICONFLOW_SENSEVOICE_MODEL_ID -> SILICONFLOW_ASR_MODEL_NOTE
        else -> SILICONFLOW_ASR_PRESET_NOTE
    }

    val pageTitle = when (family) {
        ProviderFamily.AI -> if (status.isEditing) "编辑 AI 平台" else "添加 AI 平台"
        ProviderFamily.ASR -> if (status.isEditing) "编辑语音识别平台" else "添加语音识别平台"
        ProviderFamily.SEARCH -> if (status.isEditing) "编辑联网搜索平台" else "添加联网搜索平台"
    }

    val scrollState = rememberScrollState()
    val isScrolled by remember(scrollState, status.loading, status.loadError) {
        derivedStateOf { !status.loading && status.loadError == null && scrollState.value > 0 }
    }

    BiliSubpageScaffold(
        title = pageTitle,
        isScrolled = isScrolled,
        modifier = Modifier.testTag("provider_editor_screen").imePadding(),
        onBack = ::requestBack,
        backButtonTestTag = "provider_editor_back",
        trailing = trailing,
        bottomBar = if (!status.loading && status.loadError == null) {
            {
                Column(modifier = Modifier.fillMaxWidth()) {
                    HorizontalDivider(color = colors.border, thickness = 1.dp)
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(colors.card)
                            .navigationBarsPadding()
                            .padding(horizontal = BiliScriptSpacing.group, vertical = BiliScriptSpacing.item),
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        BiliSecondaryButton(
                            text = "取消",
                            onClick = ::requestBack,
                            enabled = !status.saving,
                            modifier = Modifier.weight(1f)
                        )
                        BiliPrimaryButton(
                            text = "保存平台",
                            onClick = onSave,
                            enabled = status.canSave,
                            busy = status.saving,
                            modifier = Modifier
                                .weight(1f)
                                .testTag("provider_save_button")
                        )
                    }
                }
            }
        } else {
            null
        }
    ) { topOverlayPadding ->
        when {
            status.loading -> {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(top = topOverlayPadding),
                    contentAlignment = Alignment.Center
                ) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(24.dp),
                        strokeWidth = 2.dp,
                        color = colors.accent
                    )
                }
            }
            status.loadError != null -> {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(
                            start = BiliScriptTheme.pageGutter,
                            end = BiliScriptTheme.pageGutter,
                            top = topOverlayPadding + BiliScriptSpacing.group,
                            bottom = BiliScriptSpacing.group
                        ),
                    contentAlignment = Alignment.TopStart
                ) {
                    BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                        Text(
                            text = status.loadError,
                            style = MaterialTheme.typography.bodyMedium,
                            color = colors.warn
                        )
                    }
                }
            }
            else -> {
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .biliVerticalScroll(scrollState)
                        .padding(
                            start = BiliScriptTheme.pageGutter,
                            end = BiliScriptTheme.pageGutter,
                            top = topOverlayPadding + BiliScriptSpacing.group,
                            bottom = BiliScriptSpacing.group
                        ),
                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.group)
                ) {
                    if (!status.isEditing && family == ProviderFamily.AI && presets.isNotEmpty()) {
                        AiPresetPicker(
                            providerHost = providerHost,
                            presets = presets,
                            selectedId = draft.presetId,
                            enabled = !status.saving && !status.testing && !status.fetchingModels,
                            hasChanges = hasChanges,
                            onSelect = onSelectPresetForCreate
                        )
                    } else if (!status.isEditing && presets.isNotEmpty()) {
                        SettingsGroupCard(title = "快速填充预设") {
                            FlowRow(
                                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related),
                                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                            ) {
                                presets.forEach { preset ->
                                    val selected = draft.presetId == preset.id
                                    val shape = RoundedCornerShape(BiliScriptRadius.md)
                                    Surface(
                                        shape = shape,
                                        color = if (selected) colors.accentSoft else colors.surface2,
                                        border = if (selected) null else BorderStroke(1.dp, colors.border),
                                        tonalElevation = 0.dp,
                                        shadowElevation = 0.dp,
                                        modifier = Modifier
                                            .heightIn(min = BiliScriptTouchMin)
                                            .clip(shape)
                                            .clickable(role = Role.Button) { onSelectPresetForCreate(preset) }
                                    ) {
                                        Row(
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related),
                                            modifier = Modifier.padding(
                                                horizontal = BiliScriptSpacing.item,
                                                vertical = BiliScriptSpacing.related
                                            )
                                        ) {
                                            if (preset.id != "custom") {
                                                ProviderLogo(preset.id)
                                            }
                                            Text(
                                                text = if (preset.id == "custom") "自定义 HTTPS" else preset.name,
                                                style = MaterialTheme.typography.labelLarge,
                                                color = if (selected) colors.accent else colors.textPrimary
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }

                    SettingsGroupCard(
                        title = if (isBcutAsr) "云端识别" else "认证凭据",
                        trailing = {
                            val preset = presets.firstOrNull { it.id == draft.presetId }
                            preset?.apiKeyUrl?.let { url ->
                                BiliSecondaryButton(
                                    text = "获取密钥 ↗",
                                    onClick = { onOpenKeyPage(url) },
                                    modifier = Modifier.testTag("provider_get_api_key")
                                )
                            }
                        }
                    ) {
                        if (isBcutAsr) {
                            Text(
                                text = "音频将上传至必剪云端识别，无需登录。连续转写可能触发风控，请稍后重试或切换平台。",
                                style = MaterialTheme.typography.bodyMedium
                            )
                        } else if (isDeepSeekAsr) {
                            BiliStatusDot(
                                label = if (status.hasSavedKey) "已自动复用官方 DeepSeek AI 密钥" else "请先在 AI 平台配置并启用官方 DeepSeek 密钥",
                                tone = if (status.hasSavedKey) BiliStatusTone.SUCCESS else BiliStatusTone.WARN
                            )
                        } else {
                            credentials()
                        }
                        if (siliconFlowAsrNote != null) {
                            Spacer(modifier = Modifier.height(BiliScriptSpacing.related))
                            Text(
                                text = siliconFlowAsrNote,
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.textSecondary,
                                modifier = Modifier.testTag("provider_preset_note")
                            )
                        }
                    }

                    val basicFields: @Composable ColumnScope.() -> Unit = {
                        ProviderBasicFields(family, options, presets, draft, status, addingAiPreset, onDraftChange)
                    }

                    if (!addingAiPreset) {
                        SettingsGroupCard(title = "基础信息", content = basicFields)
                    }
                    if (family == ProviderFamily.ASR && draft.streamingProtocol.isNotBlank()) {
                        StreamingProviderFields(draft, initialDraft, status.hasSavedKey, status.baseUrlError, status.modelMissing, options, onDraftChange)
                    }
                    if (family == ProviderFamily.AI) {
                        ProviderModelList(
                            draft = draft,
                            status = status,
                            remoteModels = remoteModels,
                            customModelInput = customModelInput,
                            onCustomModelInput = { customModelInput = it },
                            onDraftChange = onDraftChange,
                            onFetchRemoteModels = onFetchRemoteModels
                        )
                    }

                    if (addingAiPreset) {
                        key(draft.presetId) {
                            SettingsCollapsibleCard(
                                title = "基础信息",
                                triggerTestTag = "provider_advanced",
                                statusText = when {
                                    status.idError != null -> "请填写平台标识"
                                    status.baseUrlError != null -> "请检查接口地址"
                                    else -> null
                                },
                                content = basicFields
                            )
                        }
                    }
                    if (!customStream) SettingsGroupCard(title = if (draft.streamingProtocol.isNotBlank()) "转写接口检测" else "连通性检测") {
                        BiliSecondaryButton(
                            text = "测试连接",
                            onClick = onTestConnection,
                            enabled = status.canTest,
                            busy = status.testing,
                            modifier = Modifier.testTag("provider_test_button")
                        )
                        if (family == ProviderFamily.AI && draft.models.isEmpty()) {
                            Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
                            Text(
                                text = "请先添加或拉取至少一个模型后再测试连接。",
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.textSecondary
                            )
                        }
                        if (status.testPassed) {
                            Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
                            BiliStatusDot(
                                label = "连接测试成功",
                                tone = BiliStatusTone.SUCCESS,
                                modifier = Modifier.testTag("provider_test_success")
                            )
                        } else {
                            status.testFailure?.let {
                                Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
                                ProviderFailureBanner(it, testTag = "provider_test_error")
                            }
                        }
                    }
                    extraFields?.invoke()

                    if (!status.saveError.isNullOrBlank()) {
                        Text(
                            text = status.saveError,
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.warn
                        )
                    }
                }
            }
        }
    }
    if (confirmDiscard) {
        val opened = remember { TimeSource.Monotonic.markNow() }
        BiliConfirmDialog(
            title = "放弃未保存的修改？",
            message = "当前平台配置尚未保存，离开后修改内容将丢失。",
            confirmLabel = "放弃修改",
            dismissLabel = "继续编辑",
            destructive = true,
            onDismissRequest = {
                if (opened.elapsedNow().inWholeMilliseconds >= discardDismissGuardMillis) confirmDiscard = false
            },
            onConfirm = {
                confirmDiscard = false
                onBack()
            },
            onDismiss = { confirmDiscard = false }
        )
    }
}
