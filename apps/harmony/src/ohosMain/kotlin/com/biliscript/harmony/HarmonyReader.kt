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
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Modifier
import androidx.compose.ui.backhandler.BackHandler
import com.biliscript.mobile.home.*
import com.biliscript.mobile.navigation.*
import com.biliscript.mobile.reader.*
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.theme.*
import kotlinx.cinterop.COpaquePointer
import kotlinx.coroutines.*

private val tabs = readerTabs("摘录")

@Composable
internal fun HarmonyReader(directory: String, bundle: String, segments: COpaquePointer, mode: String) {
    val fixture = mode == "fixture" || mode == "restore"
    var controller by remember { mutableStateOf<ReadingController?>(null) }
    var unavailable by remember { mutableStateOf(false) }
    var offline by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(directory, bundle) {
        try {
            newSingleThreadContext("BiliReader").use { dispatcher ->
                withContext(dispatcher) {
                    val database = if (fixture) "reader-replay.db" else "library.db"
                    ArkDatabase(directory, bundle, database).use { db ->
                        val archive = ArkVideoArchive(db)
                        if (mode == "fixture") archive.videos.forEach { archive.deleteVideo(it.clip) }
                        try {
                            coroutineScope {
                                controller = ReadingController(archive, segments, fixture, this)
                                awaitCancellation()
                            }
                        } finally {
                            controller?.close()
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
    val screens = rememberSaveableStateHolder()
    SampleTheme {
        when {
            offline -> SampleContent { offline = false }
            unavailable -> Column(Modifier.padding(BiliScriptTheme.pageGutter)) {
                BiliStatusDot("书架打开失败，请检查设备存储后重启。", tone = BiliStatusTone.WARN)
                BiliSecondaryButton("打开离线双语样本", { offline = true })
            }
            reader != null -> screens.SaveableStateProvider("library") {
                ReadingHome(reader, mode) { offline = true }
            }
        }
    }
}

@Composable
private fun ReadingHome(reader: ReadingController, mode: String, sample: () -> Unit) {
    val state by reader.state.collectAsState()
    val page = state.page
    var selected by rememberSaveable { mutableStateOf(MainTab.COMPANION) }
    var group by rememberSaveable { mutableStateOf(ShelfGroup.RECENT) }
    var input by rememberSaveable {
        mutableStateOf(when (mode) {
            "fixture" -> sampleClip.split('|')[1]
            "restore" -> "https://www.bilibili.com/bangumi/play/ep1"
            else -> ""
        })
    }
    var keyword by rememberSaveable { mutableStateOf("") }
    var grid by rememberSaveable { mutableStateOf(false) }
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
                    state.error?.let { BiliStatusDot(it, tone = BiliStatusTone.WARN) }
                    val replay = mode == "fixture" && page.clip.pageIndex == 1 && page.track.label == "中文"
                    ReaderContent(
                        key = page.clip.clipKey, title = page.clip.title, track = page.track, initial = page.index,
                        replay = replay,
                        choices = page.clip.choices, busy = state.loading, onSwitch = reader::track,
                        pages = page.clip.pages, pageIndex = page.clip.pageIndex, onPage = reader::page,
                        marks = page.marks, onMark = { reader.highlight(page, it) },
                        onSelect = { reader.select(page, it) }, back = reader::back
                    )
                }
            }
        }
        return
    }
    BackHandler(state.loading || selected != MainTab.COMPANION) {
        if (state.loading) reader.back() else selected = MainTab.COMPANION
    }
    holder.SaveableStateProvider("home") {
        MobileTabShell(selected, { selected = it }) { tab ->
            when (tab) {
                MainTab.COMPANION -> CompanionTabContent(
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
                MainTab.ME -> Column(
                    Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(BiliScriptTheme.pageGutter),
                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
                ) {
                    BiliSeamlessTopBar(title = "我的书架")
                    ShelfGroup.entries.forEach { target ->
                        val count = state.items.shelfEntries(target, "", emptySet()).size
                        BiliSecondaryButton(target.label + " · " + count, {
                            keyword = ""
                            group = target
                            selected = MainTab.COMPANION
                        }, Modifier.fillMaxWidth())
                    }
                }
                MainTab.CHAT -> Column(Modifier.padding(BiliScriptTheme.pageGutter)) {
                    BiliSeamlessTopBar(title = "对话草稿")
                    Draft("")
                }
            }
        }
    }
}

private val sampleTracks = listOf(VideoTrack("zh", "中文", chinese), VideoTrack("en", "英文", english))

@Composable
internal fun OfflineReader() = SampleTheme { SampleContent(null) }

@Composable
private fun SampleContent(back: (() -> Unit)?) {
    var language by rememberSaveable { mutableStateOf("zh") }
    val marks = remember { mutableStateMapOf<String, Set<Int>>() }
    rememberSaveableStateHolder().SaveableStateProvider(language) {
        val active = marks[language].orEmpty()
        ReaderContent(
            key = sampleClip, title = "AI 与幻觉的讨论", track = sampleTracks.first { it.id == language },
            choices = sampleTracks, busy = false, onSwitch = { language = it },
            initial = -1, replay = false, pages = emptyList(), pageIndex = 1, onPage = {}, onSelect = {},
            marks = active, onMark = { marks[language] = if (active.containsAll(it)) active - it else active + it },
            back = back
        )
    }
}

@Composable
private fun ReaderContent(
    key: String, title: String, track: VideoTrack, choices: List<VideoTrack>, busy: Boolean,
    onSwitch: (String) -> Unit, initial: Int, replay: Boolean, pages: List<VideoPageItem>, pageIndex: Int,
    onPage: (VideoPageItem) -> Unit, onSelect: (Int) -> Unit, marks: Set<Int>, onMark: (Set<Int>) -> Unit,
    back: (() -> Unit)?
) {
    val tab = rememberSaveable { mutableStateOf(READER_TAB_SUBTITLES) }
    val query = rememberSaveable(key) { mutableStateOf(if (replay) "AI" else "") }
    val selection = rememberSubtitleSelection(key, track.id, false, track.cues.size)
    var picker by remember { mutableStateOf(false) }
    var quote by rememberSaveable(track.id) { mutableStateOf("") }
    BackHandler(back != null || selection.indices.isNotEmpty()) {
        if (selection.indices.isNotEmpty()) selection.clear() else back?.invoke()
    }
    if (picker) MultiPagePickerDialog(
        pages, pageIndex, 0L, onSelectPage = {
            picker = false
            if (it.pageIndex != pageIndex) onPage(it)
        }, onDismiss = { picker = false }
    )
    VideoReader(
        clipKey = key, title = title, language = track.id, cues = track.cues, canSwitch = !busy,
        onSwitch = onSwitch, tracks = choices.map { BiliSegmentOption(it.id, it.label) }, quickSwitch = choices.size == 2,
        tabs = tabs, tabState = tab, queryState = query, initialSelection = initial, selection = selection, highlighted = marks,
        onSelect = onSelect, onBack = back,
        actions = {
            if (pages.size > 1) MultiPageChip("P$pageIndex/" + pages.size, enabled = !busy) { picker = true }
        },
        selectionActions = {
            val indices = selection.indices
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
        }
    ) { index ->
        val cue = track.cues[index]
        Column(
            Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(BiliScriptTheme.pageGutter),
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
        ) {
            val text = quote.ifBlank { cue.content }
            BiliStatusDot(if (quote.isEmpty()) "已选 " + formatTimestampSeconds(cue.from) else "已引用", tone = BiliStatusTone.ACCENT)
            SelectionContainer { Text(text, style = MaterialTheme.typography.bodyLarge, color = BiliScriptTheme.colors.textPrimary) }
            if (quote.isNotEmpty()) BiliSecondaryButton("移除引用", { quote = "" })
            key(track.id) { Draft(if (replay) "第一集草稿" else "") }
        }
    }
}

@Composable
private fun Draft(initial: String) {
    var draft by rememberSaveable { mutableStateOf(initial) }
    BiliInputField(draft, { draft = it }, "写下问题", Modifier.fillMaxWidth())
}
