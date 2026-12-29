package com.biliscript.mobile.reader

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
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
import com.biliscript.mobile.chat.LocalVideoHistory
import com.biliscript.mobile.theme.*

@Composable
internal fun VideoReader(
    clipKey: String,
    title: String,
    language: String,
    cues: List<ReaderCue>,
    canSwitch: Boolean,
    onSwitch: (String) -> Unit,
    tracks: List<BiliSegmentOption<String>>,
    quickSwitch: Boolean,
    tabs: List<BiliSegmentOption<String>> = videoTabs,
    initialSelection: Int = -1,
    tabState: MutableState<String> = rememberSaveable(clipKey) { mutableStateOf(READER_TAB_SUBTITLES) },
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
    partSearch: PartSearchActions? = null,
    companionContent: @Composable (index: Int) -> Unit
) {
    val focus = LocalFocusManager.current
    var tab by tabState
    val positions = rememberCuePositions(clipKey)
    val selected = (positions[language] ?: initialSelection).takeIf { it in cues.indices } ?: -1
    var pending by remember(clipKey, language) { mutableStateOf<ReaderJump?>(null) }
    var query by queryState

    fun switch(code: String) {
        focus.clearFocus()
        onSwitch(code)
    }

    fun select(index: Int) {
        focus.clearFocus()
        positions[language] = index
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
                val alternate = if (quickSwitch) tracks.singleOrNull { it.value != language } else null
                VideoReaderHeader(
                    wide = wide,
                    selected = tab,
                    enabled = true,
                    onSelectTab = {
                        focus.clearFocus()
                        tab = it
                    },
                    onOpenHistory = LocalVideoHistory.current,
                    onOpenVideo = onOpenVideo?.let { open -> { open(null) } },
                    onBack = onBack,
                    tabs = tabs,
                    fallbackLeading = count,
                    trackLabel = alternate?.label ?: "字幕轨",
                    trackAction = {
                        when {
                            wide && alternate != null -> ReaderSegments(
                                options = tracks,
                                selected = language,
                                onSelect = ::switch,
                                enabled = canSwitch,
                                role = Role.RadioButton,
                                modifier = Modifier.width(136.dp)
                            )
                            alternate != null -> ReaderAction(alternate.label, alternate.value, canSwitch) {
                                switch(alternate.value)
                            }
                            !wide && tracks.size == 1 -> count()
                            else -> TrackMenu(tracks, language, canSwitch, ::switch)
                        }
                    }
                ) { leading, source ->
                    Row(
                        Modifier.fillMaxWidth().padding(
                            horizontal = BiliScriptTheme.pageGutter,
                            vertical = BiliScriptSpacing.detail
                        ),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
                    ) {
                        leading()
                        if (wideHeaderAction == null) count() else wideHeaderAction()
                        Text(
                            text = title,
                            modifier = Modifier.weight(1f),
                            style = BiliScriptTheme.typography.listTitle,
                            color = BiliScriptTheme.colors.textPrimary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                        source()
                    }
                }
            },
            subtitlesContent = {
                SubtitlePane(
                    clipKey = clipKey,
                    trackId = language,
                    cues = cues,
                    translated = translated,
                    translationAvailable = translationAvailable,
                    partSearch = partSearch,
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
