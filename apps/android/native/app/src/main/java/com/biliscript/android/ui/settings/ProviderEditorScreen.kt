package com.biliscript.android.ui.settings

import android.os.SystemClock
import android.view.KeyEvent
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewmodel.compose.viewModel
import com.biliscript.android.LocalNetworkFailure
import com.biliscript.android.model.ProviderFamily
import com.biliscript.android.model.ProviderInput
import com.biliscript.android.model.ProviderItem
import com.biliscript.android.model.ProviderTestResult
import com.biliscript.android.model.SettingsOptions
import com.biliscript.android.model.toInput
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.navigation.CtrlShortcut
import com.biliscript.android.ui.navigation.ProviderEditorRoute
import com.biliscript.mobile.settings.ProviderEditor
import com.biliscript.mobile.settings.ProviderEditorStatus
import com.biliscript.mobile.settings.ProviderFailure
import com.biliscript.mobile.settings.ProviderForm
import com.biliscript.mobile.settings.SettingsDivider
import com.biliscript.mobile.settings.SettingsSecretField
import com.biliscript.mobile.settings.SettingsTextField
import com.biliscript.mobile.settings.SettingsToggleRow
import com.biliscript.mobile.theme.BiliConfirmDialog
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliStatusDot
import com.biliscript.mobile.theme.BiliStatusTone
import com.biliscript.mobile.theme.rememberBoundTextFieldState
import kotlinx.coroutines.launch

private const val DISCARD_DIALOG_DISMISS_GUARD_MS = 500L

@Immutable
internal data class ProviderEditorDraft(
    val form: ProviderForm = ProviderForm(),
    val apiKeyInput: String = "",
    val clearSavedKey: Boolean = false,
    val tencentSecretId: String = "",
    val tencentSecretKey: String = "",
    val tencentAppId: String = ""
) {
    fun isTencentAsr(family: ProviderFamily): Boolean = with(form) {
        family == ProviderFamily.ASR && isTencentAsrProvider(type, id, presetId, baseUrl)
    }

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
        if (form.isDeepSeekAsr(family) || form.isBcutAsr(family)) return ""
        if (clearSavedKey) return ""
        if (isTencentAsr(family)) {
            val encoded = encodeTencentCredentialsJson(tencentSecretId, tencentSecretKey, tencentAppId)
            return encoded.ifEmpty { null }
        }
        return apiKeyInput.trim().ifEmpty { null }
    }

    fun toProviderInput(family: ProviderFamily): ProviderInput = with(form) {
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
        ProviderInput(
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
        form = ProviderForm(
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
    )
}

internal fun buildDraftFromExisting(item: ProviderItem): ProviderEditorDraft = ProviderEditorDraft(
    form = ProviderForm(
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
        supportsTimestamps = item.supportsTimestamps ?: true
    )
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
            val requestedPresetId = editor.editedDraft?.form?.presetId?.takeIf { family == ProviderFamily.AI } ?: routePresetId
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
            if (next.form.protocol != draft.form.protocol) clearProbeResults()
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
    val context = LocalContext.current
    val form = draft.form
    var showDiscardDialog by rememberSaveable { mutableStateOf(false) }
    val isDirty = !loading && loadError == null && draft != initialDraft
    val customStream = form.isCustomStream(family)
    val baseUrlError = when {
        !customStream -> validateHttpsBaseUrl(form.baseUrl)
        !form.streamingUrl.trim().startsWith("wss://", ignoreCase = true) -> "请输入以 wss:// 开头的公网地址。"
        else -> null
    }
    val modelMissing = customStream && form.streamingProtocol == "openai-realtime" && form.streamingModel.isBlank()
    val idError = remember(form.id) {
        if (form.id.trim().isEmpty()) "请输入平台标识。" else null
    }
    val credentialError = draft.resolveCredentialError(family, hasSavedKey && form.baseUrl.trim().trimEnd('/') == originalBaseUrl)
    val isTencent = remember(draft, family) { draft.isTencentAsr(family) }
    val baseUrlChangedWithSavedKey = isEditing &&
        hasSavedKey &&
        originalBaseUrl.isNotBlank() &&
        form.baseUrl.trim().trimEnd('/') != originalBaseUrl.trim().trimEnd('/')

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
        (family != ProviderFamily.AI || form.models.isNotEmpty())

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

    val testFailure = testResult?.takeUnless { it.ok }?.let {
        val local = it.isLocalNetworkError || isLikelyLocalNetworkError(it.error)
        providerFailure(formatProviderFailureMessage(family, it.error, it.isLocalNetworkError), local)
    }
    ProviderEditor(
        options = options,
        family = family,
        presets = presets,
        draft = form,
        initialDraft = initialDraft.form,
        status = ProviderEditorStatus(
            loading = loading,
            loadError = loadError,
            isEditing = isEditing,
            isDirty = isDirty,
            hasSavedKey = hasSavedKey,
            isTencent = isTencent,
            baseUrlError = baseUrlError,
            baseUrlChangedWithSavedKey = baseUrlChangedWithSavedKey,
            idError = idError,
            modelMissing = modelMissing,
            testing = testing,
            testPassed = testResult?.ok == true,
            testFailure = testFailure,
            canTest = canTest,
            fetchingModels = fetchingModels,
            remoteModelsFailure = remoteModelsError?.takeIf { it.isNotBlank() }?.let {
                providerFailure(it, remoteModelsLocalError)
            },
            saving = saving,
            saveError = saveError,
            canSave = canSave
        ),
        remoteModels = remoteModels,
        providerHost = ::providerHost,
        onDraftChange = { onDraftChange(draft.copy(form = it)) },
        onSelectPresetForCreate = onSelectPresetForCreate,
        onTestConnection = onTestConnection,
        onFetchRemoteModels = onFetchRemoteModels,
        onSave = onSave,
        onBack = ::handleBackAttempt,
        onOpenKeyPage = { url ->
            if (!launchExternalBrowser(context, url)) {
                Toast.makeText(context, "无法打开密钥页面，请安装或启用浏览器。", Toast.LENGTH_LONG).show()
            }
        }
    ) {
        ProviderCredentialFields(
            draft = draft,
            isEditing = isEditing,
            hasSavedKey = hasSavedKey,
            isTencent = isTencent,
            customStream = customStream,
            credentialError = credentialError,
            onDraftChange = onDraftChange
        )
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

private fun providerFailure(message: String, isLocalNetworkError: Boolean) = ProviderFailure(
    title = if (isLocalNetworkError) "Android 17 局域网访问限制提示" else "连接失败",
    message = message
)

@Composable
private fun ProviderCredentialFields(
    draft: ProviderEditorDraft,
    isEditing: Boolean,
    hasSavedKey: Boolean,
    isTencent: Boolean,
    customStream: Boolean,
    credentialError: String?,
    onDraftChange: (ProviderEditorDraft) -> Unit
) {
    var apiKeyVisible by remember(draft.form.presetId) { mutableStateOf(false) }
    var tencentSecretKeyVisible by remember { mutableStateOf(false) }
    if (isTencent) {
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
        } else if (!draft.form.requiresKey && !customStream) {
            BiliStatusDot(
                label = "免密钥可用（填写密钥可提升额度）",
                tone = BiliStatusTone.NEUTRAL
            )
            Spacer(modifier = Modifier.height(BiliScriptSpacing.related))
        }
        SettingsSecretField(
            label = if (draft.form.requiresKey) "API Key" else "API Key（可选）",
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
}
