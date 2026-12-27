package com.biliscript.reader

import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import com.biliscript.mobile.reader.READER_TAB_SUBTITLES
import com.biliscript.mobile.reader.ReaderWorkspace
import com.biliscript.mobile.sample.BilingualReader
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.theme.BiliSecondaryButton
import com.biliscript.mobile.theme.BiliScriptTouchMin
import com.biliscript.mobile.theme.LocalReadingFont
import com.biliscript.mobile.theme.ReaderFontScale
import com.biliscript.mobile.theme.ReaderPalette
import com.biliscript.mobile.theme.ReaderThemeMode
import kotlinx.coroutines.CancellationException

@Composable
internal fun ReaderApp(
    reader: Reader,
    mode: ReaderThemeMode = ReaderThemeMode.SYSTEM,
    palette: ReaderPalette = ReaderPalette.FLYME,
    fontSizeScale: Int = ReaderFontScale.DEFAULT,
    readingFont: FontFamily? = null,
    share: ((String) -> Unit)? = null
) {
    var video by remember(reader) { mutableStateOf<Video?>(null) }
    var error by remember(reader) { mutableStateOf<String?>(null) }
    var attempt by remember { mutableIntStateOf(0) }
    LaunchedEffect(reader, attempt) {
        error = null
        try {
            video = reader.open()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            error = "加载字幕失败，请重新构建样本。\n" + (e.message ?: e.toString())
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
                Workspace(reader, clip, share)
            }
        }
    }
}

@Composable
private fun Workspace(reader: Reader, video: Video, share: ((String) -> Unit)?) {
    var language by rememberSaveable(video.clipKey) { mutableStateOf(video.tracks.first().code) }
    val scope = rememberCoroutineScope()
    val chats = remember(video, reader) { video.tracks.associate { it.code to ChatState(reader, scope, it) } }
    val chat = chats.getValue(language)
    BilingualReader(
        clipKey = video.clipKey,
        title = video.title,
        language = language,
        cues = chat.track.cues,
        canSwitch = !chat.busy,
        onSwitch = { if (!chat.busy) language = it },
        actions = {
            if (share != null && chat.track.cues.any { it.content.isNotBlank() }) {
                BiliSecondaryButton(
                    "发给 AI", { share(video.summaryText(chat.track)) },
                    modifier = Modifier.testTag("share"), minHeight = BiliScriptTouchMin
                )
            }
        },
        companionContent = { index -> key(language) { chat.Chat(index) } }
    )
}
