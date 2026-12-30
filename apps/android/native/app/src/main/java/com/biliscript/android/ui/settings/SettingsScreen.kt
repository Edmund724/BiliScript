package com.biliscript.android.ui.settings

import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.viewmodel.compose.viewModel
import com.biliscript.android.export.ArtifactExporter
import com.biliscript.android.export.BackupInspection
import com.biliscript.android.export.CONFIG_BACKUP_MIME_TYPE
import com.biliscript.android.export.ConfigBackupExporter
import com.biliscript.android.model.ProviderFamily
import com.biliscript.android.model.ProviderItem
import com.biliscript.android.model.toInput
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.navigation.SettingsRoute
import com.biliscript.mobile.settings.AiProvidersSettingsPanel
import com.biliscript.android.model.personalMemoriesToJsonArray
import com.biliscript.mobile.settings.OverviewChatSettingsPanel
import com.biliscript.mobile.settings.ProviderActions
import com.biliscript.mobile.settings.ProviderEditorTarget
import com.biliscript.mobile.settings.SettingsDirectory
import com.biliscript.mobile.settings.SettingsSearchPlatform
import com.biliscript.mobile.settings.SettingsSection
import com.biliscript.mobile.settings.StorageAccountSettingsPanel
import com.biliscript.mobile.settings.SubtitleRecognitionSettingsPanel
import com.biliscript.mobile.settings.SubtitleSettingsPanel
import com.biliscript.mobile.settings.deriveSettingsSectionStatuses
import com.biliscript.mobile.settings.rememberSettingsSelection
import com.biliscript.mobile.settings.resolveSettingsSearchEntries
import com.biliscript.mobile.theme.BiliConfirmDialog
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject

private data class PendingBackupImport(
    val rawJson: String,
    val inspection: BackupInspection
)

@Composable
internal fun SettingsScreen(
    route: SettingsRoute,
    store: ReaderStore,
    onBack: () -> Unit,
    onOpenProviderEditor: (family: String, providerId: String) -> Unit,
    @Suppress("UNUSED_PARAMETER") onOpenAuthLogin: () -> Unit
) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val scope = rememberCoroutineScope()
    val saveFeedback = remember { SnackbarHostState() }

    val settings by store.settings.collectAsState()
    val cacheBytes by store.cacheBytes.collectAsState()
    val versionName = remember(context) { resolveAppVersionName(context) }
    val versionCode = remember(context) { resolveAppVersionCode(context) }

    val searchIndex = remember(context) { runCatching { loadSettingsSearchIndex(context) }.getOrNull() }
    val searchEntries = remember(searchIndex) {
        searchIndex?.let { resolveSettingsSearchEntries(SettingsSearchPlatform.ANDROID, emptyMap(), it) }.orEmpty()
    }

    val transfer = viewModel { TransferReceiver(store) }

    var aiProviders by remember { mutableStateOf<List<ProviderItem>>(emptyList()) }
    var asrProviders by remember { mutableStateOf<List<ProviderItem>>(emptyList()) }
    var searchProviders by remember { mutableStateOf<List<ProviderItem>>(emptyList()) }
    var aiPresets by remember { mutableStateOf<List<ProviderItem>>(emptyList()) }
    var asrPresets by remember { mutableStateOf<List<ProviderItem>>(emptyList()) }
    var searchPresets by remember { mutableStateOf<List<ProviderItem>>(emptyList()) }

    var clearingCache by remember { mutableStateOf(false) }
    var clearCacheFailed by remember { mutableStateOf(false) }
    var backupBusy by remember { mutableStateOf(false) }
    var backupFeedback by remember { mutableStateOf<Pair<String, Boolean>?>(null) }
    var pendingImport by remember { mutableStateOf<PendingBackupImport?>(null) }
    var pendingSafExportJson by remember { mutableStateOf<String?>(null) }

    val statuses = remember(
        aiProviders,
        asrProviders,
        versionName
    ) {
        deriveSettingsSectionStatuses(aiProviders, asrProviders, versionName) { it.enabled }
    }

    suspend fun refreshAllState() {
        store.refreshSettings()
        store.refreshCacheBytes()
        store.listProviders(ProviderFamily.AI).onSuccess { aiProviders = it }
        store.listProviders(ProviderFamily.ASR).onSuccess { asrProviders = it }
        store.listProviders(ProviderFamily.SEARCH).onSuccess { searchProviders = it }
    }

    LaunchedEffect(transfer) {
        transfer.imports.collect { refreshAllState() }
    }
    LaunchedEffect(store) {
        store.listPresets(ProviderFamily.AI).onSuccess { aiPresets = it }
        store.listPresets(ProviderFamily.ASR).onSuccess { asrPresets = it }
        store.listPresets(ProviderFamily.SEARCH).onSuccess { searchPresets = it }
    }

    // ON_RESUME fires once on initial composition and again when returning from ProviderEditorScreen.
    DisposableEffect(lifecycleOwner, store) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                scope.launch { refreshAllState() }
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    val importDocumentLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenDocument()
    ) { uri ->
        if (uri == null) return@rememberLauncherForActivityResult
        backupBusy = true
        backupFeedback = null
        scope.launch {
            val readResult = withContext(Dispatchers.IO) {
                ConfigBackupExporter.readUtf8WithinLimit(context, uri)
            }
            backupBusy = false
            readResult.onFailure { error ->
                backupFeedback = (error.message ?: "无法读取所选配置文件。") to true
            }.onSuccess { text ->
                ConfigBackupExporter.inspectBackupJson(text).onFailure { error ->
                    backupFeedback = (error.message ?: "配置文件格式无效。") to true
                }.onSuccess { inspection ->
                    pendingImport = PendingBackupImport(rawJson = text, inspection = inspection)
                }
            }
        }
    }

    val exportDocumentLauncher = rememberLauncherForActivityResult(
        contract = ArtifactExporter.CreateDocumentWithMimeContract
    ) { uri ->
        val payload = pendingSafExportJson
        pendingSafExportJson = null
        if (uri == null || payload == null) return@rememberLauncherForActivityResult
        backupBusy = true
        backupFeedback = null
        scope.launch {
            val writeResult = ConfigBackupExporter.writeRedactedExportToUri(context, uri, payload)
            backupBusy = false
            writeResult.onSuccess {
                backupFeedback = "已保存脱敏配置备份到本地。" to false
            }.onFailure { error ->
                backupFeedback = (error.message ?: "保存配置备份失败，请重试。") to true
            }
        }
    }

    fun updateSettingsPatch(patch: JSONObject) {
        scope.launch {
            saveFeedback.currentSnackbarData?.dismiss()
            store.updateSettings(patch).onFailure { error ->
                saveFeedback.showSnackbar(error.message ?: "设置更新失败，请重新打开设置并重试。")
            }
        }
    }

    fun toggleProviderEnabled(family: ProviderFamily, target: ProviderItem, enabled: Boolean) {
        scope.launch {
            val currentList = when (family) {
                ProviderFamily.AI -> aiProviders
                ProviderFamily.ASR -> asrProviders
                ProviderFamily.SEARCH -> searchProviders
            }
            val updated = currentList.map { item ->
                val next = if (item.id == target.id) item.copy(enabled = enabled) else item
                next.toInput(apiKey = null)
            }
            store.saveProviders(family, updated).onSuccess { saved ->
                when (family) {
                    ProviderFamily.AI -> aiProviders = saved
                    ProviderFamily.ASR -> asrProviders = saved
                    ProviderFamily.SEARCH -> searchProviders = saved
                }
            }
        }
    }

    fun deleteProvider(family: ProviderFamily, target: ProviderItem) {
        scope.launch {
            store.deleteProvider(family, target.id).onSuccess { remaining ->
                when (family) {
                    ProviderFamily.AI -> aiProviders = remaining
                    ProviderFamily.ASR -> asrProviders = remaining
                    ProviderFamily.SEARCH -> searchProviders = remaining
                }
            }
        }
    }

    fun handleShareRedactedBackup() {
        if (backupBusy) return
        backupBusy = true
        backupFeedback = null
        scope.launch {
            val exportResult = store.exportRedactedSettingsJson()
            exportResult.onFailure { error ->
                backupBusy = false
                backupFeedback = (error.message ?: "无法导出配置备份，请重试。") to true
            }.onSuccess { redactedJson ->
                val shareResult = ConfigBackupExporter.shareRedactedBackup(context, redactedJson)
                backupBusy = false
                shareResult.onSuccess { file ->
                    backupFeedback = "已生成脱敏备份 ${file.name} 并打开系统分享面板。" to false
                }.onFailure { error ->
                    backupFeedback = (error.message ?: "脱敏导出失败，请重试。") to true
                }
            }
        }
    }

    fun handleSaveRedactedBackupToSaf() {
        if (backupBusy) return
        backupBusy = true
        backupFeedback = null
        scope.launch {
            val exportResult = store.exportRedactedSettingsJson()
            backupBusy = false
            exportResult.onFailure { error ->
                backupFeedback = (error.message ?: "无法导出配置备份，请重试。") to true
            }.onSuccess { redactedJson ->
                val check = ConfigBackupExporter.verifyRedactedBackupJson(redactedJson)
                if (!check.ok) {
                    backupFeedback = "脱敏校验未通过，已中止导出：${check.violations.joinToString("；")}" to true
                } else {
                    pendingSafExportJson = redactedJson
                    ArtifactExporter.launchSafCreateDocument(
                        launcher = exportDocumentLauncher,
                        fileName = ConfigBackupExporter.formatBackupFileName(),
                        mimeType = CONFIG_BACKUP_MIME_TYPE
                    ).onFailure { error ->
                        pendingSafExportJson = null
                        backupFeedback = (error.message ?: "当前环境无法打开系统文件选择器，请稍后重试。") to true
                    }
                }
            }
        }
    }

    val selection = rememberSettingsSelection(route.initialGroup)
    val providerActions = ProviderActions(
        providerHost = ::providerHost,
        onToggleEnabled = ::toggleProviderEnabled,
        onOpenEditor = { target ->
            selection.value = target.section
            val id = when (target) {
                is ProviderEditorTarget.Existing -> target.providerId
                is ProviderEditorTarget.New -> PRESET_ROUTE_PREFIX + target.presetId
            }
            onOpenProviderEditor(target.family.wireValue, id)
        },
        onDeleteProvider = ::deleteProvider
    )

    SettingsDirectory(
        statuses = statuses,
        selection = selection,
        onBack = onBack,
        searchEntries = searchEntries,
        saveFeedback = saveFeedback,
        backHandler = { enabled, handle -> BackHandler(enabled, onBack = handle) },
        transferStep = transfer.step,
        onTransferInactive = { transfer.cancel() }
    ) {
        put(SettingsSection.AI_PROVIDERS) {
            AiProvidersSettingsPanel(
                settings = settings,
                aiProviders = aiProviders,
                aiPresets = aiPresets,
                providerActions = providerActions,
                onCostGuardChange = { updateSettingsPatch(JSONObject().put("enableCostGuard", it)) }
            )
        }
        put(SettingsSection.SUBTITLE_RECOGNITION) {
            SubtitleRecognitionSettingsPanel(
                settings = settings,
                uploadNotice = "无字幕时，发链接、提问、总结、分享或复制字幕会按需上传音频转写，可能计费。",
                asrProviders = asrProviders,
                asrPresets = asrPresets,
                providerActions = providerActions,
                onProviderChange = { updateSettingsPatch(JSONObject().put("activeAsrProviderId", it)) },
                onLanguageChange = { updateSettingsPatch(JSONObject().put("asrLanguage", it)) },
                liveCaption = { LiveCaptionSettings(settings, asrProviders, asrPresets, ::updateSettingsPatch) }
            )
        }
        put(SettingsSection.APPEARANCE) {
            AppearanceSettingsPanel(
                settings = settings,
                onUpdateSettings = ::updateSettingsPatch,
                speechHost = store.host
            )
        }
        put(SettingsSection.OVERVIEW_CHAT) {
            OverviewChatSettingsPanel(
                settings = settings,
                searchProviders = searchProviders,
                searchPresets = searchPresets,
                providerActions = providerActions,
                onSummaryModeChange = { updateSettingsPatch(JSONObject().put("overviewSummaryMode", it)) },
                onAutoOverviewChange = { updateSettingsPatch(JSONObject().put("autoGenerateOverview", it)) },
                onCommentsChange = { updateSettingsPatch(JSONObject().put("summaryIncludeComments", it)) },
                onDanmakuChange = { updateSettingsPatch(JSONObject().put("summaryIncludeDanmaku", it)) },
                onAutoQuestionsChange = { updateSettingsPatch(JSONObject().put("autoGenerateQuestions", it)) },
                onFollowUpModeChange = { updateSettingsPatch(JSONObject().put("chatFollowUpMode", it)) },
                onEnterToSendChange = { updateSettingsPatch(JSONObject().put("chatSendOnEnter", it)) },
                onWebSearchChange = { updateSettingsPatch(JSONObject().put("webSearchEnabled", it)) },
                onSearchProviderChange = { updateSettingsPatch(JSONObject().put("activeSearchProviderId", it)) },
                onPaidSearchChange = { updateSettingsPatch(JSONObject().put("allowPaidSearchProviders", it)) },
                onPersonalMemoriesChange = { list ->
                    updateSettingsPatch(JSONObject().put("personalMemories", personalMemoriesToJsonArray(list)))
                },
                videoOpening = { VideoOpeningSettings(store) }
            )
        }
        put(SettingsSection.SUBTITLE) {
            SubtitleSettingsPanel(
                settings = settings,
                aiProviders = aiProviders,
                onTranslationProviderChange = { providerId, model ->
                    updateSettingsPatch(
                        JSONObject()
                            .put("subtitleTranslateProviderId", providerId)
                            .put("subtitleTranslateModel", model)
                    )
                },
                onModelChange = { updateSettingsPatch(JSONObject().put("subtitleTranslateModel", it)) },
                onLanguageChange = { updateSettingsPatch(JSONObject().put("readerBilingualTargetLang", it)) },
                onExportFormatChange = { updateSettingsPatch(JSONObject().put("defaultSubtitleExportFormat", it)) },
                onIncludeDateChange = { updateSettingsPatch(JSONObject().put("includeDateInFilename", it)) },
                onIncludeTimestampChange = { updateSettingsPatch(JSONObject().put("includeTimestampInBody", it)) }
            )
        }
        put(SettingsSection.STORAGE) {
            StorageAccountSettingsPanel(
                settings = settings,
                cacheSize = formatByteCount(cacheBytes),
                clearingCache = clearingCache,
                clearCacheFailed = clearCacheFailed,
                backupBusy = backupBusy,
                backupFeedback = backupFeedback,
                onCacheLimitChange = { updateSettingsPatch(JSONObject().put("videoCacheMaxMb", it)) },
                onHistoryLimitChange = { updateSettingsPatch(JSONObject().put("chatHistoryMaxCount", it)) },
                onClearDerivedCache = {
                    if (clearingCache) return@StorageAccountSettingsPanel
                    clearingCache = true
                    clearCacheFailed = false
                    scope.launch {
                        clearCacheFailed = store.clearDerivedCache().isFailure
                        clearingCache = false
                    }
                },
                onShareRedactedBackup = ::handleShareRedactedBackup,
                onSaveRedactedBackup = ::handleSaveRedactedBackupToSaf,
                onImportBackupJson = {
                    importDocumentLauncher.launch(
                        arrayOf("application/json", "text/plain", "*/*")
                    )
                }
            )
        }
        put(SettingsSection.TRANSFER) {
            TransferSettingsPanel(transfer)
        }
        put(SettingsSection.FEEDBACK) {
            FeedbackSettingsPanel(store.host.storage.feedback, versionName, versionCode)
        }
        put(SettingsSection.ABOUT) {
            AboutSettingsPanel(
                store = store,
                versionName = versionName,
                versionCode = versionCode
            )
        }
    }

    pendingImport?.let { candidate ->
        val summary = candidate.inspection
        val secretLabel = if (summary.includesSecrets) {
            "包含平台密钥（将写入本机加密存储）"
        } else {
            "脱敏配置（保留现有已保存密钥）"
        }
        BiliConfirmDialog(
            title = "导入配置备份？",
            message = "检测到 ${summary.settingsFieldCount} 项设置、${summary.totalProviderCount} 个平台配置（$secretLabel）。确认后将覆盖匹配设置并即时生效。",
            confirmLabel = "确认导入",
            busy = backupBusy,
            onConfirm = {
                val payload = candidate.rawJson
                pendingImport = null
                backupBusy = true
                backupFeedback = null
                scope.launch {
                    var message = "配置已导入并立即生效。"
                    val result = store.importSettingsJson(payload) { skipped ->
                        message = "已跳过本机不支持的 $skipped 个搜索服务，其余兼容配置已导入。"
                    }
                    if (result.isSuccess) {
                        refreshAllState()
                        backupFeedback = message to false
                    } else {
                        backupFeedback = (result.exceptionOrNull()?.message ?: "导入配置失败，请检查文件格式。") to true
                    }
                    backupBusy = false
                }
            },
            onDismiss = { pendingImport = null }
        )
    }
}
