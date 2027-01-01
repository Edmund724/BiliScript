package com.biliscript.reader

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.window.Dialog
import com.biliscript.mobile.chat.ChatCostGuardDialog
import com.biliscript.mobile.chat.ChatQuoteAttachment
import com.biliscript.mobile.chat.LocalElapsedRealtime
import com.biliscript.mobile.chat.LocalStreamBoundaries
import com.biliscript.mobile.chat.StreamBoundaries
import com.biliscript.mobile.reader.LocalCompactVideoReader
import com.biliscript.mobile.chat.ConversationDraft
import com.biliscript.mobile.reader.ConversationDrafts
import com.biliscript.mobile.reader.MultiPageChip
import com.biliscript.mobile.reader.MultiPagePickerDialog
import com.biliscript.mobile.reader.PartSearchActions
import com.biliscript.mobile.reader.PartSearchTarget
import com.biliscript.mobile.reader.VideoPageItem
import com.biliscript.mobile.reader.READER_TAB_CHAT
import com.biliscript.mobile.reader.READER_TAB_SUBTITLES
import com.biliscript.mobile.reader.ReaderDestination
import com.biliscript.mobile.reader.ReaderWorkspace
import com.biliscript.mobile.reader.rememberSubtitleSelection
import com.biliscript.mobile.reader.SubtitleExportDialog
import com.biliscript.mobile.reader.SubtitleMenuTags
import com.biliscript.mobile.reader.SubtitleOptionsMenu
import com.biliscript.mobile.reader.SubtitlePicker
import com.biliscript.mobile.reader.SubtitleSelectionActions
import com.biliscript.mobile.reader.ReaderJump
import com.biliscript.mobile.reader.VideoReader
import com.biliscript.mobile.reader.VideoTopic
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.settings.SettingsOption
import com.biliscript.mobile.theme.*
import com.biliscript.mobile.widgets.AnkiAction
import com.biliscript.mobile.widgets.LocalWidgetHost
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

// 切换视频时保留当前窗口的检索词和未发送内容，不延长网络请求和 QuickJS 的寿命。
internal class ReaderDrafts {
    private val saved = ConversationDrafts<ConversationDraft>()
    private val unsent = ConversationDrafts<VideoTopic>()
    private val last = mutableMapOf<String, VideoTopic>()
    private val queries = mutableMapOf<String, String>()
    private val attemptedOverviews = mutableSetOf<String>()

    fun startOverview(clip: String, chat: ChatState) {
        if (!chat.reader.chatSettings.autoGenerateOverview || !chat.reader.configured ||
            chat.overview != null || chat.generating || chat.summaryError != null || chat.track.cues.isEmpty()) return
        if (attemptedOverviews.add(clip)) chat.summarize(forceRefresh = false)
    }

    fun leave(page: ReaderSessionState) {
        val clip = page.video.clipKey
        val query = page.query.value
        if (query.isNotEmpty()) queries[clip] = query
        last[clip] = page.activeTopic
        page.chats.forEach { (track, chat) ->
            chat.session.detach()
            if (chat.input.hasPayload || chat.draft.isNotEmpty() || chat.queue.hasItems) {
                saved[clip, track] = chat.captureDraft()
                if (chat.turns.isEmpty()) unsent[clip, chat.track.code] = chat.topic
            }
        }
    }

    fun lastTopic(clip: String) = last.remove(clip)

    fun takeUnsent(clip: String, track: String) = unsent.take(clip, track)

    fun takeSearch(clip: String) = queries.remove(clip).orEmpty()

    fun restore(clip: String, chat: ChatState) {
        val previous = saved.take(clip, chat.topic.storageTrack) ?: return
        if (chat.turns.isEmpty()) unsent.take(clip, chat.track.code)
        chat.restoreDraft(previous)
    }

    fun forgetConversation(clip: String, track: String) {
        saved.take(clip, track)
        if (last[clip]?.storageTrack == track) last.remove(clip)
    }

    fun forget(clip: String) {
        queries.remove(clip)
        attemptedOverviews.remove(clip)
        last.remove(clip)
        saved.forgetVideo(clip)
        unsent.forgetVideo(clip)
    }
}

internal data class ReaderVisit(
    val track: String?, val destination: ReaderDestination?, val seconds: Double? = null, val topic: VideoTopic? = null
)

internal fun VideoTopic.visit() = ReaderVisit(track, ReaderDestination.CHAT, topic = this)

internal fun TaskTarget.readerVisit(): ReaderVisit? = when (kind) {
    TaskKind.TRANSCRIPTION -> ReaderVisit(track, ReaderDestination.SUBTITLES)
    TaskKind.VIDEO_CHAT -> track?.let { VideoTopic.fromStorage(id, it).visit() } ?: ReaderVisit(null, ReaderDestination.CHAT)
    TaskKind.OVERVIEW -> ReaderVisit(track, ReaderDestination.OVERVIEW)
    TaskKind.GENERAL_CHAT -> null
}

internal class ReaderSessionState(
    val video: Video,
    val reading: ReadingState?,
    val scope: CoroutineScope,
    val drafts: ReaderDrafts? = null,
    initialVisit: ReaderVisit? = null
) {
    val query = mutableStateOf(drafts?.takeSearch(video.clipKey).orEmpty())
    val tracks = video.tracks.toMutableStateList()
    var active by mutableIntStateOf(0)
    val chats = mutableStateMapOf<String, ChatState>()
    var switchingTasks: List<Job?> = emptyList()
    private val shared = mutableMapOf<String, TrackChatState>()
    private val selected = mutableStateMapOf<String, VideoTopic>().apply {
        drafts?.lastTopic(video.clipKey)?.let { put(it.track, it) }
    }
    val activeTopic get() = tracks[active].code.let { selected[it] ?: VideoTopic(video.clipKey, it) }

    fun chat(reader: Reader, elapsed: () -> Long): ChatState {
        val topic = activeTopic
        val track = tracks[active]
        return chats.getOrPut(topic.storageTrack) {
            val assets = shared.getOrPut(track.code) { TrackChatState(reader, scope, track, reading?.notes(track)) }
            ChatState(reader, scope, track, reading?.notes(track, topic), topic, assets, elapsed).also {
                drafts?.restore(video.clipKey, it)
            }
        }
    }

    fun newConversation() {
        val track = tracks[active].code
        val blank = chats.values.firstOrNull { it.track.code == track && it.turns.isEmpty() && !it.generating }
        val topic = drafts?.takeUnsent(video.clipKey, track) ?: blank?.topic ?: VideoTopic.create(video.clipKey, track)
        visit(topic.visit())
    }

    fun forgetConversation(storageTrack: String) {
        val topic = VideoTopic.fromStorage(video.clipKey, storageTrack)
        chats.remove(storageTrack)
        reading?.forgetConversation(storageTrack)
        if (selected[topic.track] == topic) selected.remove(topic.track)
    }

    fun selectTopic(topic: VideoTopic) {
        if (topic.clip == video.clipKey && topic.track == tracks[active].code) selected[topic.track] = topic
    }

    var pendingVisit by mutableStateOf(
        initialVisit?.let { it.copy(track = it.track ?: reading?.preferred) }
            ?: reading?.preferred?.let { ReaderVisit(it, null) }
    )
    var allowAutoOverview by mutableStateOf(!video.offline && initialVisit == null && reading?.opensConversation == false)
        private set
    private var requests = 0L
    fun nextOverviewRequest(): Long = ++requests

    fun visit(target: ReaderVisit) {
        allowAutoOverview = false
        pendingVisit = target
    }
}

@Composable
internal fun ReaderApp(
    reader: Reader,
    mode: ReaderThemeMode = ReaderThemeMode.SYSTEM,
    palette: ReaderPalette = ReaderPalette.FLYME,
    fontSizeScale: Int = ReaderFontScale.DEFAULT,
    readingFont: FontFamily? = null,
    copy: (String) -> Unit,
    speech: ReaderSpeech? = null,
    boundaries: () -> StreamBoundaries? = { null },
    scale: ReadingScale? = null,
    prepared: Video? = null,
    reading: ReadingState? = null,
    retained: ReaderSessionState? = null,
    onBack: (() -> Unit)? = null,
    onOpenVideo: ((Double?) -> Unit)? = null,
    onSelectPage: (suspend (VideoPageItem) -> Unit)? = null,
    onOpenPartHit: (suspend (PartSearchTarget) -> Unit)? = null,
    onModels: (() -> Unit)? = null,
    sendAnki: (suspend (ReaderFile, AnkiAction) -> Unit)? = null,
    export: SubtitleExport? = null,
    share: ((String) -> Unit)? = null
) {
    var video by remember(reader, prepared, retained) { mutableStateOf(retained?.video ?: prepared) }
    var error by remember(reader) { mutableStateOf<String?>(null) }
    var attempt by remember { mutableIntStateOf(0) }
    LaunchedEffect(reader, attempt, prepared, retained) {
        if (retained != null || prepared != null) return@LaunchedEffect
        error = null
        try {
            video = reader.open()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            error = "读取离线字幕失败，请重新打包样本后重试。"
        }
    }
    SampleTheme(mode, palette, scale?.percent ?: fontSizeScale) {
        val clip = video
        if (clip == null) {
            ReaderWorkspace(
                clipKey = null,
                selectedTab = READER_TAB_SUBTITLES,
                loadingVideo = error == null,
                loadError = error,
                onRetryLoad = { attempt++ },
                modifier = Modifier.testTag("loading"),
                header = { _, _ -> },
                subtitlesContent = {},
                chatContent = {}
            )
        } else {
            CompositionLocalProvider(
                LocalSpeech provides speech,
                LocalStreamBoundaries provides boundaries,
                LocalCopyText provides { { _, text -> runCatching { copy(text) }.isSuccess } },
                LocalReadingScale provides scale,
                LocalReadingFont provides { readingFont },
                LocalWidgetHost provides rememberReaderWidgets(reader, sendAnki)
            ) {
                val scope = rememberCoroutineScope()
                val state = retained ?: remember(clip, reader, reading) { ReaderSessionState(clip, reading, scope) }
                Workspace(reader, state, onBack, onOpenVideo, onSelectPage, onOpenPartHit, onModels, export, copy, share)
            }
        }
    }
}

@Composable
private fun Workspace(
    reader: Reader,
    state: ReaderSessionState,
    onBack: (() -> Unit)?,
    onOpenVideo: ((Double?) -> Unit)?,
    onSelectPage: (suspend (VideoPageItem) -> Unit)?,
    onOpenPartHit: (suspend (PartSearchTarget) -> Unit)?,
    onModels: (() -> Unit)?,
    export: SubtitleExport?,
    copy: (String) -> Unit,
    share: ((String) -> Unit)?
) {
    val video = state.video
    val reading = state.reading
    val tracks = state.tracks
    val track = tracks[state.active]
    val scope = rememberCoroutineScope()
    val notes = reading?.notes(track)
    val elapsed = LocalElapsedRealtime.current
    val chat = state.chat(reader, elapsed)
    LaunchedEffect(chat, state.pendingVisit, reader.configured, reader.chatSettings.autoGenerateOverview) {
        if (!reader.sample && state.pendingVisit == null && state.allowAutoOverview) {
            state.drafts?.startOverview(video.clipKey, chat)
        }
    }
    val translation = chat.translation
    LaunchedEffect(translation, reader.translationProfile) { translation.configure() }
    val display = translation.display
    val translated = display.translatedTo != null
    val selection = rememberSubtitleSelection(video.clipKey, track.code, translated, track.cues.size)
    val choices = remember(video) {
        video.tracks.map { BiliSegmentOption(it.code, it.label, it.code) }
    }
    val tab = rememberSaveable(video.clipKey) {
        val startInChat = reading?.opensConversation == true || !reader.sample && reader.configured
        mutableStateOf(state.pendingVisit?.destination?.tab ?: if (startInChat) READER_TAB_CHAT else READER_TAB_SUBTITLES)
    }
    var overviewRequest by rememberSaveable(video.clipKey) { mutableLongStateOf(0L) }
    var jump by remember(state) { mutableStateOf<ReaderJump?>(null) }
    val cost by reader.costPrompt.collectAsState()
    cost?.let { prompt ->
        ChatCostGuardDialog(
            message = prompt.message,
            onConfirm = { prompt.decision.complete(true) },
            onDismiss = { prompt.decision.complete(false) }
        )
    }
    var pagesOpen by rememberSaveable(video.clipKey) { mutableStateOf(false) }
    val pageLabel = if (onSelectPage != null && video.pages.size > 1) {
        "P${video.pageIndex}/${video.pages.size}"
    } else null
    var pageError by remember(video) { mutableStateOf<String?>(null) }
    var pendingHit by remember(state) { mutableStateOf<PartSearchTarget?>(null) }
    val hit = pendingHit
    if (hit != null && onOpenPartHit != null) {
        OpeningPage(hit.pageIndex, { onOpenPartHit(hit) }) { message ->
            pendingHit = null
            pageError = message
        }
    }
    if (pagesOpen && onSelectPage != null) {
        VideoPages(video, onSelectPage, onDismiss = { message ->
            pagesOpen = false
            pageError = message
        })
    }
    var linkFailed by remember(video) { mutableStateOf(false) }
    val openVideo = onOpenVideo?.let { open ->
        { seconds: Double? -> linkFailed = runCatching { open(seconds) }.isFailure }
    }
    var exporting by remember(state) { mutableStateOf(false) }
    if (exporting && export != null) {
        SubtitleFileDialog(display, export, enabled = !chat.generating, onDismiss = { exporting = false })
    }
    var switching by remember { mutableStateOf(false) }
    var trackError by remember { mutableStateOf<String?>(null) }
    suspend fun switch(code: String) {
        val target = tracks.indexOfFirst { it.code == code }
        if (target < 0) {
            trackError = "原字幕轨已不可用，请选择其他字幕轨。"
            return
        }
        if (switching || exporting || target == state.active) return
        switching = true
        trackError = null
        try {
            val next = tracks[target]
            if (next.cues.isEmpty()) tracks[target] = reader.loadTrack(next)
            jump = null
            overviewRequest = 0L
            state.active = target
            reading?.activate(tracks[target])
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            trackError = "无法切换字幕，请重新选择字幕轨。"
        } finally {
            switching = false
        }
    }
    LaunchedEffect(state, state.pendingVisit) {
        val visit = state.pendingVisit ?: return@LaunchedEffect
        visit.track?.let { switch(it) }
        if (state.pendingVisit !== visit) return@LaunchedEffect
        val destination = visit.destination
        if (destination != null && (visit.track == null || tracks[state.active].code == visit.track)) {
            trackError = null
            visit.topic?.let(state::selectTopic)
            tab.value = destination.tab
            visit.seconds?.let { jump = ReaderJump(tracks[state.active].indexAt(it)) }
            overviewRequest = if (destination == ReaderDestination.OVERVIEW) state.nextOverviewRequest() else 0L
        }
        state.pendingVisit = null
    }

    Column(Modifier.fillMaxSize()) {
        when {
            switching -> BiliStatusDot("正在读取字幕…")
            trackError != null -> BiliStatusDot(trackError.orEmpty(), tone = BiliStatusTone.WARN)
            pageError != null -> BiliStatusDot(pageError.orEmpty(), tone = BiliStatusTone.WARN)
            linkFailed -> BiliStatusDot("无法打开原视频，请检查系统浏览器。", tone = BiliStatusTone.WARN)
            notes?.failed == true -> BiliStatusDot("无法保存本轨记录，请检查本机存储。", tone = BiliStatusTone.WARN)
        }
        val canSwitch = !switching && !exporting && !chat.summarizing && !translation.running
        val idle = canSwitch && !chat.generating
        val notice = LocalReaderNotice.current
        val shareText = share?.let { action ->
            { text: String ->
                if (runCatching { action(text) }.isFailure) notice("无法调起系统分享，请稍后重试。")
            }
        }
        translation.Status(idle)
        val selectTrack: (String) -> Unit = { code -> scope.launch { switch(code) } }
        VideoReader(
            clipKey = video.clipKey,
            title = if (pageLabel == null) video.title else {
                video.pages.getOrNull(video.pageIndex - 1)?.title?.takeIf { it.isNotBlank() } ?: video.title
            },
            language = track.code,
            cues = display.cues,
            translated = translated,
            translationAvailable = translation.translationAvailable,
            canSwitch = canSwitch,
            onSwitch = selectTrack,
            tracks = choices,
            quickSwitch = reader.sample,
            partSearch = if (onOpenPartHit != null && (video.multiPart || video.inSeason)) {
                PartSearchActions(video.multiPart, video.inSeason, reader::searchParts) { target ->
                    pageError = null
                    if (target.clipKey == video.clipKey) jump = ReaderJump(track.indexAt(target.seconds))
                    else pendingHit = target
                }
            } else null,
            jump = jump,
            initialSelection = reading?.selected(track) ?: -1,
            queryState = state.query,
            tabState = tab,
            highlighted = notes?.marked?.keys ?: emptySet(),
            onSelect = { reading?.select(track, it) },
            selection = selection,
            selectionActions = {
                SubtitleSelectionActions(
                    clipKey = video.clipKey,
                    selection = selection,
                    cues = display.cues,
                    endTime = Cue::end,
                    highlighted = notes?.marked?.keys.orEmpty(),
                    read = { ReadSelection(it.text) },
                    onToggleHighlight = notes?.let { entry -> { quote -> entry.toggle(quote.cueIndices) } },
                    onQuoteToChat = { quote ->
                        chat.quote = ChatQuoteAttachment.fromSubtitleQuote(quote)
                        jump = ReaderJump(quote.cueIndices.first(), toChat = true)
                    },
                    onCopySubtitle = { copy(it.text) },
                    onCopyTimestampUrl = { copy(it.timestampUrl(video)) },
                    onShare = shareText?.let { action -> { quote -> action(quote.share(video)) } },
                    quoteCard = { rememberQuoteCardAction(video, display, it, video.uploadDate) }
                )
            },
            onBack = onBack,
            onOpenVideo = openVideo,
            wideHeaderAction = pageLabel?.let { label ->
                { MultiPageChip(label, enabled = idle) { pagesOpen = true } }
            },
            actions = {
                translation.Switch(idle)
                SubtitleActions(
                    translation = translation,
                    pageLabel = if (LocalCompactVideoReader.current) pageLabel else null,
                    onOpenPages = { pagesOpen = true },
                    tracks = if (onOpenVideo == null || choices.size < 2) null else SubtitlePicker(
                        choices.map { SettingsOption(it.value, it.label) }, track.code, canSwitch, selectTrack
                    ),
                    canTranslate = idle && reader.translationProfile != null,
                    onCopy = { copy(video.summaryText(display)) },
                    onModels = onModels,
                    enabled = !switching && !exporting,
                    canExport = !chat.generating,
                    onShare = shareText?.let { action -> { action(video.summaryText(display)) } },
                    onExport = export?.let { { exporting = true } }
                )
            },
            companionContent = { index ->
                key(chat) {
                    chat.Chat(index, video.title, video.duration, onModels, openVideo,
                        video.initialQuestions, video.sourceChapters, overviewRequest,
                        onNew = state::newConversation,
                        canCaptureFrames = !reader.sample && !video.offline && video.bvid.isNotBlank() && video.cid.isNotBlank()
                    ) { jump = ReaderJump(it) }
                }
            }
        )
    }
}

@Composable
private fun VideoPages(
    video: Video, onSelect: suspend (VideoPageItem) -> Unit, onDismiss: (String?) -> Unit
) {
    var pending by remember(video.clipKey) { mutableStateOf<VideoPageItem?>(null) }
    val page = pending
    if (page == null) {
        MultiPagePickerDialog(
            pages = video.pages,
            currentPageIndex = video.pageIndex,
            currentCid = 0L,
            onSelectPage = {
                if (it.pageIndex == video.pageIndex) onDismiss(null) else pending = it
            },
            onDismiss = { onDismiss(null) }
        )
        return
    }
    OpeningPage(page.pageIndex, { onSelect(page) }, onDismiss)
}

@Composable
private fun OpeningPage(pageIndex: Int, open: suspend () -> Unit, onDismiss: (String?) -> Unit) {
    LaunchedEffect(pageIndex) {
        try {
            open()
            onDismiss(null)
        } catch (e: CancellationException) {
            throw e
        } catch (e: SubtitleUnavailable) {
            onDismiss(e.message)
        } catch (_: Exception) {
            onDismiss("无法打开 P$pageIndex，请检查网络后重试。")
        }
    }
    Dialog(onDismissRequest = { onDismiss(null) }) {
        BiliSurfaceCard {
            BiliStatusDot("正在打开 P$pageIndex…")
            BiliSecondaryButton("取消", { onDismiss(null) }, Modifier.testTag("reader_multip_cancel"))
        }
    }
}

private val exportFormats = listOf("srt", "vtt", "txt").map { BiliSegmentOption(it, it.uppercase(), "export-$it") }

@Composable
private fun SubtitleActions(
    translation: TranslationState,
    pageLabel: String?,
    onOpenPages: () -> Unit,
    tracks: SubtitlePicker?,
    canTranslate: Boolean,
    onCopy: () -> Unit,
    onModels: (() -> Unit)?,
    enabled: Boolean,
    canExport: Boolean,
    onShare: (() -> Unit)?,
    onExport: (() -> Unit)?
) {
    val focus = LocalFocusManager.current
    SubtitleOptionsMenu(
        enabled = enabled,
        onExport = onExport,
        onCopy = onCopy,
        onShare = onShare,
        tracks = tracks,
        target = translation.targets?.let { available ->
            SubtitlePicker(
                options = available.options.map { (code, name) -> SettingsOption(code, name) },
                selected = translation.target,
                enabled = canTranslate && !translation.running,
                onSelect = { code -> if (code != translation.target) translation.select(code) }
            )
        },
        exportEnabled = canExport,
        tags = SubtitleMenuTags("reader-actions", "export", "share"),
        onOpen = { focus.clearFocus() }
    ) { dismiss ->
        if (pageLabel != null) {
            DropdownMenuItem(
                text = { Text("分 P 选集 · $pageLabel") },
                modifier = Modifier.testTag("reader_multip_button"),
                enabled = canExport,
                onClick = {
                    dismiss()
                    onOpenPages()
                }
            )
        }
        ReadingScaleMenu()
        if (onModels != null) {
            DropdownMenuItem(text = { Text("模型设置") }, modifier = Modifier.testTag("reader-models"), onClick = {
                dismiss()
                onModels()
            })
        }
    }
}

internal class SubtitleExport(
    val prepare: suspend (Transcript, String, SubtitlePreferences) -> ReaderFile,
    val deliver: suspend (ReaderFile, save: Boolean) -> Unit
)

@Composable
private fun SubtitleFileDialog(track: Transcript, export: SubtitleExport, enabled: Boolean, onDismiss: () -> Unit) {
    val settings = LocalSubtitlePreferences.current
    val scope = rememberCoroutineScope()
    var selected by remember(settings.exportFormat) {
        mutableStateOf(exportFormats.firstOrNull { it.value == settings.exportFormat }?.value ?: exportFormats.first().value)
    }
    var file by remember(track, selected, settings) { mutableStateOf<ReaderFile?>(null) }
    var error by remember(track, selected, settings) { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }

    LaunchedEffect(track, selected, settings) {
        try {
            file = export.prepare(track, selected, settings)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            error = "生成字幕文件失败，请重新选择格式。"
        }
    }

    fun send(save: Boolean) {
        val prepared = file ?: return
        if (!enabled || busy) return
        busy = true
        error = null
        scope.launch {
            try {
                export.deliver(prepared, save)
                onDismiss()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                error = if (save) "无法保存字幕文件，请稍后重试。" else "无法调起系统分享，请稍后重试。"
            } finally {
                busy = false
            }
        }
    }

    SubtitleExportDialog(
        formats = exportFormats,
        selected = selected,
        onSelect = { selected = it },
        onDismiss = onDismiss,
        fileName = file?.name,
        busy = busy,
        error = error,
        ready = enabled && file != null,
        onShare = { send(save = false) },
        onSaveAs = { send(save = true) }
    )
}
