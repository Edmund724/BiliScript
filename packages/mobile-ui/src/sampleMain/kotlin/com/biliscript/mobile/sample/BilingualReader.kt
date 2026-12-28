package com.biliscript.mobile.sample

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.chat.ConversationHistoryButton
import com.biliscript.mobile.chat.LocalVideoHistory
import com.biliscript.mobile.reader.*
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

private val languages = listOf(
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
    tracks: List<BiliSegmentOption<String>> = languages,
    initialSelection: Int = -1,
    startInChat: Boolean = false,
    queryState: MutableState<String> = rememberSaveable(clipKey) { mutableStateOf("") },
    translated: Boolean = false,
    translationAvailable: Boolean = false,
    jump: ReaderJump? = null,
    highlighted: Set<Int> = emptySet(),
    onSelect: (Int) -> Unit = {},
    selection: SubtitleSelection? = null,
    selectionActions: @Composable () -> Unit = {},
    onBack: (() -> Unit)? = null,
    onOpenVideo: ((Double?) -> Unit)? = null,
    wideHeaderAction: (@Composable () -> Unit)? = null,
    actions: @Composable () -> Unit = {},
    companionContent: @Composable (index: Int) -> Unit
) {
    val focus = LocalFocusManager.current
    var tab by rememberSaveable(clipKey) {
        mutableStateOf(if (startInChat) READER_TAB_CHAT else READER_TAB_SUBTITLES)
    }
    var selected by rememberSaveable(clipKey, language) { mutableIntStateOf(initialSelection) }
    var pending by remember(clipKey, language) { mutableStateOf<ReaderJump?>(null) }
    var query by queryState

    fun switch(code: String) {
        focus.clearFocus()
        onSwitch(code)
    }

    fun select(index: Int) {
        focus.clearFocus()
        selected = index
        onSelect(index)
    }

    LaunchedEffect(jump) {
        if (jump != null && jump.index in cues.indices) {
            query = ""
            tab = if (jump.toChat) READER_TAB_CHAT else READER_TAB_SUBTITLES
            selection?.clear()
            select(jump.index)
            pending = jump
        }
    }

    Box(Modifier.fillMaxSize().testTag("workspace")) {
        ReaderWorkspace(
            clipKey = clipKey,
            selectedTab = tab,
            onRetryLoad = {},
            header = { wide, _ ->
                val count: @Composable () -> Unit = {
                    Text(
                        "${cues.size} 段",
                        modifier = Modifier.testTag("count"),
                        style = tabularNumberStyle(MaterialTheme.typography.labelMedium),
                        color = BiliScriptTheme.colors.textSecondary,
                        maxLines = 1
                    )
                }
                val history = LocalVideoHistory.current
                val back: @Composable () -> Unit = {
                    if (onBack != null) {
                        BiliTouchIconButton(
                            onClick = onBack, contentDescription = "返回", modifier = Modifier.testTag("reader-back")
                        ) { Icon(ReaderIcons.arrowBack, contentDescription = null) }
                    } else {
                        Box(Modifier.padding(start = BiliScriptSpacing.related)) { count() }
                    }
                }
                if (wide) {
                    Row(
                        Modifier.fillMaxWidth().padding(
                            horizontal = BiliScriptTheme.pageGutter,
                            vertical = BiliScriptSpacing.detail
                        ),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
                    ) {
                        if (onBack != null) back()
                        if (history != null) ConversationHistoryButton(history)
                        if (wideHeaderAction == null) count() else wideHeaderAction()
                        Text(
                            text = title,
                            modifier = Modifier.weight(1f),
                            style = BiliScriptTheme.typography.listTitle,
                            color = BiliScriptTheme.colors.textPrimary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                        if (onOpenVideo != null) {
                            OpenVideoLink(enabled = true) { onOpenVideo(null) }
                        } else if (tracks == languages) {
                            ReaderSegments(
                                options = tracks,
                                selected = language,
                                onSelect = ::switch,
                                enabled = canSwitch,
                                role = Role.RadioButton,
                                modifier = Modifier.width(136.dp)
                            )
                        } else {
                            TrackMenu(tracks, language, canSwitch, ::switch)
                        }
                    }
                } else {
                    val alternate = if (tracks == languages) tracks.first { it.value != language } else null
                    VideoReaderTopBar(
                        tabs = tabs,
                        selected = tab,
                        enabled = true,
                        onSelectTab = {
                            focus.clearFocus()
                            tab = it
                        },
                        leading = {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                if (onBack != null || history == null) back()
                                if (history != null) ConversationHistoryButton(history)
                            }
                        },
                        leadingWidth = if (history != null && onBack != null) BiliScriptTouchMin * 2 else BiliScriptTouchMin,
                        trailingLabel = if (onOpenVideo != null) "去 B 站" else alternate?.label ?: "字幕轨",
                        trailing = { showLabel ->
                            if (onOpenVideo != null) {
                                OpenVideoLink(enabled = true, showLabel) { onOpenVideo(null) }
                            } else if (alternate != null) {
                                ReaderAction(alternate.label, alternate.value, canSwitch) { switch(alternate.value) }
                            } else if (tracks.size == 1) {
                                count()
                            } else {
                                TrackMenu(tracks, language, canSwitch, ::switch)
                            }
                        }
                    )
                }
            },
            subtitlesContent = {
                SubtitlePane(
                    clipKey = clipKey,
                    trackId = language,
                    cues = cues,
                    translated = translated,
                    translationAvailable = translationAvailable,
                    query = query,
                    onQueryChange = { query = it },
                    selection = selection,
                    highlighted = highlighted,
                    currentIndex = selected,
                    pending = pending,
                    onScrolled = { pending = null },
                    onSelect = ::select,
                    onJump = { index ->
                        if (onOpenVideo != null) onOpenVideo(cues[index].from) else select(index)
                    },
                    actions = actions,
                    selectionActions = selectionActions
                )
            },
            chatContent = { companionContent(selected.coerceAtLeast(0)) }
        )
    }
}

@Composable
private fun ReaderAction(label: String, tag: String, enabled: Boolean, onClick: () -> Unit) {
    Box(
        Modifier.clip(CircleShape)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .testTag(tag)
            .sizeIn(minWidth = BiliScriptTouchMin, minHeight = BiliScriptTouchMin),
        contentAlignment = Alignment.Center
    ) {
        Text(
            label,
            style = MaterialTheme.typography.labelLarge,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            color = if (enabled) BiliScriptTheme.colors.textSecondary else BiliScriptTheme.colors.textFaint
        )
    }
}

@Composable
private fun TrackMenu(
    tracks: List<BiliSegmentOption<String>>,
    language: String,
    enabled: Boolean,
    onSelect: (String) -> Unit
) {
    if (tracks.size < 2) return
    var expanded by remember { mutableStateOf(false) }
    Box {
        ReaderAction("字幕轨", "reader-tracks", enabled) { expanded = true }
        DropdownMenu(expanded, onDismissRequest = { expanded = false }) {
            tracks.forEach { track ->
                DropdownMenuItem(
                    text = { Text(track.label) },
                    enabled = track.value != language,
                    onClick = {
                        expanded = false
                        onSelect(track.value)
                    }
                )
            }
        }
    }
}
