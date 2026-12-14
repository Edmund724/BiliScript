package com.biliscript.android.ui.settings

import android.content.Intent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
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
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.Description
import androidx.compose.material.icons.rounded.Palette
import androidx.compose.material.icons.rounded.Storage
import androidx.compose.material.icons.rounded.Subtitles
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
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
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.biliscript.android.export.BackupInspection
import com.biliscript.android.export.ConfigBackupExporter
import com.biliscript.android.model.ProviderFamily
import com.biliscript.android.model.ProviderItem
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.navigation.SettingsRoute
import com.biliscript.android.ui.navigation.findActivity
import com.biliscript.android.ui.theme.BiliConfirmDialog
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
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

    var selectedGroupWire by rememberSaveable(route.initialGroup) {
        mutableStateOf(SettingsGroup.fromWire(route.initialGroup).wireKey)
    }
    val selectedGroup = SettingsGroup.fromWire(selectedGroupWire)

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
        contract = ActivityResultContracts.CreateDocument("application/json")
    ) { uri ->
        val payload = pendingSafExportJson
        pendingSafExportJson = null
        if (uri == null || payload == null) return@rememberLauncherForActivityResult
        backupBusy = true
        backupFeedback = null
        scope.launch {
            val writeResult = withContext(Dispatchers.IO) {
                ConfigBackupExporter.writeRedactedExportToUri(context, uri, payload)
            }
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
                val fileResult = withContext(Dispatchers.IO) {
                    ConfigBackupExporter.writeRedactedExportTempFile(context, redactedJson)
                }
                backupBusy = false
                fileResult.onFailure { error ->
                    backupFeedback = (error.message ?: "脱敏导出失败，请重试。") to true
                }.onSuccess { file ->
                    runCatching {
                        val intent = ConfigBackupExporter.createShareExportIntent(context, file)
                        val hostActivity = context.findActivity()
                        if (hostActivity != null) {
                            hostActivity.startActivity(intent)
                        } else {
                            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                            context.startActivity(intent)
                        }
                    }.onSuccess {
                        backupFeedback = "已生成脱敏备份 ${file.name} 并打开系统分享面板。" to false
                    }.onFailure { error ->
                        backupFeedback = (error.message ?: "无法打开系统分享面板。") to true
                    }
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
                    exportDocumentLauncher.launch(ConfigBackupExporter.formatBackupFileName())
                }
            }
        }
    }

    Surface(
        modifier = Modifier
            .fillMaxSize()
            .testTag("settings_screen"),
        color = colors.canvas
    ) {
        Column(modifier = Modifier.fillMaxSize()) {
            SettingsTopBar(
                title = "设置",
                onBack = onBack,
                backTestTag = "settings_back_button"
            )

            BoxWithConstraints(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
            ) {
                val isWide = maxWidth >= MASTER_DETAIL_BREAKPOINT
                val detailContent: @Composable (Modifier) -> Unit = { paneModifier ->
                    val scrollState = rememberScrollState()
                    LaunchedEffect(selectedGroup) {
                        scrollState.scrollTo(0)
                    }
                    Column(
                        modifier = paneModifier
                            .fillMaxHeight()
                            .verticalScroll(scrollState)
                            .navigationBarsPadding()
                            .padding(BiliScriptSpacing.lg)
                            .testTag("settings_detail_pane")
                    ) {
                        when (selectedGroup) {
                            SettingsGroup.APPEARANCE -> AppearanceSettingsPanel(
                                settings = settings,
                                onUpdateSettings = ::updateSettingsPatch
                            )
                            SettingsGroup.AI -> AiSettingsPanel(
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
                            SettingsGroup.SUBTITLE_ASR -> SubtitleAsrSettingsPanel(
                                settings = settings,
                                aiProviders = aiProviders,
                                asrProviders = asrProviders,
                                asrPresets = asrPresets,
                                onUpdateSettings = store::updateSettings,
                                onSelectTranslateModel = { providerId, modelId ->
                                    ensureProviderModelAndUpdate(
                                        providerId = providerId,
                                        modelId = modelId,
                                        patch = JSONObject()
                                            .put("subtitleTranslateProviderId", providerId)
                                            .put("subtitleTranslateModel", modelId)
                                    )
                                },
                                onToggleProviderEnabled = ::toggleProviderEnabled,
                                onEditProvider = { family, id -> onOpenProviderEditor(family.wireValue, id) },
                                onAddProviderFromPreset = { family, presetId ->
                                    onOpenProviderEditor(family.wireValue, "$PRESET_ROUTE_PREFIX$presetId")
                                },
                                onDeleteProvider = ::deleteProvider
                            )
                            SettingsGroup.NOTES -> NotesSettingsPanel(
                                settings = settings,
                                onUpdateSettings = store::updateSettings
                            )
                            SettingsGroup.STORAGE -> StorageBackupSettingsPanel(
                                store = store,
                                settings = settings,
                                searchProviders = searchProviders,
                                searchPresets = searchPresets,
                                cacheBytes = cacheBytes,
                                clearingCache = clearingCache,
                                backupBusy = backupBusy,
                                backupFeedback = backupFeedback,
                                onUpdateSettings = ::updateSettingsPatch,
                                onToggleProviderEnabled = ::toggleProviderEnabled,
                                onEditProvider = { family, id -> onOpenProviderEditor(family.wireValue, id) },
                                onAddProviderFromPreset = { family, presetId ->
                                    onOpenProviderEditor(family.wireValue, "$PRESET_ROUTE_PREFIX$presetId")
                                },
                                onDeleteProvider = ::deleteProvider,
                                onClearDerivedCache = {
                                    if (clearingCache) return@StorageBackupSettingsPanel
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
                        }
                    }
                }

                if (isWide) {
                    Row(modifier = Modifier.fillMaxSize()) {
                        SettingsMasterRail(
                            selected = selectedGroup,
                            onSelect = { selectedGroupWire = it.wireKey },
                            modifier = Modifier
                                .width(240.dp)
                                .fillMaxHeight()
                                .testTag("settings_master_pane")
                        )
                        VerticalDivider(color = colors.border, thickness = 1.dp)
                        detailContent(Modifier.weight(1f))
                    }
                } else {
                    Column(modifier = Modifier.fillMaxSize()) {
                        SettingsCompactGroupStrip(
                            selected = selectedGroup,
                            onSelect = { selectedGroupWire = it.wireKey },
                            modifier = Modifier.testTag("settings_compact_tabs")
                        )
                        HorizontalDivider(color = colors.border, thickness = 1.dp)
                        detailContent(
                            Modifier
                                .weight(1f)
                                .fillMaxWidth()
                        )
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

private fun settingsGroupIcon(group: SettingsGroup): ImageVector = when (group) {
    SettingsGroup.APPEARANCE -> Icons.Rounded.Palette
    SettingsGroup.AI -> Icons.Rounded.AutoAwesome
    SettingsGroup.SUBTITLE_ASR -> Icons.Rounded.Subtitles
    SettingsGroup.NOTES -> Icons.Rounded.Description
    SettingsGroup.STORAGE -> Icons.Rounded.Storage
}

@Composable
private fun SettingsMasterRail(
    selected: SettingsGroup,
    onSelect: (SettingsGroup) -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    Column(
        modifier = modifier
            .background(colors.card)
            .verticalScroll(rememberScrollState())
            .navigationBarsPadding()
            .padding(BiliScriptSpacing.md),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.xs)
    ) {
        SettingsGroup.entries.forEach { group ->
            val isSelected = group == selected
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 48.dp)
                    .clip(RoundedCornerShape(BiliScriptRadius.md))
                    .background(if (isSelected) colors.accentSoft else Color.Transparent)
                    .testTag("settings_group_${group.wireKey}")
                    .selectable(
                        selected = isSelected,
                        role = Role.Tab,
                        onClick = { onSelect(group) }
                    )
                    .padding(horizontal = BiliScriptSpacing.md, vertical = BiliScriptSpacing.sm),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.md)
            ) {
                Icon(
                    imageVector = settingsGroupIcon(group),
                    contentDescription = null,
                    tint = if (isSelected) colors.accent else colors.textSecondary,
                    modifier = Modifier.size(20.dp)
                )
                Text(
                    text = group.title,
                    style = MaterialTheme.typography.labelLarge.copy(
                        fontWeight = if (isSelected) FontWeight.Medium else FontWeight.Normal
                    ),
                    color = if (isSelected) colors.accent else colors.textPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
        }
    }
}

@Composable
private fun SettingsCompactGroupStrip(
    selected: SettingsGroup,
    onSelect: (SettingsGroup) -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    Row(
        modifier = modifier
            .fillMaxWidth()
            .background(colors.card)
            .horizontalScroll(rememberScrollState())
            .padding(horizontal = BiliScriptSpacing.md, vertical = BiliScriptSpacing.sm),
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.xs),
        verticalAlignment = Alignment.CenterVertically
    ) {
        SettingsGroup.entries.forEach { group ->
            val isSelected = group == selected
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .heightIn(min = BiliScriptTouchMin)
                    .clip(RoundedCornerShape(BiliScriptRadius.pill))
                    .background(if (isSelected) colors.accentSoft else Color.Transparent)
                    .testTag("settings_group_${group.wireKey}")
                    .selectable(
                        selected = isSelected,
                        role = Role.Tab,
                        onClick = { onSelect(group) }
                    )
                    .padding(horizontal = BiliScriptSpacing.md)
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    Icon(
                        imageVector = settingsGroupIcon(group),
                        contentDescription = null,
                        tint = if (isSelected) colors.accent else colors.textSecondary,
                        modifier = Modifier.size(16.dp)
                    )
                    Text(
                        text = group.shortTitle,
                        style = MaterialTheme.typography.labelLarge.copy(
                            fontWeight = if (isSelected) FontWeight.Medium else FontWeight.Normal
                        ),
                        color = if (isSelected) colors.accent else colors.textSecondary,
                        maxLines = 1
                    )
                }
            }
        }
    }
}
