package com.biliscript.android.ui.settings

import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.AutoAwesome
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.Forum
import androidx.compose.material.icons.outlined.GraphicEq
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.Palette
import androidx.compose.material.icons.outlined.QrCodeScanner
import androidx.compose.material.icons.outlined.Storage
import androidx.compose.material.icons.outlined.Subtitles
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.biliscript.android.export.ArtifactExporter
import com.biliscript.android.export.BackupInspection
import com.biliscript.android.export.CONFIG_BACKUP_MIME_TYPE
import com.biliscript.android.export.ConfigBackupExporter
import com.biliscript.android.model.ProviderFamily
import com.biliscript.android.model.ProviderItem
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.navigation.SettingsRoute
import com.biliscript.android.ui.theme.biliVerticalScroll
import com.biliscript.android.ui.theme.BiliConfirmDialog
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliSubpageScaffold
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject

private val MASTER_DETAIL_BREAKPOINT = 600.dp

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
    onOpenAuthLogin: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val scope = rememberCoroutineScope()

    val settings by store.settings.collectAsState()
    val cacheBytes by store.cacheBytes.collectAsState()
    val versionName = remember(context) { resolveAppVersionName(context) }
    val versionCode = remember(context) { resolveAppVersionCode(context) }

    var activeSectionWire by rememberSaveable(route.initialGroup) {
        mutableStateOf(SettingsSection.fromWireOrNull(route.initialGroup)?.wireKey)
    }
    val activeSection = SettingsSection.fromWireOrNull(activeSectionWire)

    var aiProviders by remember { mutableStateOf<List<ProviderItem>>(emptyList()) }
    var asrProviders by remember { mutableStateOf<List<ProviderItem>>(emptyList()) }
    var searchProviders by remember { mutableStateOf<List<ProviderItem>>(emptyList()) }
    var aiPresets by remember { mutableStateOf<List<ProviderItem>>(emptyList()) }
    var asrPresets by remember { mutableStateOf<List<ProviderItem>>(emptyList()) }
    var searchPresets by remember { mutableStateOf<List<ProviderItem>>(emptyList()) }

    var clearingCache by remember { mutableStateOf(false) }
    var backupBusy by remember { mutableStateOf(false) }
    var backupFeedback by remember { mutableStateOf<Pair<String, Boolean>?>(null) }
    var pendingImport by remember { mutableStateOf<PendingBackupImport?>(null) }
    var pendingSafExportJson by remember { mutableStateOf<String?>(null) }

    val statuses = remember(
        settings,
        aiProviders,
        asrProviders,
        searchProviders,
        versionName
    ) {
        deriveSettingsSectionStatuses(
            settings = settings,
            aiProviders = aiProviders,
            asrProviders = asrProviders,
            searchProviders = searchProviders,
            versionName = versionName
        )
    }

    suspend fun refreshAllState() {
        store.refreshSettings()
        store.refreshCacheBytes()
        store.listProviders(ProviderFamily.AI).onSuccess { aiProviders = it }
        store.listProviders(ProviderFamily.ASR).onSuccess { asrProviders = it }
        store.listProviders(ProviderFamily.SEARCH).onSuccess { searchProviders = it }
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
            store.updateSettings(patch)
        }
    }

    fun ensureProviderModelAndUpdate(
        providerId: String,
        modelId: String,
        patch: JSONObject
    ) {
        scope.launch {
            val target = aiProviders.firstOrNull { it.id == providerId }
            if (target != null && modelId.isNotBlank() && modelId !in target.models) {
                val updated = aiProviders.map { item ->
                    if (item.id == providerId) {
                        item.copy(models = item.models + modelId).toInput(apiKey = null)
                    } else {
                        item.toInput(apiKey = null)
                    }
                }
                store.saveProviders(ProviderFamily.AI, updated).onSuccess { saved ->
                    aiProviders = saved
                }
            }
            store.updateSettings(patch)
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

    val detailPane: @Composable (
        section: SettingsSection,
        paneModifier: Modifier,
        topOverlayPadding: Dp,
        isActive: Boolean,
        onScrolledChange: ((Boolean) -> Unit)?
    ) -> Unit = { section, paneModifier, topOverlayPadding, isActive, onScrolledChange ->
        val scrollState = rememberScrollState()
        val isDetailScrolled by remember(scrollState) {
            derivedStateOf { scrollState.value > 0 }
        }
        LaunchedEffect(section) {
            scrollState.scrollTo(0)
        }
        LaunchedEffect(section, isActive, isDetailScrolled) {
            if (isActive) {
                onScrolledChange?.invoke(isDetailScrolled)
            }
        }
        Column(
            modifier = paneModifier
                .fillMaxHeight()
                .biliVerticalScroll(scrollState)
                .navigationBarsPadding()
                .padding(
                    start = BiliScriptTheme.pageGutter,
                    end = BiliScriptTheme.pageGutter,
                    top = topOverlayPadding + BiliScriptSpacing.group,
                    bottom = BiliScriptSpacing.group
                )
                .testTag("settings_detail_pane")
        ) {
            when (section) {
                SettingsSection.AI_PROVIDERS -> AiProvidersSettingsPanel(
                    settings = settings,
                    aiProviders = aiProviders,
                    aiPresets = aiPresets,
                    onUpdateSettings = store::updateSettings,
                    onSelectDefaultChatModel = { providerId, modelId ->
                        ensureProviderModelAndUpdate(
                            providerId = providerId,
                            modelId = modelId,
                            patch = JSONObject()
                                .put("defaultModel", providerId)
                                .put("defaultAiModel", modelId)
                        )
                    },
                    onToggleProviderEnabled = ::toggleProviderEnabled,
                    onEditProvider = { family, id -> onOpenProviderEditor(family.wireValue, id) },
                    onAddProviderFromPreset = { family, presetId ->
                        onOpenProviderEditor(family.wireValue, "$PRESET_ROUTE_PREFIX$presetId")
                    },
                    onDeleteProvider = ::deleteProvider
                )
                SettingsSection.VOICE_SEARCH -> VoiceSearchSettingsPanel(
                    settings = settings,
                    asrProviders = asrProviders,
                    asrPresets = asrPresets,
                    searchProviders = searchProviders,
                    searchPresets = searchPresets,
                    onUpdateSettings = ::updateSettingsPatch,
                    onToggleProviderEnabled = ::toggleProviderEnabled,
                    onEditProvider = { family, id -> onOpenProviderEditor(family.wireValue, id) },
                    onAddProviderFromPreset = { family, presetId ->
                        onOpenProviderEditor(family.wireValue, "$PRESET_ROUTE_PREFIX$presetId")
                    },
                    onDeleteProvider = ::deleteProvider
                )
                SettingsSection.APPEARANCE -> AppearanceSettingsPanel(
                    settings = settings,
                    onUpdateSettings = ::updateSettingsPatch
                )
                SettingsSection.OVERVIEW_CHAT -> OverviewChatSettingsPanel(
                    settings = settings,
                    onUpdateSettings = store::updateSettings
                )
                SettingsSection.SUBTITLE -> SubtitleSettingsPanel(
                    settings = settings,
                    aiProviders = aiProviders,
                    onUpdateSettings = store::updateSettings,
                    onSelectTranslateModel = { providerId, modelId ->
                        ensureProviderModelAndUpdate(
                            providerId = providerId,
                            modelId = modelId,
                            patch = JSONObject()
                                .put("subtitleTranslateProviderId", providerId)
                                .put("subtitleTranslateModel", modelId)
                        )
                    }
                )
                SettingsSection.NOTES -> NotesSettingsPanel(
                    settings = settings,
                    onUpdateSettings = store::updateSettings
                )
                SettingsSection.STORAGE -> StorageAccountSettingsPanel(
                    store = store,
                    settings = settings,
                    cacheBytes = cacheBytes,
                    clearingCache = clearingCache,
                    backupBusy = backupBusy,
                    backupFeedback = backupFeedback,
                    onUpdateSettings = ::updateSettingsPatch,
                    onClearDerivedCache = {
                        if (clearingCache) return@StorageAccountSettingsPanel
                        clearingCache = true
                        scope.launch {
                            store.clearDerivedCache()
                            clearingCache = false
                        }
                    },
                    onShareRedactedBackup = ::handleShareRedactedBackup,
                    onSaveRedactedBackupToSaf = ::handleSaveRedactedBackupToSaf,
                    onImportBackupJson = {
                        importDocumentLauncher.launch(
                            arrayOf("application/json", "text/plain", "*/*")
                        )
                    },
                    onOpenAuthLogin = onOpenAuthLogin
                )
                SettingsSection.TRANSFER -> if (activeSection == section) {
                    TransferSettingsPanel(store, onImported = { scope.launch { refreshAllState() } })
                }
                SettingsSection.ABOUT -> AboutSettingsPanel(
                    store = store,
                    versionName = versionName,
                    versionCode = versionCode
                )
            }
        }
    }

    Surface(
        modifier = Modifier
            .fillMaxSize()
            .testTag("settings_screen"),
        color = colors.canvas
    ) {
        BoxWithConstraints(modifier = Modifier.fillMaxSize()) {
            val isWide = maxWidth >= MASTER_DETAIL_BREAKPOINT
            val effectiveWideSection = activeSection ?: SettingsSection.AI_PROVIDERS
            val rootScrollState = rememberScrollState()
            val rootIsScrolled by remember(rootScrollState) {
                derivedStateOf { rootScrollState.value > 0 }
            }
            var scrolledDetailSection by remember { mutableStateOf<SettingsSection?>(null) }
            val activePaneScrolled = if (activeSection == null) {
                rootIsScrolled
            } else {
                scrolledDetailSection == activeSection
            }

            LaunchedEffect(isWide, activeSection) {
                if (isWide || activeSection == null || scrolledDetailSection != activeSection) {
                    scrolledDetailSection = null
                }
            }

            val backToOverview = !isWide && activeSection != null && !route.fromOnboarding
            BackHandler(enabled = backToOverview) {
                activeSectionWire = null
            }

            if (isWide) {
                Column(modifier = Modifier.fillMaxSize()) {
                    SettingsTopBar(
                        title = "设置",
                        onBack = onBack,
                        backTestTag = "settings_back_button"
                    )
                    Row(
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxWidth()
                    ) {
                        SettingsMasterRail(
                            selected = effectiveWideSection,
                            onSelect = { activeSectionWire = it.wireKey },
                            modifier = Modifier
                                .width(240.dp)
                                .fillMaxHeight()
                                .testTag("settings_master_pane")
                        )
                        VerticalDivider(color = colors.border, thickness = 1.dp)
                        detailPane(effectiveWideSection, Modifier.weight(1f), 0.dp, false, null)
                    }
                }
            } else {
                BiliSubpageScaffold(
                    title = activeSection?.title ?: "设置",
                    isScrolled = activePaneScrolled,
                    onBack = {
                        if (backToOverview) {
                            activeSectionWire = null
                        } else {
                            onBack()
                        }
                    },
                    backButtonTestTag = "settings_back_button"
                ) { topOverlayPadding ->
                    AnimatedContent(
                        targetState = activeSection,
                        transitionSpec = {
                            val enterDuration = 200
                            val exitDuration = 180
                            if (targetState != null && initialState == null) {
                                (slideInHorizontally(animationSpec = tween(enterDuration)) { fullWidth -> fullWidth / 6 } +
                                    fadeIn(animationSpec = tween(enterDuration))) togetherWith
                                    (slideOutHorizontally(animationSpec = tween(exitDuration)) { fullWidth -> -fullWidth / 12 } +
                                        fadeOut(animationSpec = tween(150)))
                            } else if (targetState == null && initialState != null) {
                                (slideInHorizontally(animationSpec = tween(enterDuration)) { fullWidth -> -fullWidth / 6 } +
                                    fadeIn(animationSpec = tween(enterDuration))) togetherWith
                                    (slideOutHorizontally(animationSpec = tween(exitDuration)) { fullWidth -> fullWidth / 12 } +
                                        fadeOut(animationSpec = tween(150)))
                            } else {
                                fadeIn(animationSpec = tween(180)) togetherWith fadeOut(animationSpec = tween(150))
                            }
                        },
                        modifier = Modifier.fillMaxSize(),
                        label = "settings_compact_navigation"
                    ) { targetSection ->
                        if (targetSection == null) {
                            SettingsRootView(
                                statuses = statuses,
                                scrollState = rootScrollState,
                                topOverlayPadding = topOverlayPadding,
                                onOpenSection = { section -> activeSectionWire = section.wireKey }
                            )
                        } else {
                            detailPane(
                                targetSection,
                                Modifier.fillMaxSize(),
                                topOverlayPadding,
                                targetSection == activeSection
                            ) { scrolled ->
                                if (scrolled) {
                                    scrolledDetailSection = targetSection
                                } else if (scrolledDetailSection == targetSection) {
                                    scrolledDetailSection = null
                                }
                            }
                        }
                    }
                }
            }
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
            message = "检测到 ${summary.settingsFieldCount} 项设置、${summary.totalProviderCount} 个 HTTPS 平台配置、${summary.slashSkillCount} 条斜杠技能（$secretLabel）。确认后将覆盖匹配设置并即时生效。",
            confirmLabel = "确认导入",
            busy = backupBusy,
            onConfirm = {
                val payload = candidate.rawJson
                pendingImport = null
                backupBusy = true
                backupFeedback = null
                scope.launch {
                    val result = store.importSettingsJson(payload)
                    if (result.isSuccess) {
                        refreshAllState()
                        backupFeedback = "配置已导入并立即生效。" to false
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

private fun settingsSectionIcon(section: SettingsSection): ImageVector = when (section) {
    SettingsSection.AI_PROVIDERS -> Icons.Outlined.AutoAwesome
    SettingsSection.VOICE_SEARCH -> Icons.Outlined.GraphicEq
    SettingsSection.APPEARANCE -> Icons.Outlined.Palette
    SettingsSection.OVERVIEW_CHAT -> Icons.Outlined.Forum
    SettingsSection.SUBTITLE -> Icons.Outlined.Subtitles
    SettingsSection.NOTES -> Icons.Outlined.Description
    SettingsSection.STORAGE -> Icons.Outlined.Storage
    SettingsSection.TRANSFER -> Icons.Outlined.QrCodeScanner
    SettingsSection.ABOUT -> Icons.Outlined.Info
}

@Composable
private fun SettingsRootView(
    statuses: SettingsSectionStatuses,
    scrollState: ScrollState,
    topOverlayPadding: Dp,
    onOpenSection: (SettingsSection) -> Unit,
    modifier: Modifier = Modifier
) {
    Column(
        modifier = modifier
            .fillMaxSize()
            .biliVerticalScroll(scrollState)
            .navigationBarsPadding()
            .padding(
                start = BiliScriptTheme.pageGutter,
                end = BiliScriptTheme.pageGutter,
                top = topOverlayPadding + BiliScriptSpacing.group,
                bottom = BiliScriptSpacing.group
            )
            .testTag("settings_root_view"),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.section)
    ) {
        SettingsCategory.entries.forEach { category ->
            val sections = remember(category) { SettingsSection.forCategory(category) }
            SettingsGroupCard(
                title = category.title,
                contentPadding = PaddingValues(0.dp)
            ) {
                sections.forEachIndexed { index, section ->
                    if (index > 0) {
                        SettingsRowDivider()
                    }
                    SettingsEntryRow(
                        icon = settingsSectionIcon(section),
                        title = section.title,
                        subtitle = section.subtitle,
                        statusText = statuses.forSection(section),
                        onClick = { onOpenSection(section) },
                        testTag = "settings_entry_${section.wireKey}"
                    )
                }
            }
        }
    }
}

@Composable
private fun SettingsMasterRail(
    selected: SettingsSection,
    onSelect: (SettingsSection) -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    Column(
        modifier = modifier
            .background(colors.card)
            .biliVerticalScroll()
            .navigationBarsPadding()
            .padding(BiliScriptSpacing.item),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.group)
    ) {
        SettingsCategory.entries.forEach { category ->
            Column(verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)) {
                Text(
                    text = category.title,
                    style = MaterialTheme.typography.labelMedium,
                    color = colors.textFaint,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(
                        horizontal = BiliScriptSpacing.item,
                        vertical = BiliScriptSpacing.detail
                    )
                )
                val sections = remember(category) { SettingsSection.forCategory(category) }
                sections.forEach { section ->
                    val isSelected = section == selected
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 48.dp)
                            .clip(RoundedCornerShape(BiliScriptRadius.md))
                            .background(if (isSelected) colors.accentSoft else Color.Transparent)
                            .testTag("settings_entry_${section.wireKey}")
                            .selectable(
                                selected = isSelected,
                                role = Role.Tab,
                                onClick = { onSelect(section) }
                            )
                            .padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.related),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
                    ) {
                        Icon(
                            imageVector = settingsSectionIcon(section),
                            contentDescription = null,
                            tint = if (isSelected) colors.tintedAccentText else colors.textSecondary,
                            modifier = Modifier.size(18.dp)
                        )
                        Text(
                            text = section.title,
                            style = MaterialTheme.typography.labelLarge.copy(
                                fontWeight = if (isSelected) FontWeight.Medium else FontWeight.Normal
                            ),
                            color = if (isSelected) colors.tintedAccentText else colors.textPrimary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                }
            }
        }
    }
}
