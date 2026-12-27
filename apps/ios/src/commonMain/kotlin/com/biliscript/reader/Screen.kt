package com.biliscript.reader

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import com.biliscript.mobile.reader.READER_TAB_SUBTITLES
import com.biliscript.mobile.reader.ReaderWorkspace
import com.biliscript.mobile.sample.BilingualReader
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.sample.ReaderJump
import com.biliscript.mobile.theme.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

@Composable
internal fun ReaderApp(
    reader: Reader,
    mode: ReaderThemeMode = ReaderThemeMode.SYSTEM,
    palette: ReaderPalette = ReaderPalette.FLYME,
    fontSizeScale: Int = ReaderFontScale.DEFAULT,
    readingFont: FontFamily? = null,
    prepared: Video? = null,
    reading: ReadingState? = null,
    onBack: (() -> Unit)? = null,
    onModels: (() -> Unit)? = null,
    share: ((String) -> Unit)? = null
) {
    var video by remember(reader, prepared) { mutableStateOf(prepared) }
    var error by remember(reader) { mutableStateOf<String?>(null) }
    var attempt by remember { mutableIntStateOf(0) }
    LaunchedEffect(reader, attempt) {
        if (prepared != null) return@LaunchedEffect
        error = null
        try {
            video = reader.open()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            error = "读取离线字幕失败，请重新打包样本后重试。"
        }
    }
    SampleTheme(mode, palette, fontSizeScale) {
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
            CompositionLocalProvider(LocalReadingFont provides { readingFont }) {
                Workspace(reader, clip, reading, onBack, onModels, share)
            }
        }
    }
}

@Composable
private fun Workspace(
    reader: Reader,
    video: Video,
    reading: ReadingState?,
    onBack: (() -> Unit)?,
    onModels: (() -> Unit)?,
    share: ((String) -> Unit)?
) {
    val tracks = remember(video) { video.tracks.toMutableStateList() }
    var active by remember(video) { mutableIntStateOf(0) }
    val track = tracks[active]
    val scope = rememberCoroutineScope()
    val chats = remember(video, reader) { mutableMapOf<String, ChatState>() }
    val notes = reading?.notes(track)
    val chat = chats.getOrPut(track.code) { ChatState(reader, scope, track, notes) }
    val choices = remember(video) {
        video.tracks.map { BiliSegmentOption(it.code, it.label, it.code) }
    }
    var jump by remember(track) { mutableStateOf<ReaderJump?>(null) }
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
    var switching by remember { mutableStateOf(false) }
    var trackError by remember { mutableStateOf<String?>(null) }
    suspend fun switch(code: String) {
        val target = tracks.indexOfFirst { it.code == code }
        if (switching || chat.generating || target < 0 || target == active) return
        switching = true
        trackError = null
        try {
            val next = tracks[target]
            if (next.cues.isEmpty()) tracks[target] = next.copy(cues = reader.loadTrack(code))
            active = target
            reading?.activate(tracks[target])
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            trackError = "无法切换字幕，请重新选择字幕轨。"
        } finally {
            switching = false
        }
    }
    LaunchedEffect(video, reading) { reading?.preferred?.let { switch(it) } }

    Column(Modifier.fillMaxSize()) {
        when {
            switching -> BiliStatusDot("正在读取字幕…")
            trackError != null -> BiliStatusDot(trackError.orEmpty(), tone = BiliStatusTone.WARN)
            notes?.failed == true -> BiliStatusDot("无法保存本轨记录，请检查本机存储。", tone = BiliStatusTone.WARN)
        }
        BilingualReader(
            clipKey = video.clipKey,
            title = video.title,
            language = track.code,
            cues = track.cues,
            canSwitch = !chat.generating && !switching,
            onSwitch = { code -> scope.launch { switch(code) } },
            tracks = choices,
            jump = jump,
            initialSelection = reading?.selected(track) ?: -1,
            highlighted = if (notes == null) emptySet() else remember(track, notes) {
                derivedStateOf {
                    val marks = notes.marks.toSet()
                    track.cues.indices.filterTo(mutableSetOf()) { track.cues[it].from in marks }
                }
            }.value,
            onSelect = { reading?.select(track, it) },
            onLongPress = notes?.let { state -> { index: Int -> state.toggle(track.cues[index]) } },
            onBack = onBack,
            actions = {
                if (share != null && track.cues.any { it.content.isNotBlank() }) {
                    BiliSecondaryButton(
                        "发给 AI", { share(video.summaryText(track)) },
                        modifier = Modifier.testTag("share"), minHeight = BiliScriptTouchMin
                    )
                }
            },
            companionContent = { index ->
                if (reader.configured) {
                    key(track.code) { chat.Chat(index) { jump = ReaderJump(it) } }
                } else {
                    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        if (onModels != null) {
                            BiliPrimaryButton("设置对话模型", onModels)
                        } else {
                            BiliEmptyStateText("可在字幕页将原文发给 AI。")
                        }
                    }
                }
            }
        )
    }
}
