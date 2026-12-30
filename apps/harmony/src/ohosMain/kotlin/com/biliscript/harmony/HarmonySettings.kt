@file:OptIn(androidx.compose.ui.ExperimentalComposeUiApi::class)

package com.biliscript.harmony

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.backhandler.BackHandler
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toComposeImageBitmap
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.internal.OhosAssetReader
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.biliscript.mobile.core.encodeTencentCredentialsJson
import com.biliscript.mobile.core.extractHttpsHost
import com.biliscript.mobile.core.isValidHttpsBaseUrl
import com.biliscript.mobile.settings.*
import com.biliscript.mobile.theme.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import org.jetbrains.skia.Image as SkiaImage

private val defaultExportFormats = listOf(
    BiliSegmentOption("srt", "SRT"),
    BiliSegmentOption("vtt", "VTT"),
    BiliSegmentOption("txt", "TXT")
)

private val fallbackAsrLanguages = listOf(
    Choice("auto", "自动"),
    Choice("zh", "中文"),
    Choice("en", "英文")
)

private val fallbackAsrTypes = listOf(
    Choice("openai-transcriptions", "OpenAI 兼容"),
    Choice("dashscope-paraformer", "阿里云百炼"),
    Choice("tencent-asr", "腾讯云 ASR"),
    Choice("deepseek-asr", "DeepSeek"),
    Choice("bcut-asr", "必剪云端")
)

private fun fallbackCatalog(): HarmonyAiCatalog = HarmonyAiCatalog(
    options = SettingsOptions(
        aiProtocols = listOf(Choice("openai", "OpenAI 兼容")),
        asrLanguages = fallbackAsrLanguages,
        asrTypes = fallbackAsrTypes,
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
    ),
    asrPresets = listOf(
        ProviderItem(
            id = SILICONFLOW_ASR_PRESET_ID,
            name = "硅基流动",
            baseUrl = "https://api.siliconflow.cn/v1",
            presetId = SILICONFLOW_ASR_PRESET_ID,
            type = "openai-transcriptions",
            model = SILICONFLOW_SENSEVOICE_MODEL_ID,
            models = listOf(SILICONFLOW_SENSEVOICE_MODEL_ID, "XingChenAGI/XingChenASR-V3.2"),
            enabled = true,
            requiresKey = true,
            supportsTimestamps = false
        ),
        ProviderItem(
            id = "bcut-asr",
            name = "必剪云端",
            baseUrl = HARMONY_BCUT_ASR_BASE,
            presetId = "bcut-asr",
            type = "bcut-asr",
            model = "bcut-asr",
            enabled = true,
            requiresKey = false,
            supportsTimestamps = true
        ),
        ProviderItem(
            id = "tencent-asr",
            name = "腾讯云 ASR",
            baseUrl = HARMONY_TENCENT_ASR_BASE,
            presetId = "tencent-asr",
            type = "tencent-asr",
            model = "auto",
            models = listOf("auto", "16k_zh", "16k_en"),
            enabled = true,
            requiresKey = true,
            supportsTimestamps = true
        ),
        ProviderItem(
            id = "custom",
            name = "自定义 HTTPS",
            baseUrl = "https://api.openai.com/v1",
            presetId = "custom",
            type = "openai-transcriptions",
            model = "whisper-1",
            enabled = true,
            requiresKey = true,
            supportsTimestamps = true
        )
    )
)

private fun String.displayHost(): String =
    extractHttpsHost(this) ?: removePrefix("https://").removePrefix("http://").substringBefore('/')

@Composable
internal fun HarmonySettingsDialog(
    store: HarmonyModelStore,
    snapshot: HarmonyModelSnapshot,
    asrStore: HarmonyAsrStore?,
    asrSnapshot: HarmonyAsrSnapshot,
    subtitlePrefs: HarmonySubtitlePrefs,
    openMode: VideoOpenMode,
    workerSource: String?,
    initialSection: SettingsSection? = SettingsSection.AI_PROVIDERS,
    onRefresh: () -> Unit,
    onSubtitlePrefsChange: (HarmonySubtitlePrefs) -> Unit,
    onOpenModeChange: (VideoOpenMode) -> Unit,
    onClose: () -> Unit
) {
    var catalog by remember { mutableStateOf<HarmonyAiCatalog?>(null) }
    var catalogError by remember { mutableStateOf<String?>(null) }
    var editingTarget by remember { mutableStateOf<ProviderEditorTarget?>(null) }
    var settingsError by remember { mutableStateOf<String?>(null) }
    val selection = rememberSettingsSelection(initialSection?.wireKey)

    LaunchedEffect(workerSource) {
        if (workerSource.isNullOrBlank()) {
            catalog = fallbackCatalog()
            return@LaunchedEffect
        }
        try {
            catalog = readHarmonyAiCatalog(workerSource)
            catalogError = null
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            catalogError = "无法加载平台预设，已切换为内置预设列表。"
            catalog = fallbackCatalog()
        }
    }

    val currentCatalog = catalog
    val editorTarget = editingTarget
    if (editorTarget != null && currentCatalog != null) {
        when (editorTarget.family) {
            ProviderFamily.AI -> HarmonyProviderEditorDialog(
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
            ProviderFamily.ASR -> if (asrStore != null) {
                HarmonyAsrEditorDialog(
                    asrStore = asrStore,
                    aiSnapshot = snapshot,
                    asrSnapshot = asrSnapshot,
                    catalog = currentCatalog,
                    target = editorTarget,
                    onSaved = {
                        editingTarget = null
                        settingsError = null
                        onRefresh()
                    },
                    onClose = { editingTarget = null }
                )
            } else {
                editingTarget = null
            }
            ProviderFamily.SEARCH -> editingTarget = null
        }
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
            val hostPaths by HarmonyHostBridge.paths.collectAsState()
            val appVersionName = hostPaths?.versionName.orEmpty()
            val appVersionCode = hostPaths?.versionCode ?: 0
            val providerItems = remember(snapshot) { snapshot.providerItems }
            val asrProviderItems = remember(asrSnapshot) { asrSnapshot.providerItems }
            val statuses = remember(providerItems, asrProviderItems, appVersionName) {
                deriveSettingsSectionStatuses(
                    aiProviders = providerItems,
                    asrProviders = asrProviderItems,
                    versionName = appVersionName,
                    enabled = { it.chatAvailable || (it.type != null && it.enabled && (!it.requiresKey || it.hasSavedKey)) }
                )
            }
            val providerActions = remember(store, asrStore, snapshot, asrSnapshot) {
                ProviderActions(
                    providerHost = { it.displayHost() },
                    onToggleEnabled = { family, item, enabled ->
                        when (family) {
                            ProviderFamily.AI -> {
                                if (enabled && item.requiresKey && !item.hasSavedKey) {
                                    editingTarget = ProviderEditorTarget.Existing(ProviderFamily.AI, item.id)
                                } else if (!store.setProviderEnabled(item.id, enabled)) {
                                    settingsError = "无法切换平台状态，请检查配置与密钥。"
                                } else {
                                    settingsError = null
                                    onRefresh()
                                }
                            }
                            ProviderFamily.ASR -> {
                                val targetStore = asrStore
                                if (targetStore == null) {
                                    settingsError = "语音识别存储未就绪。"
                                } else if (enabled && item.requiresKey && !item.hasSavedKey) {
                                    editingTarget = ProviderEditorTarget.Existing(ProviderFamily.ASR, item.id)
                                } else if (!targetStore.setProviderEnabled(item.id, enabled, snapshot)) {
                                    settingsError = "无法切换语音识别平台状态，请检查配置与密钥。"
                                } else {
                                    settingsError = null
                                    onRefresh()
                                }
                            }
                            ProviderFamily.SEARCH -> Unit
                        }
                    },
                    onOpenEditor = { target -> editingTarget = target },
                    onDeleteProvider = { family, item ->
                        val ok = when (family) {
                            ProviderFamily.AI -> store.deleteProvider(item.id)
                            ProviderFamily.ASR -> asrStore?.deleteProvider(item.id, snapshot) == true
                            ProviderFamily.SEARCH -> false
                        }
                        if (ok) {
                            settingsError = null
                            onRefresh()
                        } else {
                            settingsError = "删除平台失败，请重试。"
                        }
                    }
                )
            }

            val scope = rememberCoroutineScope()
            val transfer = remember(store, asrStore, workerSource) {
                workerSource?.takeIf { it.isNotBlank() }?.let { HarmonyTransfer(store, asrStore, it, scope) }
            }
            val entries = remember(asrStore, transfer) {
                harmonySettingsSearch(asrStore != null, transfer != null)
            }
            SettingsDirectory(
                statuses = statuses,
                onBack = onClose,
                searchEntries = entries,
                backHandler = { enabled, action -> BackHandler(enabled, action) },
                selection = selection,
                transferStep = transfer?.step,
                onTransferInactive = { transfer?.cancel() },
                providerEditor = editingTarget,
                sectionSubtitles = mapOf(
                    SettingsSection.AI_PROVIDERS to "OpenAI 兼容 · 模型列表与连接测试",
                    SettingsSection.SUBTITLE_RECOGNITION to "语音转写与听写共用 · 平台与语种",
                    SettingsSection.SUBTITLE to "SRT / VTT / TXT · 日期与时间戳",
                    SettingsSection.OVERVIEW_CHAT to "系统分享打开方式 · 参考评论",
                    SettingsSection.APPEARANCE to "主题 · 阅读字体 · 朗读",
                    SettingsSection.STORAGE to "分享或保存脱敏配置",
                    SettingsSection.ABOUT to "版本 · 许可与第三方声明"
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
                if (asrStore != null) {
                    put(SettingsSection.SUBTITLE_RECOGNITION) {
                        val asrLanguages = remember(currentCatalog) {
                            currentCatalog?.options?.asrLanguages?.takeIf { it.isNotEmpty() } ?: fallbackAsrLanguages
                        }
                        Column(verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.section)) {
                            if (currentCatalog == null) {
                                Box(
                                    modifier = Modifier.fillMaxWidth().padding(vertical = BiliScriptSpacing.group),
                                    contentAlignment = Alignment.Center
                                ) {
                                    CircularProgressIndicator()
                                }
                            } else {
                                SubtitleRecognitionSettingsPanel(
                                    settings = MobileSettings(
                                        activeAsrProviderId = asrSnapshot.activeProviderId,
                                        asrLanguage = asrSnapshot.language,
                                        asrSiliconFlowPaidConfirmed = asrSnapshot.siliconFlowPaidConfirmed,
                                        options = currentCatalog.options.copy(asrLanguages = asrLanguages)
                                    ),
                                    asrProviders = asrProviderItems,
                                    asrPresets = currentCatalog.editableAsrPresets,
                                    providerActions = providerActions,
                                    selectedProviderId = asrSnapshot.activeProviderId,
                                    uploadNotice = asrSnapshot.uploadNotice,
                                    onProviderChange = { nextId ->
                                        if (asrStore.setActiveProvider(nextId, snapshot)) {
                                            settingsError = null
                                            onRefresh()
                                        }
                                    },
                                    onLanguageChange = { nextLang ->
                                        if (asrStore.setLanguage(nextLang)) {
                                            settingsError = null
                                            onRefresh()
                                        }
                                    }
                                )
                            }
                            if (asrSnapshot.requiresBillingConfirm) {
                                HarmonyAsrBillingConfirmCard(
                                    snapshot = asrSnapshot,
                                    onConfirmSiliconFlowPaid = {
                                        asrStore.setSiliconFlowPaidConfirmed(true)
                                        onRefresh()
                                    }
                                )
                            }
                            settingsError?.let {
                                Text(it, style = MaterialTheme.typography.bodySmall, color = BiliScriptTheme.colors.danger)
                            }
                        }
                    }
                }
                put(SettingsSection.APPEARANCE) {
                    Column(verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.section)) {
                        HarmonyAppearancePanel(store)
                        LocalHarmonySpeech.current?.let { HarmonySpeechSettings(it) }
                    }
                }
                if (transfer != null) {
                    put(SettingsSection.TRANSFER) { HarmonyTransferPanel(transfer, onRefresh) }
                    put(SettingsSection.STORAGE) { HarmonyBackupPanel(store, asrStore, checkNotNull(workerSource)) }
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
                        SettingsGroupCard(title = "视频概览与问答") {
                            SettingsToggleRow(
                                title = "参考评论",
                                subtitle = "从置顶评论、热评及回复、最新评论中补充勘误",
                                checked = snapshot.includeComments,
                                onCheckedChange = {
                                    store.setIncludeComments(it)
                                    onRefresh()
                                },
                                testTag = "settings_overview_comments_toggle",
                                searchKey = "overview.includeComments"
                            )
                        }
                        PersonalMemorySettingsCard(
                            items = snapshot.personalMemories,
                            onSave = { items ->
                                store.setPersonalMemories(items)
                                onRefresh()
                            }
                        )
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
                put(SettingsSection.ABOUT) {
                    HarmonyAboutPanel(versionName = appVersionName, versionCode = appVersionCode)
                }
            }
        }
    }
}

@Composable
private fun HarmonyAboutPanel(versionName: String, versionCode: Int) {
    val scope = rememberCoroutineScope()
    var about by remember { mutableStateOf(AboutInfoModel(tagline = "HarmonyOS 视频伴读工作台")) }
    var logo by remember { mutableStateOf<androidx.compose.ui.graphics.ImageBitmap?>(null) }
    var linkError by remember { mutableStateOf<String?>(null) }
    var showNotices by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        val loaded = withContext(Dispatchers.Default) {
            val aboutResult = runCatching {
                Json { ignoreUnknownKeys = true }.decodeFromString<AboutInfoModel>(
                    OhosAssetReader.read("about.json").decodeToString()
                )
            }
            val logoBitmap = runCatching {
                SkiaImage.makeFromEncoded(OhosAssetReader.read("logo.png")).toComposeImageBitmap()
            }.getOrNull()
            aboutResult to logoBitmap
        }
        loaded.first.onSuccess { about = it }
            .onFailure { linkError = "无法读取关于信息，请重新安装完整版本。" }
        logo = loaded.second
    }
    val versionLabel = when {
        versionName.isBlank() -> "未知"
        versionCode > 0 -> "$versionName ($versionCode)"
        else -> versionName
    }
    AboutSettings(
        appName = about.appName,
        tagline = about.tagline.orEmpty(),
        versionName = versionLabel,
        info = remember(about) { about.details() },
        onCopyVersion = {
            scope.launch {
                val res = HarmonyHostBridge.copyText("${about.appName} v$versionLabel · HarmonyOS")
                linkError = if (res.ok) null else "无法复制版本信息，请稍后重试。"
            }
            true
        },
        onOpenUrl = { url ->
            scope.launch {
                val res = HarmonyHostBridge.openUrl(url)
                linkError = if (res.ok) null else res.error ?: "无法打开此链接，请检查系统浏览器。"
            }
        },
        appIcon = {
            val currentLogo = logo
            if (currentLogo != null) {
                Image(
                    bitmap = currentLogo,
                    contentDescription = null,
                    modifier = Modifier.size(64.dp).background(Color.White, MaterialTheme.shapes.large).padding(2.dp)
                )
            }
        },
        linkError = linkError,
        onReadThirdPartyNotices = { showNotices = true }
    )
    if (showNotices) {
        HarmonyThirdPartyNoticesDialog { showNotices = false }
    }
}

@Composable
private fun HarmonyThirdPartyNoticesDialog(onDismiss: () -> Unit) {
    var sections by remember { mutableStateOf(listOf("正在读取第三方声明…")) }
    LaunchedEffect(Unit) {
        sections = withContext(Dispatchers.Default) {
            runCatching {
                OhosAssetReader.read("third-party-notices.txt").decodeToString()
                    .lineSequence().chunked(20).map { it.joinToString("\n") }.toList()
                    .ifEmpty { listOf("第三方声明内容为空，请重新安装完整版本。") }
            }.getOrElse {
                listOf("无法读取随安装包提供的第三方声明，请重新安装完整版本。")
            }
        }
    }
    val colors = BiliScriptTheme.colors
    AlertDialog(
        onDismissRequest = onDismiss,
        shape = colors.dialogShape,
        containerColor = colors.elevated,
        titleContentColor = colors.textPrimary,
        textContentColor = colors.textSecondary,
        title = { Text("第三方声明", style = BiliScriptTheme.typography.dialogTitle) },
        text = {
            BiliLazyColumn(
                modifier = Modifier.fillMaxWidth().heightIn(max = 480.dp).testTag("settings_text_preview"),
                compact = true,
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
            ) {
                items(sections) {
                    SelectionContainer { Text(it, style = MaterialTheme.typography.bodySmall) }
                }
            }
        },
        confirmButton = {
            BiliSecondaryButton("关闭", onDismiss, Modifier.testTag("settings_text_close"))
        }
    )
}

@Composable
private fun HarmonyAsrBillingConfirmCard(
    snapshot: HarmonyAsrSnapshot,
    onConfirmSiliconFlowPaid: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    SettingsGroupCard(title = "按量计费确认") {
        Column(
            modifier = Modifier.fillMaxWidth().testTag("settings_asr_billing_confirm"),
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
        ) {
            BiliStatusDot(
                label = if (snapshot.automaticSelection) "请先在默认语音转写平台中指定硅基流动" else "需确认按量计费后才能转写",
                tone = BiliStatusTone.WARN
            )
            Text(
                text = snapshot.billingNotice,
                style = MaterialTheme.typography.bodySmall,
                color = colors.textSecondary,
                modifier = Modifier.testTag("settings_asr_billing")
            )
            if (!snapshot.automaticSelection) BiliSecondaryButton(
                text = "确认使用硅基流动按量计费",
                onClick = onConfirmSiliconFlowPaid,
                modifier = Modifier.fillMaxWidth().testTag("settings_asr_confirm_siliconflow_paid")
            )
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
                modifier = Modifier.testTag("settings_subtitle_export_format_segment").settingsSearchAnchor("subtitle.exportFormat")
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
                testTag = "settings_subtitle_include_date",
                searchKey = "subtitle.exportIncludeDate"
            )
            SettingsDivider()
            SettingsToggleRow(
                title = "纯文本字幕保留时间戳",
                checked = prefs.includeTimestampInBody,
                onCheckedChange = { onChange(prefs.copy(includeTimestampInBody = it)) },
                testTag = "settings_subtitle_include_timestamp",
                searchKey = "subtitle.includeTimestamp"
            )
        }
    }
}

@Composable
private fun HarmonyAsrEditorDialog(
    asrStore: HarmonyAsrStore,
    aiSnapshot: HarmonyModelSnapshot,
    asrSnapshot: HarmonyAsrSnapshot,
    catalog: HarmonyAiCatalog,
    target: ProviderEditorTarget,
    onSaved: () -> Unit,
    onClose: () -> Unit
) {
    val scope = rememberCoroutineScope()
    val focus = LocalFocusManager.current
    val keyboard = LocalSoftwareKeyboardController.current
    val presets = remember(catalog) { catalog.editableAsrPresets }
    val existingIds = remember(asrSnapshot) { asrSnapshot.items.mapTo(mutableSetOf()) { it.id } }
    val existing = remember(asrSnapshot, target) {
        when (target) {
            is ProviderEditorTarget.Existing -> asrSnapshot.items.firstOrNull { it.id == target.providerId }
            is ProviderEditorTarget.New -> null
        }
    }
    var seed by remember(target, existing) {
        val draft = existing?.toForm() ?: run {
            val presetId = (target as? ProviderEditorTarget.New)?.presetId ?: presets.firstOrNull()?.id ?: "custom"
            val preset = presets.firstOrNull { it.id == presetId }
            newProviderForm(ProviderFamily.ASR, preset, existingIds).let { base ->
                if (presetId == "custom" && base.model.isBlank()) base.copy(model = "whisper-1") else base
            }
        }
        mutableStateOf(draft)
    }
    var form by remember(seed) { mutableStateOf(seed) }
    var language by remember(asrSnapshot.language) { mutableStateOf(asrSnapshot.language) }

    val isTencent = form.type == "tencent-asr"
    val isDeepSeek = form.type == "deepseek-asr"
    val isBcut = form.type == "bcut-asr"
    val reservedConflict = form.id.trim() == "deepseek-asr" && !isDeepSeek
    val deepSeekReady = remember(aiSnapshot) { aiSnapshot.items.any(::isHarmonyOfficialDeepSeekAi) }

    val changedAddress = existing != null && (
        seed.baseUrl.trimEnd('/') != form.baseUrl.trim().trimEnd('/') ||
            seed.type != form.type ||
            seed.presetId != form.presetId
        )
    val apiKeyState = remember(target, form.baseUrl, form.type, form.presetId) { TextFieldState() }
    val secretIdState = remember(target, form.baseUrl, form.type, form.presetId) { TextFieldState() }
    val secretKeyState = remember(target, form.baseUrl, form.type, form.presetId) { TextFieldState() }
    val appIdState = remember(target, form.baseUrl, form.type, form.presetId) { TextFieldState() }
    var clearSavedKey by remember(target, form.baseUrl, form.type, form.presetId) { mutableStateOf(false) }

    val hasKey = existing?.hasSavedKey == true
    val mayReuseKey = hasKey && !changedAddress && !clearSavedKey && !reservedConflict
    val secretInput = if (isTencent) {
        encodeTencentCredentialsJson(
            secretId = secretIdState.text.toString(),
            secretKey = secretKeyState.text.toString(),
            appId = appIdState.text.toString()
        )
    } else {
        apiKeyState.text.toString().trim()
    }
    val keyProvided = if (isTencent) {
        secretIdState.text.toString().trim().isNotEmpty() && secretKeyState.text.toString().trim().isNotEmpty()
    } else {
        secretInput.isNotEmpty()
    }

    val endpointError = when {
        isBcut -> null
        !isValidHttpsBaseUrl(form.baseUrl.trim(), requireLowercaseScheme = true) -> "请输入不含凭据和查询参数的 HTTPS 地址。"
        isTencent && form.baseUrl.trim().trimEnd('/') != HARMONY_TENCENT_ASR_BASE -> "腾讯云签名仅支持官方语音识别地址。"
        isDeepSeek && form.baseUrl.trim().trimEnd('/') != HARMONY_DEEPSEEK_ASR_BASE -> "仅支持官方 DeepSeek 语音识别地址。"
        else -> null
    }
    val idError = when {
        form.id.isBlank() -> "请填写平台标识。"
        form.id.any { it.isWhitespace() || it.isISOControl() } -> "平台标识不能包含空白或控制字符。"
        reservedConflict -> "此标识仅适用于 DeepSeek 语音识别，请填写其他标识。"
        existing == null && form.id.trim() in existingIds -> "平台标识重复，请修改后重试。"
        else -> null
    }
    val modelMissing = !isBcut && !isDeepSeek && form.model.isBlank()
    val keyReady = when {
        isBcut -> true
        isDeepSeek -> deepSeekReady || !form.enabled
        !form.requiresKey -> true
        !form.enabled -> true
        else -> keyProvided || mayReuseKey
    }

    var saving by remember { mutableStateOf(false) }
    var saveError by remember { mutableStateOf<String?>(null) }
    var confirmClearKey by remember { mutableStateOf(false) }

    val dirty = form != seed || keyProvided || clearSavedKey || language != asrSnapshot.language
    val canSave = !saving && endpointError == null && idError == null && (!form.enabled || !modelMissing) && keyReady

    fun finishEditing() {
        focus.clearFocus()
        keyboard?.hide()
    }

    fun performSave() {
        if (!canSave) return
        finishEditing()
        saving = true
        saveError = null
        val input = HarmonyAsrInput(
            id = form.id.trim(),
            name = form.name.trim(),
            presetId = form.presetId,
            type = form.type.ifBlank { "openai-transcriptions" },
            baseUrl = when {
                isBcut -> HARMONY_BCUT_ASR_BASE
                isDeepSeek -> HARMONY_DEEPSEEK_ASR_BASE
                else -> form.baseUrl.trim()
            },
            model = form.model.trim(),
            models = form.models,
            enabled = if (clearSavedKey && form.requiresKey) false else form.enabled,
            requiresKey = if (isBcut) false else form.requiresKey,
            supportsTimestamps = form.supportsTimestamps,
            replacementKey = if (clearSavedKey) "" else secretInput,
            clearSavedKey = clearSavedKey
        )
        // 保存配置仅写入本地数据库和 AssetStoreKit，绝不发起音频上传或识别请求。
        val ok = asrStore.saveProvider(input, editingId = existing?.id, aiSnapshot = aiSnapshot)
        if (ok) {
            asrStore.setLanguage(language)
            saving = false
            onSaved()
        } else {
            saving = false
            saveError = "无法保存该语音识别平台，请检查地址、模型和凭据。"
        }
    }

    val filteredOptions = remember(catalog, presets) {
        val asrLanguages = catalog.options.asrLanguages.takeIf { it.isNotEmpty() } ?: fallbackAsrLanguages
        val asrTypes = catalog.options.asrTypes.filter { it.value != "custom-streaming" }
            .takeIf { it.isNotEmpty() } ?: fallbackAsrTypes
        catalog.options.copy(asrLanguages = asrLanguages, asrTypes = asrTypes)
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
                options = filteredOptions,
                family = ProviderFamily.ASR,
                presets = presets,
                draft = form,
                initialDraft = seed,
                status = ProviderEditorStatus(
                    loading = false,
                    loadError = null,
                    isEditing = existing != null,
                    isDirty = dirty,
                    hasSavedKey = if (isDeepSeek) deepSeekReady else mayReuseKey,
                    isTencent = isTencent,
                    baseUrlError = endpointError.takeIf { form.baseUrl.isNotBlank() },
                    baseUrlChangedWithSavedKey = changedAddress && hasKey,
                    idError = idError,
                    modelMissing = modelMissing,
                    testing = false,
                    testPassed = false,
                    testFailure = null,
                    canTest = false,
                    fetchingModels = false,
                    remoteModelsFailure = null,
                    saving = saving,
                    saveError = saveError,
                    canSave = canSave
                ),
                remoteModels = emptyList(),
                providerHost = { it.displayHost() },
                onDraftChange = { next ->
                    if (!saving) {
                        saveError = null
                        form = next
                    }
                },
                onSelectPresetForCreate = { preset ->
                    saveError = null
                    val fresh = newProviderForm(ProviderFamily.ASR, preset, existingIds).let {
                        if (preset.id == "custom" && it.model.isBlank()) it.copy(model = "whisper-1") else it
                    }
                    seed = fresh
                    form = fresh
                },
                onTestConnection = {},
                onFetchRemoteModels = {},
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
                extraFields = {
                    SettingsGroupCard(title = "识别语种") {
                        SettingsSegmentedField(
                            title = "语音识别语种",
                            selected = language,
                            onSelect = { language = it },
                            options = filteredOptions.asrLanguages.map { BiliSegmentOption(it.value, it.label) },
                            enabled = !saving,
                            testTag = "editor_asr_language_segment"
                        )
                    }
                    if (existing != null) {
                        ModelDeleteButton(existing.name.ifBlank { existing.id }, !saving) {
                            if (asrStore.deleteProvider(existing.id, aiSnapshot)) onSaved()
                            else saveError = "删除语音识别平台失败，请重试。"
                        }
                    }
                },
                credentials = {
                    val editable = !saving && !clearSavedKey
                    if (hasKey && !changedAddress) {
                        BiliStatusDot(
                            label = if (clearSavedKey) "保存后将清除已保存密钥" else "已保存凭据",
                            tone = if (clearSavedKey) BiliStatusTone.WARN else BiliStatusTone.SUCCESS
                        )
                        Spacer(Modifier.height(BiliScriptSpacing.related))
                    }
                    if (isTencent) {
                        SettingsSecretField(
                            label = "SecretId",
                            state = secretIdState,
                            enabled = editable,
                            monospace = true,
                            placeholder = if (mayReuseKey) "留空保留原凭据" else "输入腾讯云 SecretId",
                            fieldTestTag = "asr_tencent_secret_id"
                        )
                        Spacer(Modifier.height(BiliScriptSpacing.related))
                        SettingsSecretField(
                            label = "SecretKey",
                            state = secretKeyState,
                            enabled = editable,
                            monospace = true,
                            placeholder = if (mayReuseKey) "留空保留原凭据" else "输入腾讯云 SecretKey",
                            fieldTestTag = "asr_tencent_secret_key"
                        )
                        Spacer(Modifier.height(BiliScriptSpacing.related))
                        SettingsSecretField(
                            label = "AppID（可选）",
                            state = appIdState,
                            enabled = editable,
                            monospace = true,
                            placeholder = "实时识别时填写，批量转写可留空",
                            fieldTestTag = "asr_tencent_app_id"
                        )
                    } else {
                        SettingsSecretField(
                            label = if (form.requiresKey) "API Key" else "API Key（可选）",
                            state = apiKeyState,
                            enabled = editable,
                            monospace = true,
                            placeholder = if (mayReuseKey) "留空保留原密钥" else "输入 API Key",
                            supportingText = "服务地址或接口类型已修改，请重新填写密钥，旧密钥不会发往新地址。".takeIf {
                                changedAddress && hasKey
                            },
                            fieldTestTag = "asr_api_key"
                        )
                    }
                    if (hasKey && !changedAddress) {
                        SettingsDivider()
                        SettingsToggleRow(
                            title = "清除已保存密钥",
                            checked = clearSavedKey,
                            onCheckedChange = { clear ->
                                clearSavedKey = clear
                                if (clear) {
                                    apiKeyState.edit { replace(0, length, "") }
                                    secretIdState.edit { replace(0, length, "") }
                                    secretKeyState.edit { replace(0, length, "") }
                                    appIdState.edit { replace(0, length, "") }
                                }
                            },
                            enabled = !saving,
                            testTag = "asr_clear_saved_key"
                        )
                    }
                }
            )
        }
    }

    if (confirmClearKey && existing != null) {
        BiliConfirmDialog(
            title = "清除已保存密钥？",
            message = "清除后将停用 ${existing.name.ifBlank { existing.id }}，不再用于语音转写和听写。",
            confirmLabel = "清除并保存",
            destructive = true,
            confirmModifier = Modifier.testTag("asr_confirm_clear_key"),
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
