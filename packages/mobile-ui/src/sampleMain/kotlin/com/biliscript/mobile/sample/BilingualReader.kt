package com.biliscript.mobile.sample

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import com.biliscript.mobile.reader.ReaderCue
import com.biliscript.mobile.reader.VideoReader
import com.biliscript.mobile.reader.videoTabs
import com.biliscript.mobile.theme.*

@Composable
internal fun SampleTheme(
    mode: ReaderThemeMode = ReaderThemeMode.SYSTEM,
    palette: ReaderPalette = ReaderPalette.FLYME,
    fontSizeScale: Int = ReaderFontScale.DEFAULT,
    content: @Composable () -> Unit
) {
    BoxWithConstraints(Modifier.fillMaxSize()) {
        MobileTheme(mode, palette, maxWidth, fontSizeScale) {
            Box(Modifier.fillMaxSize().background(BiliScriptTheme.colors.canvas).safeDrawingPadding()) {
                content()
            }
        }
    }
}

private val bilingualTracks = listOf(
    BiliSegmentOption("zh", "中文", "zh"),
    BiliSegmentOption("en", "英文", "en")
)

@Composable
internal fun BilingualReader(
    clipKey: String,
    title: String,
    language: String,
    cues: List<ReaderCue>,
    canSwitch: Boolean,
    onSwitch: (String) -> Unit,
    tabs: List<BiliSegmentOption<String>> = videoTabs,
    translated: Boolean = false,
    actions: @Composable () -> Unit = {},
    companionContent: @Composable (index: Int) -> Unit
) {
    VideoReader(
        clipKey = clipKey,
        title = title,
        language = language,
        cues = cues,
        canSwitch = canSwitch,
        onSwitch = onSwitch,
        tracks = bilingualTracks,
        quickSwitch = true,
        tabs = tabs,
        translated = translated,
        actions = actions,
        companionContent = companionContent
    )
}
