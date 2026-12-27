package com.biliscript.android.ui.settings

import com.biliscript.mobile.settings.ProviderLogo
import com.biliscript.mobile.settings.SILICONFLOW_ASR_PRESET_ID
import com.biliscript.mobile.settings.SILICONFLOW_ASR_MODEL_NOTE
import com.biliscript.mobile.settings.SILICONFLOW_ASR_PRESET_NOTE
import com.biliscript.mobile.settings.SILICONFLOW_SENSEVOICE_MODEL_ID
import com.biliscript.mobile.settings.AiPresetPicker
import com.biliscript.mobile.settings.SettingsOption
import com.biliscript.mobile.settings.SettingsGroupCard
import com.biliscript.mobile.settings.SettingsDivider
import com.biliscript.mobile.settings.SettingsCollapsibleCard
import com.biliscript.mobile.settings.SettingsToggleRow
import com.biliscript.mobile.settings.SettingsPickerRow
import com.biliscript.mobile.settings.SettingsChoiceChips
import com.biliscript.mobile.settings.SettingsTextField
import android.os.SystemClock
import android.view.KeyEvent
import androidx.compose.ui.res.painterResource
import com.biliscript.android.R
import com.biliscript.android.ui.navigation.CtrlShortcut

import android.widget.Toast
import androidx.activity.compose.BackHandler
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
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewmodel.compose.viewModel
import com.biliscript.android.LocalNetworkFailure
import com.biliscript.android.model.ProviderFamily
import com.biliscript.android.model.ProviderInput
import com.biliscript.android.model.ProviderItem
import com.biliscript.android.model.ProviderTestResult
import com.biliscript.android.model.SettingsOptions
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.navigation.ProviderEditorRoute
import com.biliscript.mobile.theme.biliVerticalScroll
import com.biliscript.mobile.theme.BiliConfirmDialog
import com.biliscript.mobile.theme.BiliPrimaryButton
import com.biliscript.mobile.theme.BiliScriptRadius
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliScriptTouchMin
import com.biliscript.mobile.theme.BiliSecondaryButton
import com.biliscript.mobile.theme.BiliSegmentOption
import com.biliscript.mobile.theme.BiliSegmentedControl
import com.biliscript.mobile.theme.BiliStatusDot
import com.biliscript.mobile.theme.BiliStatusTone
import com.biliscript.mobile.theme.BiliSubpageScaffold
import com.biliscript.mobile.theme.BiliSurfaceCard
import com.biliscript.mobile.theme.codeTextStyle
import com.biliscript.mobile.theme.tabularNumberStyle
import kotlinx.coroutines.launch
import com.biliscript.android.model.toInput
import com.biliscript.mobile.settings.SettingsSecretField
import com.biliscript.mobile.theme.rememberBoundTextFieldState

private const val DISCARD_DIALOG_DISMISS_GUARD_MS = 500L

@Immutable
internal data class ProviderEditorDraft(
    val id: String = "",
    val presetId: String = "custom",
    val name: String = "",
    val baseUrl: String = "",
    val protocol: String = "openai",
    val type: String = "",
    val model: String = "",
    val models: List<String> = emptyList(),
    val enabled: Boolean = true,
    val requiresKey: Boolean = true,
    val supportsTimestamps: Boolean = true,
    val apiKeyInput: String = "",
    val clearSavedKey: Boolean = false,
    val tencentSecretId: String = "",
    val tencentSecretKey: String = "",
    val streamingUrl: String = "",
    val streamingProtocol: String = "",
    val streamingLanguage: String = "",
    val streamingModel: String = "",
    val tencentAppId: String = ""
) {
    fun withProtocol(next: String, preset: ProviderItem?): ProviderEditorDraft {
        val urls = preset?.protocolBaseUrls.orEmpty()
        val followPreset = baseUrl.trim().trimEnd('/') == urls[protocol]
        return copy(protocol = next, baseUrl = if (followPreset) urls[next] ?: baseUrl else baseUrl)
    }

    fun isTencentAsr(family: ProviderFamily): Boolean =
        family == ProviderFamily.ASR && isTencentAsrProvider(type, id, presetId, baseUrl)

    fun isDeepSeekAsr(family: ProviderFamily): Boolean =
        family == ProviderFamily.ASR && (type == "deepseek-asr" || presetId == "deepseek-asr" || id == "deepseek-asr")

    fun isBcutAsr(family: ProviderFamily): Boolean = family == ProviderFamily.ASR && type == "bcut-asr"

    fun resolveCredentialError(family: ProviderFamily, hasSavedKey: Boolean = false): String? {
        if (!isTencentAsr(family) || clearSavedKey) return null
        val hasId = tencentSecretId.trim().isNotEmpty()
        val hasKey = tencentSecretKey.trim().isNotEmpty()
        val hasApp = tencentAppId.trim().isNotEmpty()
        if (hasId != hasKey || (hasApp && !hasId && !hasSavedKey)) {
            return "请同时填写腾讯云 SecretId 与 SecretKey。"
        }
        return null
    }

    fun buildApiKeyPayload(family: ProviderFamily): String? {
        if (isDeepSeekAsr(family) || isBcutAsr(family)) return ""
        if (clearSavedKey) return ""
        if (isTencentAsr(family)) {
            val encoded = encodeTencentCredentialsJson(tencentSecretId, tencentSecretKey, tencentAppId)
            return encoded.ifEmpty { null }
        }
        return apiKeyInput.trim().ifEmpty { null }
    }

    fun toProviderInput(family: ProviderFamily): ProviderInput {
        val cleanModels = models.map { it.trim() }.filter { it.isNotEmpty() }.distinct()
        val resolvedType = when (family) {
            ProviderFamily.AI -> null
            ProviderFamily.ASR -> type.trim().ifEmpty { "openai-transcriptions" }
            ProviderFamily.SEARCH -> type.trim().ifEmpty { "tavily" }
        }
        val resolvedModel = when (family) {
            ProviderFamily.AI -> cleanModels.firstOrNull()
            ProviderFamily.ASR -> model.trim().ifEmpty { null }
            ProviderFamily.SEARCH -> null
        }
        return ProviderInput(
            id = id.trim(),
            name = name.trim().ifEmpty { id.trim() },
            baseUrl = baseUrl.trim().trimEnd('/'),
            presetId = presetId.trim().ifEmpty { "custom" },
            type = resolvedType,
            model = resolvedModel,
            models = if (family == ProviderFamily.AI) cleanModels else emptyList(),
            protocol = if (family == ProviderFamily.AI) protocol.trim().ifEmpty { "openai" } else null,
            enabled = enabled,
            requiresKey = requiresKey,
            supportsTimestamps = if (family == ProviderFamily.ASR) supportsTimestamps else null,
            streamingUrl = streamingUrl.trim(),
            streamingProtocol = streamingProtocol.trim(),
            streamingLanguage = streamingLanguage.trim(),
            streamingModel = streamingModel.trim(),
            apiKey = buildApiKeyPayload(family)
        )
    }
}

internal fun buildDraftFromPreset(
    family: ProviderFamily,
    preset: ProviderItem?,
    existingIds: Set<String>
): ProviderEditorDraft {
    val baseId = when {
        preset == null || preset.id == "custom" -> generateUniqueProviderId("${family.wireValue}-custom", existingIds)
        else -> generateUniqueProviderId(preset.id, existingIds)
    }
    return ProviderEditorDraft(
        id = baseId,
        presetId = preset?.id ?: "custom",
        name = preset?.name?.takeIf { preset.id != "custom" } ?: "",
        baseUrl = preset?.baseUrl ?: "",
        protocol = preset?.protocol ?: "openai",
        type = preset?.type ?: when (family) {
            ProviderFamily.AI -> ""
            ProviderFamily.ASR -> "openai-transcriptions"
            ProviderFamily.SEARCH -> "tavily"
        },
        model = preset?.model ?: "",
        models = preset?.models ?: emptyList(),
        enabled = true,
        requiresKey = preset?.requiresKey ?: true,
        streamingUrl = preset?.streamingUrl.orEmpty(),
        streamingProtocol = preset?.streamingProtocol.orEmpty(),
        streamingLanguage = preset?.streamingLanguage.orEmpty(),
        streamingModel = preset?.streamingModel.orEmpty(),
        supportsTimestamps = preset?.supportsTimestamps ?: true
    )
}

internal fun buildDraftFromExisting(item: ProviderItem): ProviderEditorDraft = ProviderEditorDraft(
    id = item.id,
    presetId = item.presetId,
    name = item.name,
    baseUrl = item.baseUrl,
    protocol = item.protocol ?: "openai",
    type = item.type ?: "",
    model = item.model ?: "",
    models = item.models,
    enabled = item.enabled,
    requiresKey = item.requiresKey,
    streamingUrl = item.streamingUrl,
    streamingProtocol = item.streamingProtocol,
    streamingLanguage = item.streamingLanguage,
    streamingModel = item.streamingModel,
    supportsTimestamps = item.supportsTimestamps ?: true,
    // Saved credentials are NEVER populated or echoed into editor inputs.
    apiKeyInput = "",
    clearSavedKey = false,
    tencentSecretId = "",
    tencentSecretKey = "",
    tencentAppId = ""
)

private fun generateUniqueProviderId(base: String, existingIds: Set<String>): String {
    val cleanBase = base.trim().ifEmpty { "custom" }
    if (cleanBase !in existingIds) return cleanBase
    var suffix = 2
    while ("$cleanBase-$suffix" in existingIds) {
        suffix += 1
    }
    return "$cleanBase-$suffix"
}

@Composable
private fun StreamingProviderFields(
    draft: ProviderEditorDraft,
    initialDraft: ProviderEditorDraft,
    hasSavedKey: Boolean,
    urlError: String?,
    modelMissing: Boolean,
    options: SettingsOptions,
    onDraftChange: (ProviderEditorDraft) -> Unit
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

private class ProviderEditorState : ViewModel() {
    // 草稿可能含尚未保存的凭据，只随当前导航项保留在内存中。
    var editedDraft by mutableStateOf<ProviderEditorDraft?>(null)
}

@Composable
internal fun ProviderEditorScreen(
    route: ProviderEditorRoute,
    store: ReaderStore,
    onBack: () -> Unit
) {
    val family = remember(route.family) { ProviderFamily.fromWire(route.family) }
    val scope = rememberCoroutineScope()

    var loading by remember(route.family, route.providerId) { mutableStateOf(true) }
    var loadError by remember(route.family, route.providerId) { mutableStateOf<String?>(null) }
    var existingProviders by remember(route.family, route.providerId) { mutableStateOf<List<ProviderItem>>(emptyList()) }
    var presets by remember(route.family, route.providerId) { mutableStateOf<List<ProviderItem>>(emptyList()) }
    var editingItem by remember(route.family, route.providerId) { mutableStateOf<ProviderItem?>(null) }
    var initialDraft by remember(route.family, route.providerId) { mutableStateOf(ProviderEditorDraft()) }
    val editor = viewModel(key = "${route.family}:${route.providerId}") { ProviderEditorState() }
    val draft = editor.editedDraft ?: initialDraft

    var testing by remember { mutableStateOf(false) }
    var testResult by remember { mutableStateOf<ProviderTestResult?>(null) }
    var fetchingModels by remember { mutableStateOf(false) }
    var remoteModels by remember { mutableStateOf<List<String>>(emptyList()) }
    var remoteModelsError by remember { mutableStateOf<String?>(null) }
    var remoteModelsLocalError by remember { mutableStateOf(false) }
    var saving by remember { mutableStateOf(false) }
    var saveError by remember { mutableStateOf<String?>(null) }

    fun clearProbeResults() {
        testResult = null
        remoteModels = emptyList()
        remoteModelsError = null
        remoteModelsLocalError = false
    }

    LaunchedEffect(route.family, route.providerId) {
        loading = true
        loadError = null
        val loadedProviders = store.listProviders(family)
        val loadedPresets = store.listPresets(family)
        if (loadedProviders.isFailure) {
            loadError = "无法读取平台列表，请返回重试。"
            loading = false
            return@LaunchedEffect
        }
        val providersList = loadedProviders.getOrDefault(emptyList())
        val presetsList = loadedPresets.getOrDefault(emptyList())
        existingProviders = providersList
        presets = presetsList

        val existingIds = providersList.mapTo(mutableSetOf()) { it.id }
        val matchedExisting = route.providerId
            .takeIf { it.isNotBlank() && !it.startsWith(PRESET_ROUTE_PREFIX) }
            ?.let { id -> providersList.firstOrNull { it.id == id } }

        val seed = if (matchedExisting != null) {
            editingItem = matchedExisting
            buildDraftFromExisting(matchedExisting)
        } else {
            editingItem = null
            val routePresetId = route.providerId
                .takeIf { it.startsWith(PRESET_ROUTE_PREFIX) }
                ?.removePrefix(PRESET_ROUTE_PREFIX)
                ?: "custom"
            val requestedPresetId = editor.editedDraft?.presetId?.takeIf { family == ProviderFamily.AI } ?: routePresetId
            val matchedPreset = presetsList.firstOrNull { it.id == requestedPresetId }
            buildDraftFromPreset(family, matchedPreset, existingIds)
        }
        initialDraft = seed
        loading = false
    }

    val settings by store.settings.collectAsState()
    ProviderEditorScreenContent(
        options = settings.options,
        family = family,
        loading = loading,
        loadError = loadError,
        isEditing = editingItem != null,
        hasSavedKey = editingItem?.hasSavedKey == true,
        originalBaseUrl = editingItem?.baseUrl.orEmpty(),
        presets = presets,
        draft = draft,
        initialDraft = initialDraft,
        onDraftChange = { next ->
            if (next.protocol != draft.protocol) clearProbeResults()
            editor.editedDraft = next
            saveError = null
        },
        onSelectPresetForCreate = { preset ->
            val existingIds = existingProviders.mapTo(mutableSetOf()) { it.id }
            val next = buildDraftFromPreset(family, preset, existingIds)
            if (family == ProviderFamily.AI) initialDraft = next
            editor.editedDraft = next
            clearProbeResults()
            saveError = null
        },
        testing = testing,
        testResult = testResult,
        onTestConnection = {
            if (testing || saving) return@ProviderEditorScreenContent
            testing = true
            testResult = null
            scope.launch {
                val input = draft.toProviderInput(family)
                val result = store.testProvider(family, input)
                testing = false
                testResult = result.fold(
                    onSuccess = { it },
                    onFailure = { error ->
                        ProviderTestResult(
                            ok = false,
                            isLocalNetworkError = error is LocalNetworkFailure || isLikelyLocalNetworkError(error.message)
                        )
                    }
                )
            }
        },
        fetchingModels = fetchingModels,
        remoteModels = remoteModels,
        remoteModelsError = remoteModelsError,
        remoteModelsLocalError = remoteModelsLocalError,
        onFetchRemoteModels = {
            if (fetchingModels || saving) return@ProviderEditorScreenContent
            fetchingModels = true
            remoteModelsError = null
            remoteModelsLocalError = false
            scope.launch {
                val input = draft.toProviderInput(family)
                val result = store.listModels(input)
                fetchingModels = false
                result.onSuccess { list ->
                    remoteModels = list
                    if (list.isEmpty()) {
                        remoteModelsError = "远端未返回可用模型，请手动添加模型 ID。"
                    }
                }.onFailure { error ->
                    val isLocal = error is LocalNetworkFailure || isLikelyLocalNetworkError(error.message)
                    remoteModelsLocalError = isLocal
                    remoteModelsError = if (isLocal) {
                        formatProviderFailureMessage(ProviderFamily.AI, error.message, true)
                    } else {
                        "无法获取模型列表，请检查接口地址和密钥，或手动添加模型。"
                    }
                }
            }
        },
        saving = saving,
        saveError = saveError,
        onSave = {
            if (saving) return@ProviderEditorScreenContent
            val input = draft.toProviderInput(family)
            val updatedList = buildList {
                val targetId = editingItem?.id
                var replaced = false
                existingProviders.forEach { item ->
                    if (targetId != null && item.id == targetId) {
                        add(input)
                        replaced = true
                    } else {
                        add(item.toInput(apiKey = null))
                    }
                }
                if (!replaced) add(input)
            }
            saving = true
            saveError = null
            scope.launch {
                val result = store.saveProviders(family, updatedList)
                saving = false
                result.onSuccess {
                    initialDraft = draft
                    onBack()
                }.onFailure {
                    saveError = "无法保存平台，请检查接口地址、平台标识和设备存储空间。"
                }
            }
        },
        onBack = onBack
    )
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ProviderEditorScreenContent(
    options: SettingsOptions = SettingsOptions(),
    family: ProviderFamily,
    loading: Boolean,
    loadError: String?,
    isEditing: Boolean,
    hasSavedKey: Boolean,
    originalBaseUrl: String,
    presets: List<ProviderItem>,
    draft: ProviderEditorDraft,
    initialDraft: ProviderEditorDraft,
    onDraftChange: (ProviderEditorDraft) -> Unit,
    onSelectPresetForCreate: (ProviderItem) -> Unit,
    testing: Boolean,
    testResult: ProviderTestResult?,
    onTestConnection: () -> Unit,
    fetchingModels: Boolean,
    remoteModels: List<String>,
    remoteModelsError: String?,
    remoteModelsLocalError: Boolean,
    onFetchRemoteModels: () -> Unit,
    saving: Boolean,
    saveError: String?,
    onSave: () -> Unit,
    onBack: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    var showDiscardDialog by rememberSaveable { mutableStateOf(false) }
    var apiKeyVisible by remember(draft.presetId) { mutableStateOf(false) }
    var tencentSecretKeyVisible by remember { mutableStateOf(false) }
    var customModelInput by rememberSaveable(draft.presetId) { mutableStateOf("") }
    var showAdvanced by rememberSaveable(draft.presetId) { mutableStateOf(false) }
    var remoteModelFilter by rememberSaveable(draft.presetId) { mutableStateOf("") }

    val isDirty = !loading && loadError == null && draft != initialDraft
    val addingAiPreset = !isEditing && family == ProviderFamily.AI && draft.presetId != "custom"
    val customStream = family == ProviderFamily.ASR && draft.type == "custom-streaming"
    val baseUrlError = when {
        !customStream -> validateHttpsBaseUrl(draft.baseUrl)
        !draft.streamingUrl.trim().startsWith("wss://", ignoreCase = true) -> "请输入以 wss:// 开头的公网地址。"
        else -> null
    }
    val modelMissing = customStream && draft.streamingProtocol == "openai-realtime" && draft.streamingModel.isBlank()
    val idError = remember(draft.id) {
        if (draft.id.trim().isEmpty()) "请输入平台标识。" else null
    }
    val credentialError = draft.resolveCredentialError(family, hasSavedKey && draft.baseUrl.trim().trimEnd('/') == originalBaseUrl)
    val isTencent = remember(draft, family) { draft.isTencentAsr(family) }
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
    val baseUrlChangedWithSavedKey = isEditing &&
        hasSavedKey &&
        originalBaseUrl.isNotBlank() &&
        draft.baseUrl.trim().trimEnd('/') != originalBaseUrl.trim().trimEnd('/')

    val canSave = !loading && !modelMissing &&
        loadError == null &&
        !saving &&
        idError == null &&
        baseUrlError == null &&
        credentialError == null

    val canTest = !loading &&
        loadError == null &&
        !saving &&
        !testing &&
        !fetchingModels &&
        baseUrlError == null &&
        credentialError == null &&
        (family != ProviderFamily.AI || draft.models.isNotEmpty())

    if (canSave && !saving) CtrlShortcut(KeyEvent.KEYCODE_S, "保存平台", onSave)

    fun handleBackAttempt() {
        if (saving) return
        if (isDirty) {
            showDiscardDialog = true
        } else {
            onBack()
        }
    }

    BackHandler(enabled = isDirty && !saving) {
        showDiscardDialog = true
    }

    val pageTitle = when (family) {
        ProviderFamily.AI -> if (isEditing) "编辑 AI 平台" else "添加 AI 平台"
        ProviderFamily.ASR -> if (isEditing) "编辑语音识别平台" else "添加语音识别平台"
        ProviderFamily.SEARCH -> if (isEditing) "编辑联网搜索平台" else "添加联网搜索平台"
    }

    val scrollState = rememberScrollState()
    val isScrolled by remember(scrollState, loading, loadError) {
        derivedStateOf { !loading && loadError == null && scrollState.value > 0 }
    }

    BiliSubpageScaffold(
        title = pageTitle,
        isScrolled = isScrolled,
        modifier = Modifier.testTag("provider_editor_screen").imePadding(),
        onBack = ::handleBackAttempt,
        backButtonTestTag = "provider_editor_back",
        bottomBar = if (!loading && loadError == null) {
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
                            onClick = ::handleBackAttempt,
                            enabled = !saving,
                            modifier = Modifier.weight(1f)
                        )
                        BiliPrimaryButton(
                            text = "保存平台",
                            onClick = onSave,
                            enabled = canSave,
                            busy = saving,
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
            loading -> {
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
            loadError != null -> {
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
                            text = loadError,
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
                        if (!isEditing && family == ProviderFamily.AI && presets.isNotEmpty()) {
                            AiPresetPicker(
                                providerHost = ::providerHost,
                                presets = presets,
                                selectedId = draft.presetId,
                                enabled = !saving && !testing && !fetchingModels,
                                hasChanges = isDirty || customModelInput.isNotBlank(),
                                onSelect = onSelectPresetForCreate
                            )
                        } else if (!isEditing && presets.isNotEmpty()) {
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
                                    val context = LocalContext.current
                                    BiliSecondaryButton(
                                        text = "获取密钥 ↗",
                                        onClick = {
                                            if (!launchExternalBrowser(context, url)) {
                                                Toast.makeText(context, "无法打开密钥页面，请安装或启用浏览器。", Toast.LENGTH_LONG).show()
                                            }
                                        },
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
                                    label = if (hasSavedKey) "已自动复用官方 DeepSeek AI 密钥" else "请先在 AI 平台配置并启用官方 DeepSeek 密钥",
                                    tone = if (hasSavedKey) BiliStatusTone.SUCCESS else BiliStatusTone.WARN
                                )
                            } else if (isTencent) {
                                if (isEditing && hasSavedKey) {
                                    BiliStatusDot(
                                        label = if (draft.clearSavedKey) "保存后将清除已保存凭据" else "已保存腾讯云密钥",
                                        tone = if (draft.clearSavedKey) BiliStatusTone.WARN else BiliStatusTone.SUCCESS
                                    )
                                    Spacer(modifier = Modifier.height(BiliScriptSpacing.related))
                                }
                                SettingsTextField(
                                    label = "SecretId",
                                    value = draft.tencentSecretId,
                                    onValueChange = { onDraftChange(draft.copy(tencentSecretId = it)) },
                                    enabled = !draft.clearSavedKey,
                                    placeholder = if (isEditing && hasSavedKey) "已保存密钥（留空保持不变）" else "输入腾讯云 SecretId",
                                    monospace = true,
                                    fieldTestTag = "provider_field_tencent_secret_id"
                                )
                                Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
                                SettingsSecretField(
                                    label = "SecretKey",
                                    state = rememberBoundTextFieldState(draft.tencentSecretKey) {
                                        onDraftChange(draft.copy(tencentSecretKey = it))
                                    },
                                    enabled = !draft.clearSavedKey,
                                    placeholder = if (isEditing && hasSavedKey) "已保存密钥（留空保持不变）" else "输入腾讯云 SecretKey",
                                    monospace = true,
                                    secretVisible = tencentSecretKeyVisible,
                                    onToggleSecretVisible = { tencentSecretKeyVisible = !tencentSecretKeyVisible },
                                    errorText = credentialError,
                                    fieldTestTag = "provider_field_tencent_secret_key"
                                )
                                Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
                                SettingsTextField(
                                    label = "AppID（实时字幕必填）",
                                    value = draft.tencentAppId,
                                    onValueChange = { onDraftChange(draft.copy(tencentAppId = it)) },
                                    enabled = !draft.clearSavedKey,
                                    placeholder = if (isEditing && hasSavedKey) "留空保持不变" else "腾讯云 AppID",
                                    monospace = true,
                                    fieldTestTag = "provider_field_tencent_app_id"
                                )
                                if (isEditing && hasSavedKey) {
                                    SettingsDivider()
                                    SettingsToggleRow(
                                        title = "清除已保存密钥",
                                        checked = draft.clearSavedKey,
                                        onCheckedChange = { clear ->
                                            onDraftChange(
                                                draft.copy(
                                                    clearSavedKey = clear,
                                                    tencentSecretId = if (clear) "" else draft.tencentSecretId,
                                                    tencentSecretKey = if (clear) "" else draft.tencentSecretKey,
                                                    tencentAppId = if (clear) "" else draft.tencentAppId
                                                )
                                            )
                                        },
                                        testTag = "provider_clear_saved_key"
                                    )
                                }
                            } else {
                                if (isEditing && hasSavedKey) {
                                    BiliStatusDot(
                                        label = if (draft.clearSavedKey) "保存后将清除已保存密钥" else "已保存密钥",
                                        tone = if (draft.clearSavedKey) BiliStatusTone.WARN else BiliStatusTone.SUCCESS
                                    )
                                    Spacer(modifier = Modifier.height(BiliScriptSpacing.related))
                                } else if (!draft.requiresKey && !customStream) {
                                    BiliStatusDot(
                                        label = "免密钥可用（填写密钥可提升额度）",
                                        tone = BiliStatusTone.NEUTRAL
                                    )
                                    Spacer(modifier = Modifier.height(BiliScriptSpacing.related))
                                }
                                SettingsSecretField(
                                    label = if (draft.requiresKey) "API Key" else "API Key（可选）",
                                    state = rememberBoundTextFieldState(draft.apiKeyInput) {
                                        onDraftChange(draft.copy(apiKeyInput = it))
                                    },
                                    enabled = !draft.clearSavedKey,
                                    placeholder = if (isEditing && hasSavedKey) {
                                        "已保存密钥（留空保持不变）"
                                    } else {
                                        "输入 API Key"
                                    },
                                    supportingText = "已保存的密钥仅存于本机加密存储，不会回显明文。",
                                    monospace = true,
                                    secretVisible = apiKeyVisible,
                                    onToggleSecretVisible = { apiKeyVisible = !apiKeyVisible },
                                    fieldTestTag = "provider_field_api_key"
                                )
                                if (isEditing && hasSavedKey) {
                                    SettingsDivider()
                                    SettingsToggleRow(
                                        title = "清除已保存密钥",
                                        checked = draft.clearSavedKey,
                                        onCheckedChange = { clear ->
                                            onDraftChange(
                                                draft.copy(
                                                    clearSavedKey = clear,
                                                    apiKeyInput = if (clear) "" else draft.apiKeyInput
                                                )
                                            )
                                        },
                                        testTag = "provider_clear_saved_key"
                                    )
                                }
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
                                    errorText = baseUrlError,
                                    supportingText = if (baseUrlChangedWithSavedKey) {
                                        "修改接口地址后原密钥不会自动沿用，请重新填写密钥。"
                                    } else {
                                        "仅支持 HTTPS 端点，不含查询参数或凭据。"
                                    },
                                    fieldTestTag = "provider_field_base_url"
                                )
                            }

                            val usePreset = draft.presetId != "custom"
                            val advancedVisible = addingAiPreset || !usePreset || showAdvanced || idError != null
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
                                    enabled = !isEditing,
                                    readOnly = isEditing,
                                    monospace = true,
                                    errorText = idError,
                                    supportingText = if (isEditing) "已保存平台的标识不可修改。" else null,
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
                                        enabled = !testing && !fetchingModels && !saving,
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
                                    if (!isDeepSeekAsr) {
                                        Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
                                        SettingsTextField(
                                            label = "转写模型",
                                            value = draft.model,
                                            onValueChange = { onDraftChange(draft.copy(model = it)) },
                                            placeholder = if (isTencent) "auto / 16k_zh / 16k_en" else "模型 ID",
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

                        if (!addingAiPreset) {
                            SettingsGroupCard(title = "基础信息", content = basicFields)
                        }
                        if (family == ProviderFamily.ASR && draft.streamingProtocol.isNotBlank()) {
                            StreamingProviderFields(draft, initialDraft, hasSavedKey, baseUrlError, modelMissing, options, onDraftChange)
                        }
                        if (family == ProviderFamily.AI) {
                            SettingsGroupCard(
                                title = "模型列表",
                                trailing = {
                                    BiliSecondaryButton(
                                        text = "拉取远端模型",
                                        onClick = onFetchRemoteModels,
                                        enabled = baseUrlError == null && !saving && !testing,
                                        busy = fetchingModels,
                                        leadingIcon = {
                                            Icon(
                                                painter = painterResource(R.drawable.ms_refresh),
                                                contentDescription = null,
                                                modifier = Modifier.size(16.dp)
                                            )
                                        },
                                        modifier = Modifier.testTag("provider_fetch_models_button")
                                    )
                                }
                            ) {
                                if (draft.models.isNotEmpty()) {
                                    if (draft.models.size > 1) {
                                        Row(
                                            modifier = Modifier.fillMaxWidth(),
                                            horizontalArrangement = Arrangement.SpaceBetween,
                                            verticalAlignment = Alignment.CenterVertically
                                        ) {
                                            Text(
                                                text = "已选模型",
                                                style = MaterialTheme.typography.bodySmall,
                                                color = colors.textSecondary
                                            )
                                            Text(
                                                text = "${draft.models.size}",
                                                style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                                                color = colors.textFaint
                                            )
                                        }
                                        Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
                                    }
                                    FlowRow(
                                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related),
                                        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                                    ) {
                                        draft.models.forEach { modelId ->
                                            Surface(
                                                shape = RoundedCornerShape(BiliScriptRadius.pill),
                                                color = colors.surface2,
                                                border = BorderStroke(1.dp, colors.border),
                                                tonalElevation = 0.dp,
                                                shadowElevation = 0.dp,
                                                modifier = Modifier
                                                    .heightIn(min = BiliScriptTouchMin)
                                                    .clip(RoundedCornerShape(BiliScriptRadius.pill))
                                                    .clickable(role = Role.Button) {
                                                        onDraftChange(draft.copy(models = draft.models - modelId))
                                                    }
                                            ) {
                                                Row(
                                                    verticalAlignment = Alignment.CenterVertically,
                                                    horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail),
                                                    modifier = Modifier.padding(
                                                        horizontal = BiliScriptSpacing.item,
                                                        vertical = BiliScriptSpacing.detail
                                                    )
                                                ) {
                                                    Text(
                                                        text = modelId,
                                                        style = codeTextStyle(MaterialTheme.typography.bodySmall),
                                                        color = colors.textPrimary,
                                                        maxLines = 1,
                                                        overflow = TextOverflow.StartEllipsis,
                                                        modifier = Modifier.weight(1f, fill = false)
                                                    )
                                                    Icon(
                                                        painter = painterResource(R.drawable.ms_close),
                                                        contentDescription = "移除 $modelId",
                                                        tint = colors.textSecondary,
                                                        modifier = Modifier.size(16.dp)
                                                    )
                                                }
                                            }
                                        }
                                    }
                                    Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
                                }

                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    verticalAlignment = Alignment.Bottom,
                                    horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                                ) {
                                    SettingsTextField(
                                        label = "手动添加模型 ID",
                                        value = customModelInput,
                                        onValueChange = { customModelInput = it },
                                        placeholder = "例如 deepseek-chat / gpt-4o",
                                        monospace = true,
                                        modifier = Modifier.weight(1f),
                                        fieldTestTag = "provider_custom_model_input"
                                    )
                                    BiliSecondaryButton(
                                        text = "添加",
                                        enabled = customModelInput.trim().isNotEmpty(),
                                        onClick = {
                                            val candidate = customModelInput.trim()
                                            if (candidate.isNotEmpty() && candidate !in draft.models) {
                                                onDraftChange(draft.copy(models = draft.models + candidate))
                                            }
                                            customModelInput = ""
                                        },
                                        leadingIcon = {
                                            Icon(
                                                painter = painterResource(R.drawable.ms_add),
                                                contentDescription = null,
                                                modifier = Modifier.size(16.dp)
                                            )
                                        },
                                        modifier = Modifier.testTag("provider_custom_model_add")
                                    )
                                }

                                if (!remoteModelsError.isNullOrBlank()) {
                                    Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
                                    ProviderFailureBanner(
                                        message = remoteModelsError,
                                        isLocalNetworkError = remoteModelsLocalError,
                                        testTag = "provider_remote_models_error"
                                    )
                                }

                                if (remoteModels.isNotEmpty()) {
                                    SettingsDivider()
                                    val filteredRemote = remember(remoteModels, remoteModelFilter) {
                                        val q = remoteModelFilter.trim().lowercase()
                                        if (q.isEmpty()) remoteModels else remoteModels.filter { it.lowercase().contains(q) }
                                    }
                                    SettingsTextField(
                                        label = "筛选远端模型（${filteredRemote.size} / ${remoteModels.size}）",
                                        value = remoteModelFilter,
                                        onValueChange = { remoteModelFilter = it },
                                        placeholder = "输入模型关键词筛选...",
                                        fieldTestTag = "provider_remote_model_filter"
                                    )
                                    Spacer(modifier = Modifier.height(BiliScriptSpacing.related))
                                    Column(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .heightIn(max = 260.dp)
                                            .biliVerticalScroll(compact = true),
                                        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                                    ) {
                                        filteredRemote.forEach { modelId ->
                                            val checked = modelId in draft.models
                                            Row(
                                                modifier = Modifier
                                                    .fillMaxWidth()
                                                    .heightIn(min = BiliScriptTouchMin)
                                                    .clip(RoundedCornerShape(BiliScriptRadius.sm))
                                                    .background(if (checked) colors.accentSoft else colors.surface2)
                                                    .clickable(role = Role.Checkbox) {
                                                        val nextModels = if (checked) {
                                                            draft.models - modelId
                                                        } else {
                                                            draft.models + modelId
                                                        }
                                                        onDraftChange(draft.copy(models = nextModels))
                                                    }
                                                    .padding(horizontal = BiliScriptSpacing.related),
                                                verticalAlignment = Alignment.CenterVertically
                                            ) {
                                                Checkbox(
                                                    checked = checked,
                                                    onCheckedChange = null,
                                                    colors = CheckboxDefaults.colors(
                                                        checkedColor = colors.accent,
                                                        checkmarkColor = colors.onAccent,
                                                        uncheckedColor = colors.textSecondary
                                                    )
                                                )
                                                Spacer(modifier = Modifier.width(BiliScriptSpacing.detail))
                                                Text(
                                                    text = modelId,
                                                    style = codeTextStyle(MaterialTheme.typography.bodySmall),
                                                    color = if (checked) colors.accent else colors.textPrimary,
                                                    maxLines = 1,
                                                    overflow = TextOverflow.StartEllipsis,
                                                    modifier = Modifier.weight(1f)
                                                )
                                            }
                                        }
                                    }
                                }
                            }
                        }

                        if (addingAiPreset) {
                            key(draft.presetId) {
                                SettingsCollapsibleCard(
                                    title = "基础信息",
                                    triggerTestTag = "provider_advanced",
                                    statusText = when {
                                        idError != null -> "请填写平台标识"
                                        baseUrlError != null -> "请检查接口地址"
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
                                enabled = canTest,
                                busy = testing,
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
                            if (testResult != null) {
                                Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
                                if (testResult.ok) {
                                    BiliStatusDot(
                                        label = "连接测试成功",
                                        tone = BiliStatusTone.SUCCESS,
                                        modifier = Modifier.testTag("provider_test_success")
                                    )
                                } else {
                                    val formattedError = formatProviderFailureMessage(
                                        family = family,
                                        error = testResult.error,
                                        isLocalNetworkError = testResult.isLocalNetworkError
                                    )
                                    ProviderFailureBanner(
                                        message = formattedError,
                                        isLocalNetworkError = testResult.isLocalNetworkError ||
                                            isLikelyLocalNetworkError(testResult.error),
                                        testTag = "provider_test_error"
                                    )
                                }
                            }
                        }

                        if (!saveError.isNullOrBlank()) {
                            Text(
                                text = saveError,
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.warn
                            )
                        }
                }
            }
        }
    }

    if (showDiscardDialog) {
        val dialogShownAt = remember { SystemClock.elapsedRealtime() }
        BiliConfirmDialog(
            title = "放弃未保存的修改？",
            message = "当前平台配置尚未保存，离开后修改内容将丢失。",
            confirmLabel = "放弃修改",
            dismissLabel = "继续编辑",
            destructive = true,
            onDismissRequest = {
                if (SystemClock.elapsedRealtime() - dialogShownAt >= DISCARD_DIALOG_DISMISS_GUARD_MS) {
                    showDiscardDialog = false
                }
            },
            onConfirm = {
                showDiscardDialog = false
                onBack()
            },
            onDismiss = { showDiscardDialog = false }
        )
    }
}

@Composable
internal fun ProviderFailureBanner(
    message: String,
    isLocalNetworkError: Boolean,
    modifier: Modifier = Modifier,
    testTag: String? = null
) {
    val colors = BiliScriptTheme.colors
    Column(
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(BiliScriptRadius.md))
            .background(colors.warnSoft)
            .then(if (testTag != null) Modifier.testTag(testTag) else Modifier)
            .padding(BiliScriptSpacing.item),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
    ) {
        BiliStatusDot(
            label = if (isLocalNetworkError) "Android 17 局域网访问限制提示" else "连接失败",
            tone = BiliStatusTone.WARN
        )
        Text(
            text = message,
            style = MaterialTheme.typography.bodySmall,
            color = colors.textPrimary
        )
    }
}
