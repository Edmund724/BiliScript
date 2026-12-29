@file:OptIn(
    kotlinx.cinterop.ExperimentalForeignApi::class,
    kotlinx.coroutines.DelicateCoroutinesApi::class,
    kotlinx.coroutines.ExperimentalCoroutinesApi::class,
    androidx.compose.ui.ExperimentalComposeUiApi::class
)

package com.biliscript.harmony

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.backhandler.BackHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.internal.OhosAssetReader
import com.biliscript.mobile.chat.ChatModelMenu
import com.biliscript.mobile.core.appendPlaybackTimestamp
import com.biliscript.mobile.core.buildChatModelPicker
import com.biliscript.mobile.core.formatQuoteShareText
import com.biliscript.mobile.home.*
import com.biliscript.mobile.navigation.*
import com.biliscript.mobile.reader.*
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.settings.SettingsSection
import com.biliscript.mobile.settings.VideoOpenMode
import com.biliscript.mobile.theme.*
import kotlinx.cinterop.COpaquePointer
import kotlinx.coroutines.*

private val tabs = readerTabs("摘录")
private val exportFormatOptions = listOf(
    BiliSegmentOption("srt", "SRT"),
    BiliSegmentOption("vtt", "VTT"),
    BiliSegmentOption("txt", "TXT")
)
private const val MAX_DIRECT_SHARE_CHARS = 32_000

private val sampleMeta = HarmonyVideoMeta(
    clipKey = sampleClip,
    bvid = sampleClip.substringBefore(':'),
    title = "AI 与幻觉的讨论",
    author = "BiliScript 样本",
    url = "https://www.bilibili.com/video/${sampleClip.substringBefore(':')}",
    uploadDate = "2026-01-01",
    pageIndex = 1
)

@Composable
internal fun HarmonyReader(directory: String, bundle: String, segments: COpaquePointer, mode: String) {
    val fixture = mode == "fixture" || mode == "restore"
    var controller by remember { mutableStateOf<ReadingController?>(null) }
    var settingsStore by remember { mutableStateOf<HarmonyModelStore?>(null) }
    var asrStore by remember { mutableStateOf<HarmonyAsrStore?>(null) }
    var biliAccount by remember { mutableStateOf<HarmonyBiliAccount?>(null) }
    var unavailable by remember { mutableStateOf(false) }
    var offline by rememberSaveable { mutableStateOf(false) }
    var workerSource by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(Unit) {
        workerSource = runCatching { OhosAssetReader.read("biliscript-core.js").decodeToString() }.getOrNull()
    }

    LaunchedEffect(directory, bundle) {
        try {
            newSingleThreadContext("BiliReader").use { dispatcher ->
                withContext(dispatcher) {
                    val database = if (fixture) "reader-replay.db" else "library.db"
                    val settingsDbName = if (fixture) "settings-replay.db" else HARMONY_SETTINGS_DB
                    ArkDatabase(directory, bundle, database).use { db ->
                        ArkDatabase(directory, bundle, settingsDbName).use { settingsDb ->
                            val store = HarmonyModelStore(
                                settingsDb,
                                assetPrefix = if (fixture) "fixture.ai" else "harmony.ai"
                            )
                            val speechStore = HarmonyAsrStore(
                                db = settingsDb,
                                settingsStore = store,
                                assetPrefix = if (fixture) "fixture.asr" else "harmony.asr"
                            )
                            settingsStore = store
                            asrStore = speechStore
                            val archive = ArkVideoArchive(db)
                            if (mode == "fixture") archive.videos.forEach { archive.deleteVideo(it.clip) }
                            try {
                                coroutineScope {
                                    val account = if (fixture) null else HarmonyBiliAccount(
                                        vault = HarmonyBiliVault(store),
                                        scope = this,
                                        workerSourceProvider = { workerSource }
                                    )
                                    biliAccount = account
                                    controller = ReadingController(
                                        archive = archive,
                                        segments = segments,
                                        fixture = fixture,
                                        scope = this,
                                        settingsStore = store,
                                        asrStore = speechStore,
                                        biliAccount = account
                                    )
                                    if (account != null) {
                                        launch { account.restoreSync() }
                                    }
                                    awaitCancellation()
                                }
                            } finally {
                                biliAccount?.close()
                                biliAccount = null
                                controller?.close()
                                asrStore = null
                                settingsStore = null
                            }
                        }
                    }
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            unavailable = true
        }
    }

    val reader = controller
    val store = settingsStore
    val recognitionStore = asrStore
    val account = biliAccount
    val screens = rememberSaveableStateHolder()
    SampleTheme {
        when {
            offline -> SampleContent(
                store = store,
                asrStore = recognitionStore,
                workerSource = workerSource
            ) { offline = false }
            unavailable -> Column(Modifier.padding(BiliScriptTheme.pageGutter)) {
                BiliStatusDot("书架打开失败，请检查设备存储后重启。", tone = BiliStatusTone.WARN)
                BiliSecondaryButton("打开离线双语样本", { offline = true })
            }
            reader != null -> screens.SaveableStateProvider("library") {
                ReadingHome(reader, store, recognitionStore, account, workerSource, mode) { offline = true }
            }
        }
    }
}

@Composable
private fun ReadingHome(
    reader: ReadingController,
    store: HarmonyModelStore?,
    asrStore: HarmonyAsrStore?,
    biliAccount: HarmonyBiliAccount?,
    workerSource: String?,
    mode: String,
    sample: () -> Unit
) {
    val state by reader.state.collectAsState()
    val incomingShare by HarmonyHostBridge.incomingShare.collectAsState()
    val page = state.page
    var selected by rememberSaveable { mutableStateOf(MainTab.COMPANION) }
    var group by rememberSaveable { mutableStateOf(ShelfGroup.RECENT) }
    var input by rememberSaveable {
        mutableStateOf(
            when (mode) {
                "fixture" -> sampleClip.split('|')[1]
                "restore" -> "https://www.bilibili.com/bangumi/play/ep1"
                else -> ""
            }
        )
    }
    var keyword by rememberSaveable { mutableStateOf("") }
    var grid by rememberSaveable { mutableStateOf(false) }

    var modelSnapshot by remember(store) {
        mutableStateOf(store?.readSnapshot() ?: HarmonyModelSnapshot(emptyList(), "", false))
    }
    var asrSnapshot by remember(asrStore, modelSnapshot) {
        mutableStateOf(asrStore?.readSnapshot(modelSnapshot) ?: HarmonyAsrSnapshot(emptyList(), "", "auto", false))
    }
    var subtitlePrefs by remember(store) {
        mutableStateOf(store?.readSubtitlePrefs() ?: HarmonySubtitlePrefs())
    }
    var openMode by remember(store) {
        mutableStateOf(store?.readVideoOpenMode() ?: VideoOpenMode.READER)
    }
    var settingsSection by remember { mutableStateOf<SettingsSection?>(null) }
    var invalidShareDialog by remember { mutableStateOf<String?>(null) }

    fun refreshStore() {
        val active = store ?: return
        val nextModels = active.readSnapshot()
        modelSnapshot = nextModels
        asrStore?.let { asrSnapshot = it.readSnapshot(nextModels) }
        subtitlePrefs = active.readSubtitlePrefs()
        openMode = active.readVideoOpenMode()
    }

    LaunchedEffect(incomingShare?.serial) {
        val payload = incomingShare ?: return@LaunchedEffect
        HarmonyHostBridge.consumeSharedPayload(payload.serial)
        if (!reader.openShared(payload.rawText, payload.openModeOverride)) {
            invalidShareDialog = "未识别到有效的 B 站视频链接，请从 B 站分享视频链接或 BV/av 号。"
        }
    }

    val holder = rememberSaveableStateHolder()
    val actions = remember(reader, holder) {
        LibraryActions(reader.actions.onToggleFavorite, reader.actions.onRemoveRecent) {
            holder.removeState(it)
            reader.actions.onDelete(it)
        }
    }

    if (page != null) {
        holder.SaveableStateProvider(page.clip.clipKey) {
            rememberSaveableStateHolder().SaveableStateProvider(page.track.id) {
                Column(Modifier.fillMaxSize()) {
                    if (state.loading) BiliStatusDot("正在读取字幕…")
                    state.notice?.let { BiliStatusDot(it, tone = BiliStatusTone.SUCCESS) }
                    state.error?.let { BiliStatusDot(it, tone = BiliStatusTone.WARN) }
                    val replay = mode == "fixture" && page.clip.pageIndex == 1 && page.track.label == "中文"
                    ReaderContent(
                        key = page.clip.clipKey,
                        meta = page.clip.toMeta(),
                        title = page.clip.title,
                        track = page.track,
                        initial = page.index,
                        replay = replay,
                        choices = page.clip.choices,
                        busy = state.loading,
                        onSwitch = reader::track,
                        pages = page.clip.pages,
                        pageIndex = page.clip.pageIndex,
                        onPage = reader::page,
                        marks = page.marks,
                        onMark = { reader.highlight(page, it) },
                        onSelect = { reader.select(page, it) },
                        store = store,
                        modelSnapshot = modelSnapshot,
                        subtitlePrefs = subtitlePrefs,
                        workerSource = workerSource,
                        onRefreshStore = ::refreshStore,
                        onOpenSettings = { settingsSection = it },
                        back = reader::back
                    )
                }
            }
        }
    } else {
        BackHandler(state.loading || selected != MainTab.COMPANION) {
            if (state.loading) reader.back() else selected = MainTab.COMPANION
        }
        holder.SaveableStateProvider("home") {
            MobileTabShell(selected, { selected = it }) { tab ->
                when (tab) {
                    MainTab.COMPANION -> Column(Modifier.fillMaxSize()) {
                        if (state.needsAsrSetup && asrStore != null && mode != "fixture" && mode != "restore") {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = BiliScriptTheme.pageGutter, vertical = BiliScriptSpacing.detail),
                                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(
                                    text = "未配置语音识别服务，无法按需转写无字幕视频。",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = BiliScriptTheme.colors.textSecondary,
                                    modifier = Modifier.weight(1f)
                                )
                                BiliSecondaryButton(
                                    text = "去设置",
                                    onClick = { settingsSection = SettingsSection.SUBTITLE_RECOGNITION },
                                    modifier = Modifier.testTag("companion_setup_asr")
                                )
                            }
                        }
                        CompanionTabContent(
                            videoInput = input, onVideoInputChange = { input = it },
                            openingSource = if (state.loading) OpeningSource.INPUT else null, errorMessage = state.error,
                            onSubmitInput = reader::open, onPasteClipboard = null, onCancel = reader::back,
                            history = state.items, historyKeyword = keyword, onHistoryKeywordChange = { keyword = it },
                            onOpenHistoryItem = { item, _ -> reader.open(item.input) },
                            isBookshelfView = grid, onToggleBookshelfView = { grid = it },
                            libraryActions = actions, onOpenSample = sample,
                            recentEmptyText = "暂无伴读记录",
                            group = group, availableGroups = ShelfGroup.entries, onGroupChange = { group = it },
                            bottomPadding = LocalBottomOverlayPadding.current,
                            backHandler = { enabled, action -> BackHandler(enabled, action) }
                        )
                    }
                    MainTab.ME -> HarmonyMeProfile(
                        account = biliAccount,
                        onOpenVideo = { videoUrl ->
                            selected = MainTab.COMPANION
                            reader.open(videoUrl)
                        },
                        onOpenModels = { settingsSection = SettingsSection.AI_PROVIDERS },
                        onOpenSettings = { settingsSection = SettingsSection.SUBTITLE_RECOGNITION }
                    )
                    MainTab.CHAT -> Column(
                        Modifier.fillMaxSize().padding(BiliScriptTheme.pageGutter),
                        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
                    ) {
                        BiliSeamlessTopBar(title = "对话草稿")
                        Draft("")
                        HarmonyModelPickerRow(
                            store = store,
                            snapshot = modelSnapshot,
                            busy = false,
                            onRefreshStore = ::refreshStore,
                            onOpenSettings = { settingsSection = SettingsSection.AI_PROVIDERS }
                        )
                        HarmonyRecognitionGuideRow(
                            snapshot = asrSnapshot,
                            onOpenAsrSettings = if (asrStore != null) {
                                { settingsSection = SettingsSection.SUBTITLE_RECOGNITION }
                            } else null
                        )
                    }
                }
            }
        }
    }

    val openSection = settingsSection
    if (openSection != null && store != null) {
        HarmonySettingsDialog(
            store = store,
            snapshot = modelSnapshot,
            asrStore = asrStore,
            asrSnapshot = asrSnapshot,
            subtitlePrefs = subtitlePrefs,
            openMode = openMode,
            workerSource = workerSource,
            initialSection = openSection,
            onRefresh = ::refreshStore,
            onSubtitlePrefsChange = { subtitlePrefs = it },
            onOpenModeChange = { openMode = it },
            onClose = { settingsSection = null }
        )
    }

    invalidShareDialog?.let { message ->
        AlertDialog(
            onDismissRequest = { invalidShareDialog = null },
            containerColor = BiliScriptTheme.colors.elevated,
            title = { Text("未识别到 B 站视频链接", color = BiliScriptTheme.colors.textPrimary) },
            text = { Text(message, color = BiliScriptTheme.colors.textSecondary) },
            confirmButton = {
                BiliPrimaryButton("关闭", { invalidShareDialog = null })
            }
        )
    }
}

private val sampleTracks = listOf(VideoTrack("zh", "中文", chinese), VideoTrack("en", "英文", english))

@Composable
internal fun OfflineReader() = SampleTheme { SampleContent(store = null, asrStore = null, workerSource = null, back = null) }

@Composable
private fun SampleContent(
    store: HarmonyModelStore?,
    asrStore: HarmonyAsrStore?,
    workerSource: String?,
    back: (() -> Unit)?
) {
    var language by rememberSaveable { mutableStateOf("zh") }
    val marks = remember { mutableStateMapOf<String, Set<Int>>() }
    var modelSnapshot by remember(store) {
        mutableStateOf(store?.readSnapshot() ?: HarmonyModelSnapshot(emptyList(), "", false))
    }
    var asrSnapshot by remember(asrStore, modelSnapshot) {
        mutableStateOf(asrStore?.readSnapshot(modelSnapshot) ?: HarmonyAsrSnapshot(emptyList(), "", "auto", false))
    }
    var subtitlePrefs by remember(store) {
        mutableStateOf(store?.readSubtitlePrefs() ?: HarmonySubtitlePrefs())
    }
    var openMode by remember(store) {
        mutableStateOf(store?.readVideoOpenMode() ?: VideoOpenMode.READER)
    }
    var settingsSection by remember { mutableStateOf<SettingsSection?>(null) }

    fun refreshStore() {
        val active = store ?: return
        val nextModels = active.readSnapshot()
        modelSnapshot = nextModels
        asrStore?.let { asrSnapshot = it.readSnapshot(nextModels) }
        subtitlePrefs = active.readSubtitlePrefs()
        openMode = active.readVideoOpenMode()
    }

    rememberSaveableStateHolder().SaveableStateProvider(language) {
        val active = marks[language].orEmpty()
        ReaderContent(
            key = sampleClip,
            meta = sampleMeta,
            title = "AI 与幻觉的讨论",
            track = sampleTracks.first { it.id == language },
            choices = sampleTracks,
            busy = false,
            onSwitch = { language = it },
            initial = -1,
            replay = false,
            pages = emptyList(),
            pageIndex = 1,
            onPage = {},
            onSelect = {},
            marks = active,
            onMark = { marks[language] = if (active.containsAll(it)) active - it else active + it },
            store = store,
            modelSnapshot = modelSnapshot,
            subtitlePrefs = subtitlePrefs,
            workerSource = workerSource,
            onRefreshStore = ::refreshStore,
            onOpenSettings = { settingsSection = it },
            back = back
        )
    }

    val openSection = settingsSection
    if (openSection != null && store != null) {
        HarmonySettingsDialog(
            store = store,
            snapshot = modelSnapshot,
            asrStore = asrStore,
            asrSnapshot = asrSnapshot,
            subtitlePrefs = subtitlePrefs,
            openMode = openMode,
            workerSource = workerSource,
            initialSection = openSection,
            onRefresh = ::refreshStore,
            onSubtitlePrefsChange = { subtitlePrefs = it },
            onOpenModeChange = { openMode = it },
            onClose = { settingsSection = null }
        )
    }
}

@Composable
private fun HarmonyRecognitionGuideRow(
    snapshot: HarmonyAsrSnapshot,
    onOpenAsrSettings: (() -> Unit)?
) {
    val config = remember(snapshot) { snapshot.sharedRecognitionConfig() }
    Row(
        modifier = Modifier.fillMaxWidth().testTag("harmony_asr_status_row"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
    ) {
        Text(
            text = if (config.hasUsableService) {
                "转写与听写共用：${config.providerName}（${config.receiverHost} · ${config.language}）"
            } else {
                "未配置语音识别服务（转写与听写共用设置）"
            },
            style = MaterialTheme.typography.bodySmall,
            color = BiliScriptTheme.colors.textSecondary,
            modifier = Modifier.weight(1f)
        )
        if (onOpenAsrSettings != null) {
            BiliSecondaryButton(
                text = if (config.hasUsableService) "识别设置" else "配置识别",
                onClick = onOpenAsrSettings,
                modifier = Modifier.testTag("harmony_open_asr_settings")
            )
        }
    }
}

@Composable
private fun HarmonyModelPickerRow(
    store: HarmonyModelStore?,
    snapshot: HarmonyModelSnapshot,
    busy: Boolean,
    onRefreshStore: () -> Unit,
    onOpenSettings: () -> Unit
) {
    val picker = remember(snapshot) {
        buildChatModelPicker(
            providers = snapshot.providerItems,
            preferredId = snapshot.selectedProviderId,
            preferredModel = snapshot.selectedModel,
            thinking = null,
            overridesThinking = false
        )
    }
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween
    ) {
        ChatModelMenu(
            picker = picker,
            busy = busy,
            onModelSelect = { choice ->
                if (store?.selectModel(choice.providerId, choice.model) == true) {
                    onRefreshStore()
                }
            },
            onThinkingLevelChange = {},
            onManageModels = if (store != null) onOpenSettings else null
        )
    }
}

@Composable
private fun ReaderContent(
    key: String,
    meta: HarmonyVideoMeta,
    title: String,
    track: VideoTrack,
    choices: List<VideoTrack>,
    busy: Boolean,
    onSwitch: (String) -> Unit,
    initial: Int,
    replay: Boolean,
    pages: List<VideoPageItem>,
    pageIndex: Int,
    onPage: (VideoPageItem) -> Unit,
    onSelect: (Int) -> Unit,
    marks: Set<Int>,
    onMark: (Set<Int>) -> Unit,
    store: HarmonyModelStore?,
    modelSnapshot: HarmonyModelSnapshot,
    subtitlePrefs: HarmonySubtitlePrefs,
    workerSource: String?,
    onRefreshStore: () -> Unit,
    onOpenSettings: (SettingsSection) -> Unit,
    back: (() -> Unit)?
) {
    val scope = rememberCoroutineScope()
    val palette = BiliScriptTheme.palette
    val isDark = BiliScriptTheme.isDark
    val tab = rememberSaveable { mutableStateOf(READER_TAB_SUBTITLES) }
    val query = rememberSaveable(key) { mutableStateOf(if (replay) "AI" else "") }
    val selection = rememberSubtitleSelection(key, track.id, false, track.cues.size)
    var picker by remember { mutableStateOf(false) }
    var quote by rememberSaveable(track.id) { mutableStateOf("") }
    var exportDialogOpen by remember { mutableStateOf(false) }
    var quoteCardTarget by remember { mutableStateOf<SelectedQuoteCard?>(null) }
    var actionNotice by remember { mutableStateOf<String?>(null) }

    BackHandler(back != null || selection.indices.isNotEmpty()) {
        if (selection.indices.isNotEmpty()) selection.clear() else back?.invoke()
    }
    if (picker) MultiPagePickerDialog(
        pages, pageIndex, 0L, onSelectPage = {
            picker = false
            if (it.pageIndex != pageIndex) onPage(it)
        }, onDismiss = { picker = false }
    )

    fun copyTrackSummary() {
        val text = buildHarmonySummaryText(meta, track.cues)
        if (text.isBlank()) return
        scope.launch {
            val res = HarmonyHostBridge.copyText(text)
            actionNotice = if (res.ok) "已复制当前轨道完整字幕和提示词" else (res.error ?: "复制失败")
        }
    }

    fun shareTrackSummary() {
        val text = buildHarmonySummaryText(meta, track.cues)
        if (text.isBlank()) return
        scope.launch {
            val res = if (text.length > MAX_DIRECT_SHARE_CHARS) {
                HarmonyHostBridge.shareBytesAsTempFile(
                    fileName = "${sanitizeExportFileName(meta.title, "bilibili-subtitle")}-summary.txt",
                    bytes = text.encodeToByteArray(),
                    mime = "text/plain",
                    title = meta.title
                )
            } else {
                HarmonyHostBridge.shareText(text, meta.title)
            }
            actionNotice = when {
                res.cancelled -> "已取消系统分享"
                res.ok -> "已调起系统分享"
                else -> res.error ?: "系统分享失败"
            }
        }
    }

    val optionsMenu: @Composable () -> Unit = {
        SubtitleOptionsMenu(
            enabled = !busy,
            onExport = { exportDialogOpen = true },
            onCopy = ::copyTrackSummary,
            onShare = ::shareTrackSummary,
            target = null
        ) { dismiss ->
            if (store != null) {
                DropdownMenuItem(
                    text = { Text("模型与导出设置") },
                    modifier = Modifier.testTag("harmony_open_settings"),
                    onClick = {
                        dismiss()
                        onOpenSettings(SettingsSection.AI_PROVIDERS)
                    }
                )
                DropdownMenuItem(
                    text = { Text("语音识别设置") },
                    modifier = Modifier.testTag("harmony_open_asr_menu"),
                    onClick = {
                        dismiss()
                        onOpenSettings(SettingsSection.SUBTITLE_RECOGNITION)
                    }
                )
            }
        }
    }

    VideoReader(
        clipKey = key, title = title, language = track.id, cues = track.cues, canSwitch = !busy,
        onSwitch = onSwitch, tracks = choices.map { BiliSegmentOption(it.id, it.label) }, quickSwitch = choices.size == 2,
        tabs = tabs, tabState = tab, queryState = query, initialSelection = initial, selection = selection, highlighted = marks,
        onSelect = onSelect, onBack = back,
        wideHeaderAction = {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
            ) {
                Text(
                    "${track.cues.size} 段",
                    modifier = Modifier.testTag("count"),
                    style = tabularNumberStyle(MaterialTheme.typography.labelMedium),
                    color = BiliScriptTheme.colors.textSecondary,
                    maxLines = 1
                )
                optionsMenu()
            }
        },
        actions = {
            if (pages.size > 1) MultiPageChip("P$pageIndex/" + pages.size, enabled = !busy) { picker = true }
            if (LocalCompactVideoReader.current) optionsMenu()
        },
        selectionActions = {
            val indices = selection.indices
            Column(verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)) {
                    BiliSecondaryButton(if (marks.containsAll(indices)) "取消高亮" else "高亮", {
                        onMark(indices)
                        selection.clear()
                    }, Modifier.weight(1f), enabled = !busy)
                    BiliSecondaryButton("引用", {
                        val draft = buildSubtitleQuoteDraft(key, indices, track.cues) { it.from }
                        if (draft != null) {
                            quote = "[" + draft.timeRangeLabel + "] " + draft.text
                            tab.value = READER_TAB_CHAT
                            selection.clear()
                        }
                    }, Modifier.weight(1f))
                    BiliSecondaryButton("取消", selection::clear, Modifier.weight(1f))
                }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)) {
                    BiliSecondaryButton("复制", {
                        val draft = buildSubtitleQuoteDraft(key, indices, track.cues) { it.endTime() }
                        if (draft != null) {
                            scope.launch {
                                val res = HarmonyHostBridge.copyText(draft.text)
                                actionNotice = if (res.ok) "已复制所选字幕" else (res.error ?: "复制失败")
                            }
                            selection.clear()
                        }
                    }, Modifier.weight(1f))
                    BiliSecondaryButton("分享", {
                        val draft = buildSubtitleQuoteDraft(key, indices, track.cues) { it.endTime() }
                        if (draft != null) {
                            val tsUrl = appendPlaybackTimestamp(meta.urlWithPage, draft.startSec)
                            val body = formatQuoteShareText(meta.title, draft.timeRangeLabel, draft.text, tsUrl)
                            scope.launch {
                                val res = HarmonyHostBridge.shareText(body, meta.title)
                                actionNotice = if (res.cancelled) "已取消分享" else if (res.ok) "已分享摘录" else res.error
                            }
                            selection.clear()
                        }
                    }, Modifier.weight(1f))
                    BiliSecondaryButton("金句卡", {
                        val card = buildQuoteCard(
                            videoTitle = meta.title,
                            author = meta.author,
                            palette = palette,
                            isDark = isDark,
                            selectedIndices = indices,
                            cues = track.cues,
                            endTime = { it.endTime() }
                        )
                        if (card != null) {
                            quoteCardTarget = card
                            selection.clear()
                        }
                    }, Modifier.weight(1f))
                }
            }
        }
    ) { index ->
        val cue = track.cues[index]
        Column(
            Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(BiliScriptTheme.pageGutter),
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
        ) {
            val text = quote.ifBlank { cue.content }
            BiliStatusDot(if (quote.isEmpty()) "已选 " + formatTimestampSeconds(cue.from) else "已引用", tone = BiliStatusTone.ACCENT)
            actionNotice?.let { notice ->
                BiliStatusDot(notice, tone = BiliStatusTone.SUCCESS)
            }
            SelectionContainer { Text(text, style = MaterialTheme.typography.bodyLarge, color = BiliScriptTheme.colors.textPrimary) }
            if (quote.isNotEmpty()) BiliSecondaryButton("移除引用", { quote = "" })
            key(track.id) { Draft(if (replay) "第一集草稿" else "") }
            HarmonyModelPickerRow(
                store = store,
                snapshot = modelSnapshot,
                busy = busy,
                onRefreshStore = onRefreshStore,
                onOpenSettings = { onOpenSettings(SettingsSection.AI_PROVIDERS) }
            )
        }
    }

    if (exportDialogOpen) {
        HarmonySubtitleExportSheet(
            meta = meta,
            language = track.id,
            cues = track.cues,
            prefs = subtitlePrefs,
            workerSource = workerSource,
            onResult = { actionNotice = it },
            onDismiss = { exportDialogOpen = false }
        )
    }

    quoteCardTarget?.let { selectedCard ->
        val fileName = remember(selectedCard, meta, subtitlePrefs.includeDateInFilename) {
            quoteCardFileName(
                title = meta.title,
                uploadDate = meta.uploadDate,
                startSec = selectedCard.startSec,
                includeDateInFilename = subtitlePrefs.includeDateInFilename,
                localDate = harmonyLocalDate()
            )
        }
        HarmonyQuoteCardDialog(
            spec = selectedCard.spec,
            fileName = fileName,
            onExport = { name, pngBytes, action ->
                val res = when (action) {
                    HarmonyQuoteExportAction.SHARE -> HarmonyHostBridge.shareBytesAsTempFile(
                        fileName = name,
                        bytes = pngBytes,
                        mime = "image/png",
                        title = meta.title
                    )
                    HarmonyQuoteExportAction.SAVE_AS -> HarmonyHostBridge.saveBytesAsFile(
                        fileName = name,
                        bytes = pngBytes,
                        mime = "image/png"
                    )
                }
                if (!res.ok) error(res.error ?: "导出金句卡失败")
                actionNotice = when {
                    res.cancelled -> "已取消导出金句卡"
                    action == HarmonyQuoteExportAction.SAVE_AS -> "已保存金句卡 $name"
                    else -> "已分享金句卡"
                }
            },
            onDismiss = { quoteCardTarget = null }
        )
    }
}

@Composable
private fun HarmonySubtitleExportSheet(
    meta: HarmonyVideoMeta,
    language: String,
    cues: List<ReaderCue>,
    prefs: HarmonySubtitlePrefs,
    workerSource: String?,
    onResult: (String) -> Unit,
    onDismiss: () -> Unit
) {
    val scope = rememberCoroutineScope()
    var selectedFormat by remember(prefs.exportFormat) { mutableStateOf(prefs.exportFormat) }
    var prepared by remember(meta, language, selectedFormat, prefs) { mutableStateOf<HarmonyExportFile?>(null) }
    var busy by remember { mutableStateOf(false) }
    var error by remember(meta, language, selectedFormat, prefs) { mutableStateOf<String?>(null) }

    LaunchedEffect(meta, language, selectedFormat, prefs, workerSource) {
        val source = workerSource
        if (source.isNullOrBlank()) {
            error = "字幕导出核心尚未就绪。"
            return@LaunchedEffect
        }
        try {
            prepared = exportHarmonySubtitleTrack(source, meta, language, cues, selectedFormat, prefs)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            error = "生成字幕文件失败，请重新选择格式。"
        }
    }

    fun deliver(saveAs: Boolean) {
        val file = prepared ?: return
        if (busy) return
        busy = true
        error = null
        scope.launch {
            try {
                val res = if (saveAs) {
                    HarmonyHostBridge.saveBytesAsFile(file.name, file.bytes, file.mime)
                } else {
                    HarmonyHostBridge.shareBytesAsTempFile(file.name, file.bytes, file.mime, meta.title)
                }
                if (!res.ok) {
                    error = res.error ?: if (saveAs) "无法保存字幕文件" else "无法调起系统分享"
                } else {
                    onResult(
                        when {
                            res.cancelled -> "已取消导出"
                            saveAs -> "已保存 ${file.name}"
                            else -> "已分享 ${file.name}"
                        }
                    )
                    onDismiss()
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                error = if (saveAs) "无法保存字幕文件，请稍后重试。" else "无法调起系统分享，请稍后重试。"
            } finally {
                busy = false
            }
        }
    }

    SubtitleExportDialog(
        formats = exportFormatOptions,
        selected = selectedFormat,
        onSelect = { selectedFormat = it },
        onShare = { deliver(saveAs = false) },
        onSaveAs = { deliver(saveAs = true) },
        onDismiss = onDismiss,
        fileName = prepared?.name,
        busy = busy,
        ready = prepared != null,
        error = error
    )
}

@Composable
private fun Draft(initial: String) {
    var draft by rememberSaveable { mutableStateOf(initial) }
    BiliInputField(draft, { draft = it }, "写下问题", Modifier.fillMaxWidth())
}
