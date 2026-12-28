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
import com.biliscript.mobile.reader.MultiPageChip
import com.biliscript.mobile.reader.MultiPagePickerDialog
import com.biliscript.mobile.reader.VideoPageItem
import com.biliscript.mobile.reader.READER_TAB_SUBTITLES
import com.biliscript.mobile.reader.ReaderWorkspace
import com.biliscript.mobile.reader.rememberSubtitleSelection
import com.biliscript.mobile.reader.SubtitleExportDialog
import com.biliscript.mobile.reader.SubtitleMenuTags
import com.biliscript.mobile.reader.SubtitleOptionsMenu
import com.biliscript.mobile.reader.SubtitlePicker
import com.biliscript.mobile.reader.SubtitleSelectionCapsule
import com.biliscript.mobile.reader.buildSubtitleQuoteDraft
import com.biliscript.mobile.sample.BilingualReader
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.sample.ReaderJump
import com.biliscript.mobile.settings.SettingsOption
import com.biliscript.mobile.theme.*
import com.biliscript.mobile.widgets.AnkiAction
import com.biliscript.mobile.widgets.LocalWidgetHost
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

// 切换视频时保留当前窗口的检索词和未发送内容，不延长网络请求和 QuickJS 的寿命。
internal class ReaderDrafts {
    private val saved = mutableMapOf<Pair<String, String>, ConversationDraft>()
    private val queries = mutableMapOf<String, String>()
    private val attemptedOverviews = mutableSetOf<String>()

    fun startOverview(clip: String, chat: ChatState) {
        if (!chat.reader.chatSettings.autoGenerateOverview || !chat.reader.configured ||
            chat.overview != null || chat.generating || chat.summaryError != null || chat.track.cues.isEmpty()) return
        if (attemptedOverviews.add(clip)) chat.summarize(forceRefresh = false)
    }

    fun leave(page: ReaderSessionState) {
        val query = page.query.value
        if (query.isNotEmpty()) queries[page.video.clipKey] = query
        page.chats.forEach { (track, chat) ->
            if (chat.input.hasPayload || chat.draft.isNotEmpty() || chat.queue.hasItems) {
                saved[page.video.clipKey to track] = chat.captureDraft()
            }
        }
    }

    fun takeSearch(clip: String) = queries.remove(clip).orEmpty()

    fun restore(clip: String, chat: ChatState) {
        saved.remove(clip to chat.track.code)?.let(chat::restoreDraft)
    }

    fun forgetConversation(clip: String, track: String) {
        saved.remove(clip to track)
    }

    fun forget(clip: String) {
        queries.remove(clip)
        attemptedOverviews.remove(clip)
        saved.keys.removeAll { it.first == clip }
    }
}

internal class ReaderSessionState(
    val video: Video,
    val reading: ReadingState?,
    val scope: CoroutineScope,
    val drafts: ReaderDrafts? = null
) {
    val query = mutableStateOf(drafts?.takeSearch(video.clipKey).orEmpty())
    val tracks = video.tracks.toMutableStateList()
    var active by mutableIntStateOf(0)
    val chats = mutableMapOf<String, ChatState>()
    var pendingTrack by mutableStateOf(reading?.preferred)
    var showConversation by mutableStateOf(false)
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
                LocalWidgetHost provides remember(reader, sendAnki) { ReaderWidgets(reader, sendAnki) }
            ) {
                val scope = rememberCoroutineScope()
                val state = retained ?: remember(clip, reader, reading) { ReaderSessionState(clip, reading, scope) }
                Workspace(reader, state, onBack, onOpenVideo, onSelectPage, onModels, export, copy, share)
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
    val chat = state.chats.getOrPut(track.code) {
        ChatState(reader, state.scope, track, notes, elapsed).also { state.drafts?.restore(video.clipKey, it) }
    }
    LaunchedEffect(chat, state.pendingTrack, reader.configured, reader.chatSettings.autoGenerateOverview) {
        if (!reader.sample && state.pendingTrack == null && reading?.opensConversation == false) {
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
        if (switching || exporting || chat.generating || target == state.active) return
        switching = true
        trackError = null
        try {
            val next = tracks[target]
            if (next.cues.isEmpty()) tracks[target] = reader.loadTrack(next)
            jump = null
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
    LaunchedEffect(state, state.pendingTrack) {
        val requested = state.pendingTrack ?: return@LaunchedEffect
        switch(requested)
        val restored = tracks[state.active]
        if (state.showConversation && restored.code == requested) {
            jump = ReaderJump(reading?.selected(restored) ?: 0, toChat = true)
        }
        state.pendingTrack = null
        state.showConversation = false
    }

    Column(Modifier.fillMaxSize()) {
        when {
            switching -> BiliStatusDot("正在读取字幕…")
            trackError != null -> BiliStatusDot(trackError.orEmpty(), tone = BiliStatusTone.WARN)
            pageError != null -> BiliStatusDot(pageError.orEmpty(), tone = BiliStatusTone.WARN)
            linkFailed -> BiliStatusDot("无法打开原视频，请检查系统浏览器。", tone = BiliStatusTone.WARN)
            notes?.failed == true -> BiliStatusDot("无法保存本轨记录，请检查本机存储。", tone = BiliStatusTone.WARN)
        }
        val idle = !chat.generating && !switching && !exporting
        translation.Status(idle)
        val selectTrack: (String) -> Unit = { code -> scope.launch { switch(code) } }
        BilingualReader(
            clipKey = video.clipKey,
            title = if (pageLabel == null) video.title else {
                video.pages.getOrNull(video.pageIndex - 1)?.title?.takeIf { it.isNotBlank() } ?: video.title
            },
            language = track.code,
            cues = display.cues,
            translated = translated,
            canSwitch = idle,
            onSwitch = selectTrack,
            tracks = choices,
            jump = jump,
            initialSelection = reading?.selected(track) ?: -1,
            queryState = state.query,
            startInChat = reading?.opensConversation == true || !reader.sample && reader.configured,
            highlighted = notes?.marked?.keys ?: emptySet(),
            onSelect = { reading?.select(track, it) },
            selection = selection,
            selectionActions = {
                val indices = selection.indices
                val quote = remember(indices, display) {
                    buildSubtitleQuoteDraft(video.clipKey, indices, display.cues) { it.end }
                }
                if (quote != null) {
                    SubtitleSelectionCapsule(
                        selectedCount = indices.size,
                        read = { ReadSelection(quote.text) },
                        multiSelectMode = selection.multiple,
                        allHighlighted = notes != null && indices.all { it in notes.marked },
                        onToggleHighlight = notes?.let { state -> { state.toggle(quote.cueIndices) } },
                        onQuoteToChat = {
                            chat.quote = ChatQuoteAttachment.fromSubtitleQuote(quote)
                            jump = ReaderJump(quote.cueIndices.first(), toChat = true)
                        },
                        onCopySubtitle = { copy(quote.text) },
                        onCopyTimestampUrl = { copy(quote.timestampUrl(video)) },
                        onShare = share?.let { action -> { action(quote.share(video)) } },
                        onOpenQuoteCard = rememberQuoteCardAction(video, display, quote, video.uploadDate),
                        onClearSelection = selection::clear,
                        modifier = Modifier.padding(horizontal = BiliScriptTheme.pageGutter, vertical = BiliScriptSpacing.detail)
                    )
                }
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
                        choices.map { SettingsOption(it.value, it.label) }, track.code, idle, selectTrack
                    ),
                    canTranslate = idle && reader.translationProfile != null,
                    onCopy = { copy(video.summaryText(display)) },
                    onModels = onModels,
                    enabled = !switching && !exporting,
                    canExport = !chat.generating,
                    onShare = share?.let { action -> { action(video.summaryText(display)) } },
                    onExport = export?.let { { exporting = true } }
                )
            },
            companionContent = { index ->
                key(track.code) {
                    chat.Chat(index, video.title, video.duration, onModels, openVideo,
                        video.initialQuestions, video.sourceChapters) { jump = ReaderJump(it) }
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
    LaunchedEffect(page) {
        try {
            onSelect(page)
            onDismiss(null)
        } catch (e: CancellationException) {
            throw e
        } catch (e: SubtitleUnavailable) {
            onDismiss(e.message)
        } catch (_: Exception) {
            onDismiss("无法打开 P${page.pageIndex}，请检查网络后重试。")
        }
    }
    Dialog(onDismissRequest = { onDismiss(null) }) {
        BiliSurfaceCard {
            BiliStatusDot("正在打开 P${page.pageIndex}…")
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
