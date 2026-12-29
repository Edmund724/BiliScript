package com.biliscript.harmony

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.biliscript.mobile.core.extractHttpsHost
import com.biliscript.mobile.core.isValidHttpsBaseUrl
import com.biliscript.mobile.settings.*
import com.biliscript.mobile.theme.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

private val defaultExportFormats = listOf(
    BiliSegmentOption("srt", "SRT"),
    BiliSegmentOption("vtt", "VTT"),
    BiliSegmentOption("txt", "TXT")
)

private fun String.displayHost(): String =
    extractHttpsHost(this) ?: removePrefix("https://").removePrefix("http://").substringBefore('/')

@Composable
internal fun HarmonySettingsDialog(
    store: HarmonyModelStore,
    snapshot: HarmonyModelSnapshot,
    subtitlePrefs: HarmonySubtitlePrefs,
    openMode: VideoOpenMode,
    workerSource: String?,
    initialSection: SettingsSection? = SettingsSection.AI_PROVIDERS,
    onRefresh: () -> Unit,
    onSubtitlePrefsChange: (HarmonySubtitlePrefs) -> Unit,
    onOpenModeChange: (VideoOpenMode) -> Unit,
    onClose: () -> Unit
) {
    val scope = rememberCoroutineScope()
    var catalog by remember { mutableStateOf<HarmonyAiCatalog?>(null) }
    var catalogError by remember { mutableStateOf<String?>(null) }
    var editingTarget by remember { mutableStateOf<ProviderEditorTarget?>(null) }
    var settingsError by remember { mutableStateOf<String?>(null) }
    val selection = rememberSettingsSelection(initialSection?.wireKey)

    LaunchedEffect(workerSource) {
        if (workerSource.isNullOrBlank()) return@LaunchedEffect
        try {
            catalog = readHarmonyAiCatalog(workerSource)
            catalogError = null
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            catalogError = "无法加载平台预设，仍可手动配置 OpenAI 兼容平台。"
            catalog = HarmonyAiCatalog(
                options = SettingsOptions(
                    aiProtocols = listOf(Choice("openai", "OpenAI 兼容")),
                    subtitleExportFormats = listOf(
                        Choice("srt", "SRT"),
                        Choice("vtt", "VTT"),
                        Choice("txt", "TXT")
                    )
                ),
                presets = listOf(
                    ProviderItem(
                        id = "custom",
                        name = "自定义 OpenAI 兼容",
                        baseUrl = "https://api.openai.com/v1",
                        presetId = "custom",
                        protocol = "openai",
                        models = listOf("gpt-4o-mini"),
                        enabled = true,
                        requiresKey = true
                    )
                )
            )
        }
    }

    val currentCatalog = catalog
    val editorTarget = editingTarget
    if (editorTarget != null && currentCatalog != null) {
        HarmonyProviderEditorDialog(
            store = store,
            snapshot = snapshot,
            catalog = currentCatalog,
            target = editorTarget,
            workerSource = workerSource,
            onSaved = {
                editingTarget = null
                settingsError = null
                onRefresh()
            },
            onClose = { editingTarget = null }
        )
        return
    }

    Dialog(
        onDismissRequest = onClose,
        properties = DialogProperties(usePlatformDefaultWidth = false)
    ) {
        Surface(
            modifier = Modifier.fillMaxSize(),
            color = BiliScriptTheme.colors.canvas
        ) {
            val providerItems = remember(snapshot) { snapshot.providerItems }
            val statuses = remember(providerItems) {
                deriveSettingsSectionStatuses(
                    aiProviders = providerItems,
                    asrProviders = emptyList<ProviderItem>(),
                    versionName = "Harmony",
                    enabled = { it.chatAvailable }
                )
            }
            val providerActions = remember(store, snapshot) {
                ProviderActions(
                    providerHost = { it.displayHost() },
                    onToggleEnabled = { _, item, enabled ->
                        if (enabled && item.requiresKey && !item.hasSavedKey) {
                            editingTarget = ProviderEditorTarget.Existing(ProviderFamily.AI, item.id)
                        } else if (!store.setProviderEnabled(item.id, enabled)) {
                            settingsError = "无法切换平台状态，请检查配置与密钥。"
                        } else {
                            settingsError = null
                            onRefresh()
                        }
                    },
                    onOpenEditor = { target -> editingTarget = target },
                    onDeleteProvider = { _, item ->
                        if (store.deleteProvider(item.id)) {
                            settingsError = null
                            onRefresh()
                        } else {
                            settingsError = "删除平台失败，请重试。"
                        }
                    }
                )
            }

            SettingsDirectory(
                statuses = statuses,
                onBack = onClose,
                searchEntries = emptyList(),
                backHandler = { _, _ -> },
                selection = selection,
                providerEditor = editingTarget,
                sectionSubtitles = mapOf(
                    SettingsSection.AI_PROVIDERS to "OpenAI 兼容 · 模型列表与连接测试",
                    SettingsSection.SUBTITLE to "SRT / VTT / TXT · 日期与时间戳",
                    SettingsSection.OVERVIEW_CHAT to "系统分享打开方式"
                )
            ) {
                put(SettingsSection.AI_PROVIDERS) {
                    Column(verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)) {
                        if (currentCatalog == null) {
                            Box(
                                modifier = Modifier.fillMaxWidth().padding(vertical = BiliScriptSpacing.group),
                                contentAlignment = Alignment.Center
                            ) {
                                CircularProgressIndicator()
                            }
                        } else {
                            AiProvidersSettingsPanel(
                                settings = MobileSettings(enableCostGuard = snapshot.enableCostGuard),
                                aiProviders = providerItems,
                                aiPresets = currentCatalog.editablePresets,
                                providerActions = providerActions,
                                onCostGuardChange = {
                                    store.setCostGuard(it)
                                    onRefresh()
                                }
                            )
                        }
                        catalogError?.let {
                            Text(it, style = MaterialTheme.typography.bodySmall, color = BiliScriptTheme.colors.textSecondary)
                        }
                        settingsError?.let {
                            Text(it, style = MaterialTheme.typography.bodySmall, color = BiliScriptTheme.colors.danger)
                        }
                    }
                }
                put(SettingsSection.SUBTITLE) {
                    HarmonySubtitleExportSettingsPanel(
                        prefs = subtitlePrefs,
                        onChange = { next ->
                            store.setSubtitlePrefs(next)
                            onSubtitlePrefsChange(next)
                        }
                    )
                }
                put(SettingsSection.OVERVIEW_CHAT) {
                    Column(verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.section)) {
                        VideoOpeningCard(
                            mode = openMode,
                            select = { mode ->
                                store.setVideoOpenMode(mode)
                                onOpenModeChange(mode)
                            }
                        )
                        SettingsGroupCard(title = "说明") {
                            Text(
                                text = "从系统分享打开 B 站视频时，有字幕即可直接阅读、复制或分享完整字幕和提示词，无需配置聊天模型；仅进入应用内阅读不会触发上传。",
                                style = MaterialTheme.typography.bodySmall,
                                color = BiliScriptTheme.colors.textSecondary
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun HarmonySubtitleExportSettingsPanel(
    prefs: HarmonySubtitlePrefs,
    onChange: (HarmonySubtitlePrefs) -> Unit
) {
    val colors = BiliScriptTheme.colors
    Column(
        modifier = Modifier.fillMaxWidth().testTag("settings_panel_subtitle"),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.section)
    ) {
        SettingsGroupCard(title = "字幕导出") {
            Text(
                text = "默认字幕导出格式",
                style = MaterialTheme.typography.bodySmall,
                color = colors.textSecondary
            )
            Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
            BiliSegmentedControl(
                options = defaultExportFormats,
                selected = prefs.exportFormat,
                onSelect = { onChange(prefs.copy(exportFormat = it)) },
                modifier = Modifier.testTag("settings_subtitle_export_format_segment")
            )
            HorizontalDivider(
                color = colors.border,
                thickness = 1.dp,
                modifier = Modifier.padding(vertical = BiliScriptSpacing.item)
            )
            SettingsToggleRow(
                title = "导出文件名包含日期",
                checked = prefs.includeDateInFilename,
                onCheckedChange = { onChange(prefs.copy(includeDateInFilename = it)) },
                testTag = "settings_subtitle_include_date"
            )
            SettingsDivider()
            SettingsToggleRow(
                title = "纯文本字幕保留时间戳",
                checked = prefs.includeTimestampInBody,
                onCheckedChange = { onChange(prefs.copy(includeTimestampInBody = it)) },
                testTag = "settings_subtitle_include_timestamp"
            )
        }
    }
}

@Composable
private fun HarmonyProviderEditorDialog(
    store: HarmonyModelStore,
    snapshot: HarmonyModelSnapshot,
    catalog: HarmonyAiCatalog,
    target: ProviderEditorTarget,
    workerSource: String?,
    onSaved: () -> Unit,
    onClose: () -> Unit
) {
    val scope = rememberCoroutineScope()
    val focus = LocalFocusManager.current
    val keyboard = LocalSoftwareKeyboardController.current
    val presets = remember(catalog) { catalog.editablePresets }
    val existingIds = remember(snapshot) { snapshot.items.mapTo(mutableSetOf()) { it.id } }
    val existing = remember(snapshot, target) {
        when (target) {
            is ProviderEditorTarget.Existing -> snapshot.items.firstOrNull { it.id == target.providerId }
            is ProviderEditorTarget.New -> null
        }
    }
    var seed by remember(target, existing) {
        val draft = existing?.toForm() ?: run {
            val presetId = (target as? ProviderEditorTarget.New)?.presetId ?: "custom"
            val preset = presets.firstOrNull { it.id == presetId }
            newProviderForm(ProviderFamily.AI, preset, existingIds)
        }
        mutableStateOf(draft)
    }
    var form by remember(seed) { mutableStateOf(seed) }
    var preferredModel by remember(existing) { mutableStateOf(existing?.currentModel) }
    val selectedModel = preferredModel?.takeIf { it in form.models } ?: form.models.firstOrNull()

    val changedAddress = existing != null && (
        seed.baseUrl.trimEnd('/') != form.baseUrl.trim().trimEnd('/') ||
            seed.protocol != form.protocol ||
            seed.presetId != form.presetId
        )
    val secretState = remember(target, form.baseUrl, form.protocol, form.presetId) { TextFieldState() }
    var clearSavedKey by remember(target, form.baseUrl, form.protocol, form.presetId) { mutableStateOf(false) }
    val hasKey = existing?.hasSavedKey == true
    val mayReuseKey = hasKey && !changedAddress && !clearSavedKey

    val endpointError = if (!isValidHttpsBaseUrl(form.baseUrl.trim(), requireLowercaseScheme = true)) {
        "请输入不含凭据和查询参数的 HTTPS 地址。"
    } else null
    val idError = when {
        form.id.isBlank() -> "请填写平台标识。"
        form.id.any { it.isWhitespace() || it.isISOControl() } -> "平台标识不能包含空白或控制字符。"
        existing == null && form.id.trim() in existingIds -> "平台标识重复，请修改后重试。"
        else -> null
    }
    val modelMissing = selectedModel == null
    val keyProvided = secretState.text.toString().trim().isNotEmpty()
    val keyReady = !form.requiresKey || keyProvided || mayReuseKey || !form.enabled

    var testing by remember { mutableStateOf(false) }
    var fetching by remember { mutableStateOf(false) }
    var runningJob by remember { mutableStateOf<Job?>(null) }
    var testPassed by remember { mutableStateOf(false) }
    var testFailure by remember { mutableStateOf<ProviderFailure?>(null) }
    var remoteModels by remember { mutableStateOf<List<String>>(emptyList()) }
    var remoteModelsFailure by remember { mutableStateOf<ProviderFailure?>(null) }
    var saving by remember { mutableStateOf(false) }
    var saveError by remember { mutableStateOf<String?>(null) }
    var confirmClearKey by remember { mutableStateOf(false) }

    val busy = testing || fetching || saving
    val dirty = form != seed || keyProvided || clearSavedKey || preferredModel != existing?.currentModel
    val canSave = !busy && endpointError == null && idError == null && (!form.enabled || !modelMissing) && keyReady
    val canTest = !busy && endpointError == null && idError == null && !modelMissing &&
        (!form.requiresKey || keyProvided || mayReuseKey) && form.enabled && !clearSavedKey && !workerSource.isNullOrBlank()

    fun finishEditing() {
        focus.clearFocus()
        keyboard?.hide()
    }

    fun clearProbe(clearModels: Boolean = true) {
        runningJob?.cancel()
        runningJob = null
        testing = false
        fetching = false
        testPassed = false
        testFailure = null
        saveError = null
        if (clearModels) {
            remoteModels = emptyList()
            remoteModelsFailure = null
        }
    }

    LaunchedEffect(secretState.text, clearSavedKey) { clearProbe() }

    fun currentInput(): HarmonyProviderInput = HarmonyProviderInput(
        id = form.id.trim(),
        name = form.name.trim(),
        presetId = form.presetId,
        baseUrl = form.baseUrl.trim(),
        protocol = form.protocol,
        models = form.models,
        activeModel = selectedModel.orEmpty(),
        enabled = if (clearSavedKey && form.requiresKey) false else form.enabled,
        requiresKey = form.requiresKey,
        replacementKey = if (clearSavedKey) "" else secretState.text.toString().trim(),
        clearSavedKey = clearSavedKey
    )

    fun launchProbe(listOnly: Boolean) {
        finishEditing()
        if (busy) return
        val source = workerSource ?: return
        if (clearSavedKey) {
            val issue = ProviderFailure("无法检测", "请先取消清除已保存密钥。")
            if (listOnly) remoteModelsFailure = issue else testFailure = issue
            return
        }
        clearProbe(listOnly)
        val authority = store.authorityForDraft(currentInput(), existing?.id)
        if (authority == null || (!listOnly && authority.model.isBlank())) {
            val issue = ProviderFailure("无法检测", "请检查 HTTPS 地址、密钥和模型名称。修改地址后须重新填写密钥。")
            if (listOnly) remoteModelsFailure = issue else testFailure = issue
            return
        }
        fetching = listOnly
        testing = !listOnly
        // 连接测试与模型拉取始终在独立隔离 JSVM 中执行，不打断正在进行的阅读会话。
        runningJob = scope.launch {
            try {
                if (listOnly) {
                    val models = fetchHarmonyModels(source, authority)
                    if (models.isEmpty()) {
                        remoteModelsFailure = ProviderFailure("未发现模型", "请手动添加模型 ID。")
                    } else {
                        remoteModels = models
                    }
                } else {
                    testHarmonyModelConnection(source, authority)
                    testPassed = true
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                val issue = ProviderFailure("连接失败", "请检查服务地址、密钥和平台额度。")
                if (listOnly) remoteModelsFailure = issue else testFailure = issue
            } finally {
                testing = false
                fetching = false
            }
        }
    }

    fun performSave() {
        if (!canSave) return
        finishEditing()
        saving = true
        saveError = null
        val ok = store.saveProvider(currentInput(), editingId = existing?.id, selectOnSave = true)
        saving = false
        if (ok) {
            onSaved()
        } else {
            saveError = "无法保存此平台，请检查 HTTPS 地址、模型列表和密钥。"
        }
    }

    Dialog(
        onDismissRequest = onClose,
        properties = DialogProperties(usePlatformDefaultWidth = false)
    ) {
        Surface(
            modifier = Modifier.fillMaxSize(),
            color = BiliScriptTheme.colors.canvas
        ) {
            ProviderEditor(
                options = catalog.options,
                family = ProviderFamily.AI,
                presets = presets,
                draft = form,
                initialDraft = seed,
                status = ProviderEditorStatus(
                    loading = false,
                    loadError = null,
                    isEditing = existing != null,
                    isDirty = dirty,
                    hasSavedKey = mayReuseKey,
                    isTencent = false,
                    baseUrlError = endpointError.takeIf { form.baseUrl.isNotBlank() },
                    baseUrlChangedWithSavedKey = changedAddress && hasKey,
                    idError = idError,
                    modelMissing = modelMissing,
                    testing = testing,
                    testPassed = testPassed,
                    testFailure = testFailure,
                    canTest = canTest,
                    fetchingModels = fetching,
                    remoteModelsFailure = remoteModelsFailure,
                    saving = saving,
                    saveError = saveError,
                    canSave = canSave
                ),
                remoteModels = remoteModels,
                providerHost = { it.displayHost() },
                onDraftChange = { next ->
                    if (!saving) {
                        clearProbe(next.baseUrl != form.baseUrl || next.protocol != form.protocol)
                        form = next
                    }
                },
                onSelectPresetForCreate = { preset ->
                    clearProbe()
                    val fresh = newProviderForm(ProviderFamily.AI, preset, existingIds)
                    seed = fresh
                    form = fresh
                    preferredModel = fresh.models.firstOrNull()
                },
                onTestConnection = { launchProbe(false) },
                onFetchRemoteModels = { launchProbe(true) },
                onSave = {
                    if (clearSavedKey) {
                        finishEditing()
                        confirmClearKey = true
                    } else {
                        performSave()
                    }
                },
                onBack = onClose,
                beforeDiscard = ::finishEditing,
                onOpenKeyPage = { url ->
                    scope.launch {
                        val res = HarmonyHostBridge.openUrl(url)
                        if (!res.ok) saveError = res.error ?: "无法打开密钥页面"
                    }
                },
                trailing = {
                    if (testing || fetching) {
                        BiliSecondaryButton("停止", { clearProbe() }, Modifier.testTag("model-stop"))
                    }
                },
                extraFields = {
                    if (form.models.size > 1) {
                        SettingsGroupCard(title = "模型选择") {
                            SettingsPickerRow(
                                title = "使用模型",
                                options = form.models.map { SettingsOption(it, it) },
                                selected = selectedModel.orEmpty(),
                                valueBelowTitle = selectedModel,
                                enabled = !busy,
                                testTag = "model-current",
                                onSelect = {
                                    clearProbe(false)
                                    preferredModel = it
                                }
                            )
                        }
                    }
                    if (existing != null) {
                        ModelDeleteButton(existing.name.ifBlank { existing.id }, !busy) {
                            if (store.deleteProvider(existing.id)) onSaved()
                            else saveError = "删除平台失败，请重试。"
                        }
                    }
                },
                credentials = {
                    val editable = !busy && !clearSavedKey
                    val hint = if (mayReuseKey) "留空保留原密钥" else "输入 API Key"
                    if (hasKey && !changedAddress) {
                        BiliStatusDot(
                            label = if (clearSavedKey) "保存后将清除已保存密钥" else "已保存密钥",
                            tone = if (clearSavedKey) BiliStatusTone.WARN else BiliStatusTone.SUCCESS
                        )
                        Spacer(Modifier.height(BiliScriptSpacing.related))
                    }
                    SettingsSecretField(
                        label = if (form.requiresKey) "API Key" else "API Key（可选）",
                        state = secretState,
                        enabled = editable,
                        monospace = true,
                        placeholder = hint,
                        supportingText = "服务地址或协议已修改，请重新填写密钥，旧密钥不会发往新地址。".takeIf {
                            changedAddress && hasKey
                        },
                        fieldTestTag = "model-key"
                    )
                    if (hasKey && !changedAddress) {
                        SettingsDivider()
                        SettingsToggleRow(
                            title = "清除已保存密钥",
                            checked = clearSavedKey,
                            onCheckedChange = { clear ->
                                clearSavedKey = clear
                                if (clear) secretState.edit { replace(0, length, "") }
                            },
                            enabled = !busy,
                            testTag = "provider_clear_saved_key"
                        )
                    }
                }
            )
        }
    }

    if (confirmClearKey && existing != null) {
        BiliConfirmDialog(
            title = "清除已保存密钥？",
            message = "清除后将停用 ${existing.name.ifBlank { existing.id }}，不再参与模型选择。",
            confirmLabel = "清除并保存",
            destructive = true,
            confirmModifier = Modifier.testTag("provider_confirm_clear_key"),
            onConfirm = {
                confirmClearKey = false
                performSave()
            },
            onDismiss = {
                confirmClearKey = false
                clearSavedKey = false
            }
        )
    }
}
