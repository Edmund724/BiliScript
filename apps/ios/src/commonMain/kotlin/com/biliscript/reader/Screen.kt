package com.biliscript.reader

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.chat.LocalElapsedRealtime
import com.biliscript.mobile.chat.LocalStreamBoundaries
import com.biliscript.mobile.chat.StreamBoundaries
import com.biliscript.mobile.reader.READER_TAB_SUBTITLES
import com.biliscript.mobile.reader.ReaderWorkspace
import com.biliscript.mobile.reader.rememberSubtitleSelection
import com.biliscript.mobile.reader.SubtitleSelectionCapsule
import com.biliscript.mobile.reader.buildSubtitleQuoteDraft
import com.biliscript.mobile.sample.BilingualReader
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.sample.ReaderJump
import com.biliscript.mobile.theme.*
import com.biliscript.mobile.widgets.AnkiAction
import com.biliscript.mobile.widgets.LocalWidgetHost
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

internal class ReaderSessionState(
    val video: Video,
    val reading: ReadingState?,
    val scope: CoroutineScope
) {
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
    onModels: (() -> Unit)? = null,
    sendAnki: (suspend (ReaderFile, AnkiAction) -> Unit)? = null,
    export: (suspend (Transcript, String) -> Unit)? = null,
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
                Workspace(reader, state, onBack, onModels, export, copy, share)
            }
        }
    }
}

@Composable
private fun Workspace(
    reader: Reader,
    state: ReaderSessionState,
    onBack: (() -> Unit)?,
    onModels: (() -> Unit)?,
    export: (suspend (Transcript, String) -> Unit)?,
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
    val chat = state.chats.getOrPut(track.code) { ChatState(reader, state.scope, track, notes, elapsed) }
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
        AlertDialog(
            onDismissRequest = { prompt.decision.complete(false) },
            title = { Text("确认本次费用") },
            text = { Text(prompt.message) },
            confirmButton = { TextButton(onClick = { prompt.decision.complete(true) }) { Text("继续") } },
            dismissButton = { TextButton(onClick = { prompt.decision.complete(false) }) { Text("取消") } }
        )
    }
    var exporting by remember { mutableStateOf(false) }
    var exportFailed by remember(track) { mutableStateOf(false) }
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
            if (next.cues.isEmpty()) tracks[target] = next.copy(cues = reader.loadTrack(code))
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
            exporting -> BiliStatusDot("正在导出字幕…")
            exportFailed -> BiliStatusDot("导出字幕失败，请重试。", tone = BiliStatusTone.WARN)
            switching -> BiliStatusDot("正在读取字幕…")
            trackError != null -> BiliStatusDot(trackError.orEmpty(), tone = BiliStatusTone.WARN)
            notes?.failed == true -> BiliStatusDot("无法保存本轨记录，请检查本机存储。", tone = BiliStatusTone.WARN)
        }
        val idle = !chat.generating && !switching && !exporting
        translation.Status(idle)
        BilingualReader(
            clipKey = video.clipKey,
            title = video.title,
            language = track.code,
            cues = display.cues,
            translated = translated,
            canSwitch = idle,
            onSwitch = { code -> scope.launch { switch(code) } },
            tracks = choices,
            jump = jump,
            initialSelection = reading?.selected(track) ?: -1,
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
                            chat.draft = quote.draft() + "\n" + chat.draft
                            jump = ReaderJump(quote.cueIndices.first(), toChat = true)
                        },
                        onCopySubtitle = { copy(quote.text) },
                        onCopyTimestampUrl = { copy(quote.timestampUrl(video)) },
                        onShare = share?.let { action -> { action(quote.share(video)) } },
                        onClearSelection = selection::clear,
                        modifier = Modifier.padding(horizontal = BiliScriptTheme.pageGutter, vertical = BiliScriptSpacing.detail)
                    )
                }
            },
            onBack = onBack,
            actions = {
                translation.Switch(idle)
                SubtitleActions(
                    translation = translation,
                    canTranslate = idle && reader.configured,
                    onCopy = { copy(video.summaryText(display)) },
                    onModels = onModels,
                    enabled = !switching && !exporting,
                    canExport = export != null && !chat.generating,
                    onShare = share?.let { action -> { action(video.summaryText(display)) } },
                    onExport = { format ->
                        scope.launch {
                            exportFailed = false
                            exporting = true
                            try {
                                checkNotNull(export)(display, format)
                            } catch (e: CancellationException) {
                                throw e
                            } catch (_: Exception) {
                                exportFailed = true
                            } finally {
                                exporting = false
                            }
                        }
                    }
                )
            },
            companionContent = { index ->
                key(track.code) { chat.Chat(index, video.title, video.duration, onModels) { jump = ReaderJump(it) } }
            }
        )
    }
}

@Composable
private fun SubtitleActions(
    translation: TranslationState,
    canTranslate: Boolean,
    onCopy: () -> Unit,
    onModels: (() -> Unit)?,
    enabled: Boolean,
    canExport: Boolean,
    onShare: (() -> Unit)?,
    onExport: (String) -> Unit
) {
    val focus = LocalFocusManager.current
    var expanded by remember { mutableStateOf(false) }
    var formats by remember { mutableStateOf(false) }
    var targets by remember { mutableStateOf(false) }
    Box {
        BiliTouchIconButton(
            onClick = {
                focus.clearFocus()
                expanded = true
            },
            contentDescription = "字幕选项",
            modifier = Modifier.testTag("reader-actions"),
            enabled = enabled,
            tint = BiliScriptTheme.colors.textSecondary
        ) { Icon(ReaderIcons.moreVert, contentDescription = null, modifier = Modifier.size(20.dp)) }
        DropdownMenu(expanded, onDismissRequest = { expanded = false }) {
            ReadingScaleMenu()
            if (onModels != null) {
                DropdownMenuItem(text = { Text("模型设置") }, modifier = Modifier.testTag("reader-models"), onClick = {
                    expanded = false
                    onModels()
                })
            }
            DropdownMenuItem(text = { Text("复制字幕和提示词") }, modifier = Modifier.testTag("subtitle_copy_summary"),
                onClick = {
                    expanded = false
                    onCopy()
                })
            if (onShare != null) {
                DropdownMenuItem(text = { Text("发给 AI") }, modifier = Modifier.testTag("share"), onClick = {
                    expanded = false
                    onShare()
                })
            }
            DropdownMenuItem(text = { Text("导出字幕") }, modifier = Modifier.testTag("export"),
                enabled = canExport, onClick = {
                    expanded = false
                    formats = true
                })
            translation.targets?.let { available ->
                DropdownMenuItem(text = { Text("译至 " + available.options[translation.target].orEmpty()) },
                    modifier = Modifier.testTag("subtitle_target_lang_picker"), enabled = canTranslate, onClick = {
                        expanded = false
                        targets = true
                    })
            }
        }
        DropdownMenu(targets, onDismissRequest = { targets = false }) {
            translation.targets?.options?.forEach { (code, name) ->
                DropdownMenuItem(text = { Text(name) }, modifier = Modifier.testTag("translate-$code"),
                    enabled = canTranslate && translation.target != code, onClick = {
                        targets = false
                        translation.select(code)
                    })
            }
        }
        DropdownMenu(formats, onDismissRequest = { formats = false }) {
            listOf("srt", "vtt", "txt").forEach { format ->
                DropdownMenuItem(text = { Text(format.uppercase()) }, modifier = Modifier.testTag("export-$format"),
                    onClick = {
                        formats = false
                        onExport(format)
                    })
            }
        }
    }
}
