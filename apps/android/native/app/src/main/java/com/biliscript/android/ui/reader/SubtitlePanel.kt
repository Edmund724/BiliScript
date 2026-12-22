package com.biliscript.android.ui.reader

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.graphics.Bitmap
import android.view.KeyEvent
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import com.biliscript.android.ui.navigation.CtrlShortcut
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.AutoAwesome
import androidx.compose.material.icons.outlined.BookmarkAdd
import androidx.compose.material.icons.outlined.BookmarkRemove
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.Download
import androidx.compose.material.icons.outlined.Image
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material.icons.outlined.KeyboardArrowUp
import androidx.compose.material.icons.outlined.Link
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.Share
import androidx.compose.material.icons.outlined.Translate
import androidx.compose.material.icons.outlined.Tune
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import com.biliscript.android.ReaderHost
import com.biliscript.android.ui.chat.rememberChatSpeech
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.android.VideoOpenMode
import com.biliscript.android.VideoOpening
import com.biliscript.android.export.ArtifactExporter
import com.biliscript.android.ui.chat.ChatFloatingMenu
import com.biliscript.android.export.QuoteCardRenderer
import com.biliscript.android.export.QuoteCardSpec
import com.biliscript.android.export.SubtitleExportFormat
import com.biliscript.android.export.SubtitleExporter
import com.biliscript.android.export.SubtitleExportPayload
import kotlinx.coroutines.CancellationException
import com.biliscript.android.model.ActiveTaskItem
import com.biliscript.android.model.SubtitleTaskKind
import com.biliscript.android.model.AsrPreviewSnapshot
import com.biliscript.android.model.Choice
import com.biliscript.android.model.TranslationLanguageView
import com.biliscript.android.model.HighlightItem
import com.biliscript.android.model.SubtitleCue
import com.biliscript.android.model.VideoClip
import com.biliscript.android.ui.navigation.formatTimestampSeconds
import com.biliscript.android.ui.settings.SettingsOption
import com.biliscript.android.ui.share.SummaryDelivery
import com.biliscript.android.ui.navigation.LocalBottomOverlayPadding
import com.biliscript.android.ui.theme.BiliLazyColumn
import com.biliscript.android.ui.theme.BiliDangerButton
import com.biliscript.android.ui.theme.BiliInputField
import com.biliscript.android.ui.settings.SettingsSection
import com.biliscript.android.ui.theme.BiliPrimaryButton
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.performToggleFeedback
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.BiliSecondaryButton
import com.biliscript.android.ui.theme.BiliSegmentOption
import com.biliscript.android.ui.theme.BiliSegmentedControl
import com.biliscript.android.ui.theme.BiliStatusDot
import com.biliscript.android.ui.theme.BiliStatusTone
import com.biliscript.android.ui.theme.BiliSurfaceCard
import com.biliscript.android.ui.theme.BiliTouchIconButton
import com.biliscript.android.ui.theme.BiliType
import com.biliscript.android.ui.theme.tabularMonospaceStyle
import com.biliscript.android.ui.theme.tabularNumberStyle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.math.abs
import kotlin.math.floor

private const val HIGHLIGHT_WINDOW_SECONDS = 1.5

internal fun indexSubtitleHighlights(
    highlights: List<HighlightItem>,
    cues: List<SubtitleCue>
): Map<Int, HighlightItem> {
    if (cues.isEmpty() || highlights.none { it.source == "subtitle" }) return emptyMap()
    fun bucket(from: Double) = floor(from / HIGHLIGHT_WINDOW_SECONDS).toLong()

    val byTime = cues.indices.groupBy { bucket(cues[it].from) }
    val matches = mutableMapOf<Int, HighlightItem>()
    for (item in highlights) {
        if (item.source != "subtitle") continue
        val primary = item.text.lineSequence().first().trim()
        val from = item.from
        fun match(index: Int) {
            if (index in matches) return
            val cue = cues.getOrNull(index) ?: return
            val sameIndex = index == item.subtitleIndex
            val near = from != null && abs(cue.from - from) < HIGHLIGHT_WINDOW_SECONDS
            if (!sameIndex && !near) return
            val text = cue.content.trim()
            val textMatches = primary.isNotEmpty() && text.isNotEmpty() &&
                (primary.contains(text) || text.contains(primary))
            if ((sameIndex && near) || textMatches) matches[index] = item
        }

        // Re-segmentation can move a matching line away from its saved index.
        item.subtitleIndex?.let(::match)
        if (from == null || primary.isEmpty()) continue
        val center = bucket(from)
        for (key in center - 1..center + 1) byTime[key]?.forEach(::match)
    }
    return matches
}

private fun toggleSubtitleHighlights(
    existing: List<HighlightItem>,
    selectedIndices: List<Int>,
    cues: List<SubtitleCue>,
    matchedByIndex: Map<Int, HighlightItem>,
    nowMillis: Long = System.currentTimeMillis()
): Pair<List<HighlightItem>, Boolean> {
    val sorted = selectedIndices.filter { it in cues.indices }
    if (sorted.isEmpty()) return existing to false
    if (sorted.all { it in matchedByIndex }) {
        val removeIds = sorted.map { matchedByIndex.getValue(it).id }.toSet()
        return existing.filterNot { it.id in removeIds } to false
    }
    val additions = buildList {
        sorted.forEachIndexed { offset, idx ->
            if (matchedByIndex[idx] != null) return@forEachIndexed
            val cue = cues[idx]
            val text = cue.content.trim()
            if (text.isEmpty()) return@forEachIndexed
            add(
                HighlightItem(
                    id = "sub-${nowMillis}-${idx}-${offset}",
                    text = text,
                    from = cue.from,
                    source = "subtitle",
                    subtitleIndex = idx,
                    createdAt = nowMillis + offset
                )
            )
        }
    }
    return (existing + additions) to true
}

internal fun applyNextSelectionStep(
    currentSelection: Set<Int>,
    anchorIndex: Int?,
    multiSelectMode: Boolean,
    tappedIndex: Int
): Triple<Set<Int>, Int?, Boolean> {
    if (!multiSelectMode) {
        return if (currentSelection.size == 1 && tappedIndex in currentSelection) {
            Triple(emptySet(), null, false)
        } else {
            Triple(setOf(tappedIndex), tappedIndex, false)
        }
    }
    if (tappedIndex in currentSelection) {
        val next = currentSelection - tappedIndex
        return if (next.isEmpty()) {
            Triple(emptySet(), null, false)
        } else {
            Triple(next, anchorIndex?.takeIf { it in next } ?: next.min(), true)
        }
    }
    val start = minOf(anchorIndex ?: tappedIndex, currentSelection.minOrNull() ?: tappedIndex, tappedIndex)
    val end = maxOf(anchorIndex ?: tappedIndex, currentSelection.maxOrNull() ?: tappedIndex, tappedIndex)
    val rangeSet = (start..end).toSet()
    return Triple(rangeSet, anchorIndex ?: tappedIndex, true)
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun SubtitlePanel(
    exporter: SubtitleExporter,
    clip: VideoClip,
    cues: List<SubtitleCue>,
    secondaryCues: List<SubtitleCue>,
    subtitleLoading: Boolean,
    activeSubtitleTask: ActiveTaskItem?,
    subtitleProgress: String,
    searchQuery: String,
    onSearchQueryChange: (String) -> Unit,
    onSelectTrack: (String) -> Unit,
    onCancelTask: (String) -> Unit,
    onJumpToBilibili: (Double) -> Unit,
    onOpenAuthLogin: () -> Unit,
    onRequestFullSheet: () -> Unit,
    modifier: Modifier = Modifier,
    speechHost: ReaderHost? = null,
    secondaryLang: String? = null,
    videoOpening: VideoOpening = VideoOpening(),
    showTranslatedSubtitles: Boolean = false,
    languageView: TranslationLanguageView? = null,
    defaultExportFormat: String = "srt",
    exportFormats: List<Choice> = emptyList(),
    includeDateInFilename: Boolean = true,
    asrEligible: Boolean = false,
    asrSetup: AsrSetup? = null,
    onOpenAsrSettings: (SettingsSection) -> Unit = {},
    loggedIn: Boolean = false,
    onRetrySubtitles: () -> Unit = {},
    subtitleFraction: Double? = null,
    asrPreview: AsrPreviewSnapshot? = null,
    subtitleError: SubtitleTaskError? = null,
    activeTranslationTask: ActiveTaskItem? = null,
    translationError: String? = null,
    highlights: List<HighlightItem> = emptyList(),
    onToggleTranslation: () -> Unit = {},
    onSelectTargetLanguage: (String) -> Unit = {},
    onStartSubtitleTask: (SubtitleTaskKind) -> Unit = {},
    onSaveHighlights: (List<HighlightItem>) -> Unit = {},
    onQuoteToChat: (SubtitleQuoteDraft) -> Unit = {},
    onCopyText: ((String) -> Unit)? = null
) {
    val colors = BiliScriptTheme.colors
    val palette = BiliScriptTheme.palette
    val isDark = BiliScriptTheme.isDark
    val context = LocalContext.current
    val haptic = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    val listState = rememberLazyListState()
    val searchFocus = remember { FocusRequester() }
    CtrlShortcut(KeyEvent.KEYCODE_F, "搜索字幕") { searchFocus.requestFocus() }

    val effectiveTargetLang = languageView?.effectiveTarget
    val targetLabel = languageView?.options?.firstOrNull { it.value == effectiveTargetLang }?.label
    val translatedCount = remember(secondaryCues) { secondaryCues.count { it.content.isNotBlank() } }
    val showingTranslation = showTranslatedSubtitles && translatedCount > 0
    val previewCues = remember(cues, activeSubtitleTask, asrPreview) {
        if (cues.isEmpty() && activeSubtitleTask != null) asrPreview?.flattenedCues.orEmpty() else emptyList()
    }
    val isStreamingPreview = cues.isEmpty() && previewCues.isNotEmpty()
    val currentCues = if (showingTranslation) secondaryCues else cues
    val displayCues = currentCues.ifEmpty { previewCues }
    val currentLanguage = if (showingTranslation) secondaryLang ?: effectiveTargetLang else clip.selectedSubtitleLang

    var selectedIndices by rememberSaveable(
        clip.clipKey, clip.selectedSubtitleId, showingTranslation,
        stateSaver = Saver<Set<Int>, IntArray>(save = { it.toIntArray() }, restore = { it.toSet() })
    ) { mutableStateOf(emptySet()) }
    val speech = rememberChatSpeech(listOf(clip.clipKey, clip.selectedSubtitleId, showingTranslation, selectedIndices), host = speechHost)
    var selectionAnchor by rememberSaveable(clip.clipKey, clip.selectedSubtitleId, showingTranslation) { mutableStateOf<Int?>(null) }
    var multiSelectMode by rememberSaveable(clip.clipKey, clip.selectedSubtitleId, showingTranslation) { mutableStateOf(false) }
    var actionNotice by remember(clip.clipKey) { mutableStateOf<String?>(null) }

    var showTrackPicker by remember { mutableStateOf(false) }
    var showTargetLangPicker by remember { mutableStateOf(false) }
    var showOptionsMenu by remember { mutableStateOf(false) }
    var deliver by remember(clip.clipKey, currentCues) { mutableStateOf<VideoOpening?>(null) }
    deliver?.let { requested ->
        SummaryDelivery(
            clip = clip.copy(subtitleBody = currentCues, selectedSubtitleLang = currentLanguage),
            opening = requested,
            isCurrent = { deliver == requested },
            onCancel = { deliver = null },
            onDelivered = { deliver = null }
        )
    }
    var showExportDialog by remember { mutableStateOf(false) }
    var quoteCardSpec by remember { mutableStateOf<QuoteCardSpec?>(null) }
    var quoteCardStartSec by remember { mutableStateOf<Double?>(null) }

    // Prune out-of-bounds selection indices when cues reload.
    LaunchedEffect(currentCues.size) {
        if (selectedIndices.any { it !in currentCues.indices }) {
            selectedIndices = selectedIndices.filter { it in currentCues.indices }.toSet()
            if (selectedIndices.isEmpty()) {
                selectionAnchor = null
                multiSelectMode = false
            }
        }
    }

    val trimmedQuery = searchQuery.trim()
    val highlighted = remember(currentCues, highlights) { indexSubtitleHighlights(highlights, currentCues) }
    val matchIndices = remember(displayCues, trimmedQuery) {
        if (trimmedQuery.isEmpty()) emptyList()
        else displayCues.indices.filter { displayCues[it].content.contains(trimmedQuery, ignoreCase = true) }
    }
    var activeMatchCursor by rememberSaveable(clip.clipKey, clip.selectedSubtitleId, showingTranslation, trimmedQuery) { mutableIntStateOf(0) }
    val safeMatchCursor = if (matchIndices.isEmpty()) 0 else activeMatchCursor.coerceIn(0, matchIndices.lastIndex)
    val activeMatchCueIndex = matchIndices.getOrNull(safeMatchCursor)

    var located by rememberSaveable(clip.clipKey, clip.selectedSubtitleId, showingTranslation, trimmedQuery) { mutableStateOf(false) }
    LaunchedEffect(trimmedQuery, matchIndices) {
        if (located || trimmedQuery.isEmpty()) return@LaunchedEffect
        val firstTarget = matchIndices.firstOrNull() ?: return@LaunchedEffect
        listState.animateScrollToItem(firstTarget)
        located = true
    }

    fun copyAndNotify(label: String, text: String, notice: String) {
        val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
        clipboard?.setPrimaryClip(ClipData.newPlainText(label, text))
        onCopyText?.invoke(text)
        actionNotice = notice
    }

    fun clearSelection() {
        selectedIndices = emptySet()
        selectionAnchor = null
        multiSelectMode = false
    }

    if (showTrackPicker && clip.subtitleTracks.size > 1) {
        SingleChoicePickerDialog(
            title = "选择字幕轨道",
            options = clip.subtitleTracks.map { track ->
                SettingsOption(
                    value = track.id,
                    label = track.label.ifBlank { track.language.ifBlank { track.id } },
                    description = if (track.isAuto) "自动生成 / 语音转写" else track.language.takeIf { it.isNotBlank() }
                )
            },
            selected = clip.selectedSubtitleId.orEmpty(),
            onSelect = { trackId ->
                showTrackPicker = false
                if (trackId != clip.selectedSubtitleId) {
                    clearSelection()
                    onSelectTrack(trackId)
                }
            },
            onDismiss = { showTrackPicker = false },
            dialogTestTag = "subtitle_track_picker_dialog"
        )
    }

    if (showTargetLangPicker && languageView != null) {
        SingleChoicePickerDialog(
            title = "字幕翻译目标语言",
            options = languageView.options.map { SettingsOption(it.value, it.label) },
            selected = languageView.effectiveTarget,
            onSelect = { lang ->
                showTargetLangPicker = false
                onSelectTargetLanguage(lang)
            },
            onDismiss = { showTargetLangPicker = false },
            dialogTestTag = "subtitle_target_lang_dialog"
        )
    }

    if (showExportDialog && currentCues.isNotEmpty()) {
        SubtitleExportDialog(
            exporter = exporter,
            clip = clip,
            cues = currentCues,
            language = currentLanguage,
            defaultFormat = SubtitleExportFormat.fromWire(defaultExportFormat),
            formats = exportFormats,
            onDismiss = { showExportDialog = false },
            onExportMessage = { msg -> actionNotice = msg }
        )
    }

    val activeQuoteSpec = quoteCardSpec
    if (activeQuoteSpec != null) {
        QuoteCardPreviewDialog(
            clip = clip,
            spec = activeQuoteSpec,
            startSec = quoteCardStartSec,
            includeDateInFilename = includeDateInFilename,
            onDismiss = {
                quoteCardSpec = null
                quoteCardStartSec = null
            },
            onExportMessage = { msg -> actionNotice = msg }
        )
    }

    val loginRequired = isBiliLoginRequiredForSubtitles(clip)
    val isUpowerExclusive = clip.noSubtitleReason?.trim() == "upower-exclusive"
    val previewOnly = clip.noSubtitleReason == "bili-preview-only"
    val fetchFailed = clip.subtitleFetchState == "error" && cues.isEmpty()
    val scanningVideo = activeSubtitleTask?.subtitleKind == SubtitleTaskKind.OCR
    val offerRecognition = asrEligible && activeSubtitleTask == null && !subtitleLoading && !fetchFailed && cues.isEmpty()
    val busyTranslating = activeTranslationTask != null
    val toolbarLocked = subtitleLoading || activeSubtitleTask != null

    Column(
        modifier = modifier
            .fillMaxSize()
            .testTag("reader_subtitles_panel")
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = BiliScriptTheme.pageGutter, vertical = BiliScriptSpacing.related),
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                val (statusLabel, statusTone) = when {
                    activeSubtitleTask != null -> {
                        val label = subtitleProgress.ifBlank { activeSubtitleTask.progress }.ifBlank {
                            if (scanningVideo) "正在识别画面字幕" else "语音转写中"
                        }
                        val suffix = if (previewCues.isNotEmpty()) " · 预览 ${previewCues.size} 条" else ""
                        "$label$suffix" to BiliStatusTone.ACCENT
                    }
                    busyTranslating -> {
                        val label = if (translatedCount > 0 && cues.isNotEmpty()) {
                            "字幕翻译中 · $translatedCount/${cues.size}"
                        } else {
                            activeTranslationTask?.progress?.ifBlank { "正在翻译字幕..." } ?: "正在翻译字幕..."
                        }
                        label to BiliStatusTone.ACCENT
                    }
                    subtitleLoading -> "正在获取字幕" to BiliStatusTone.ACCENT
                    isUpowerExclusive || previewOnly -> formatNoSubtitleReason(clip.noSubtitleReason) to BiliStatusTone.WARN
                    fetchFailed -> "字幕加载失败" to BiliStatusTone.WARN
                    loginRequired && (asrEligible || loggedIn) -> "可重新获取 B 站字幕" to BiliStatusTone.NEUTRAL
                    loginRequired -> formatNoSubtitleReason("bili-login-required") to BiliStatusTone.WARN
                    cues.isNotEmpty() -> {
                        val countText = if (trimmedQuery.isNotEmpty()) {
                            "${matchIndices.size}/${currentCues.size} 条匹配"
                        } else if (showingTranslation) {
                            "译文就绪 · ${currentCues.size} 条"
                        } else {
                            "字幕就绪 · ${cues.size} 条"
                        }
                        countText to BiliStatusTone.SUCCESS
                    }
                    clip.subtitleFetchState == "empty" -> formatNoSubtitleReason(clip.noSubtitleReason) to BiliStatusTone.NEUTRAL
                    clip.subtitleTracks.isNotEmpty() -> "检测到 ${clip.subtitleTracks.size} 条字幕轨" to BiliStatusTone.ACCENT
                    else -> formatNoSubtitleReason(clip.noSubtitleReason) to BiliStatusTone.NEUTRAL
                }
                BiliStatusDot(
                    label = statusLabel,
                    tone = statusTone,
                    modifier = Modifier.weight(1f)
                )
                if (trimmedQuery.isNotEmpty()) {
                    Text(
                        text = if (matchIndices.isEmpty()) "0/0" else "${safeMatchCursor + 1}/${matchIndices.size}",
                        style = tabularNumberStyle(MaterialTheme.typography.labelMedium),
                        color = if (matchIndices.isEmpty()) colors.textFaint else colors.tintedAccentText,
                        maxLines = 1,
                        softWrap = false,
                        modifier = Modifier
                            .testTag("subtitle_search_match_count")
                    )
                }

                if (activeSubtitleTask != null) {
                    Spacer(modifier = Modifier.width(BiliScriptSpacing.related))
                    BiliDangerButton(
                        text = "取消",
                        onClick = { onCancelTask(activeSubtitleTask.requestId) },
                        modifier = Modifier.testTag("subtitle_${activeSubtitleTask.kind}_cancel_button")
                    )
                } else if (loginRequired && !subtitleLoading) {
                    Spacer(modifier = Modifier.width(BiliScriptSpacing.related))
                    BiliSecondaryButton(
                        text = if (loggedIn) "重新获取" else "去登录",
                        onClick = if (loggedIn) onRetrySubtitles else onOpenAuthLogin,
                        modifier = Modifier.testTag("reader_subtitle_login_button")
                    )
                }
            }

            if (activeSubtitleTask != null) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("subtitle_${activeSubtitleTask.kind}_progress_bar"),
                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                ) {
                    val progressFraction = subtitleFraction?.takeIf { it.isFinite() }?.toFloat()?.coerceIn(0f, 1f)
                    if (progressFraction != null) {
                        LinearProgressIndicator(
                            progress = { progressFraction },
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(4.dp)
                                .clip(RoundedCornerShape(BiliScriptRadius.pill)),
                            color = colors.accent,
                            trackColor = colors.surface3
                        )
                    } else {
                        LinearProgressIndicator(
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(4.dp)
                                .clip(RoundedCornerShape(BiliScriptRadius.pill)),
                            color = colors.accent,
                            trackColor = colors.surface3
                        )
                    }
                    if (asrPreview != null) {
                        val completed = asrPreview.completedChunkIndices.size
                        val chunkSummary = if (scanningVideo) {
                            "已识别至 ${formatTimestampSeconds(asrPreview.coveredDurationSec)}"
                        } else if (asrPreview.totalChunks != null && asrPreview.totalChunks > 0) {
                            "已转写 $completed/${asrPreview.totalChunks} 段 · 覆盖 ${formatTimestampSeconds(asrPreview.coveredDurationSec)}"
                        } else if (completed > 0) {
                            "已转写 $completed 段 · 覆盖 ${formatTimestampSeconds(asrPreview.coveredDurationSec)}"
                        } else {
                            ""
                        }
                        if (chunkSummary.isNotEmpty()) {
                            Text(
                                text = chunkSummary,
                                style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                                color = colors.textSecondary
                            )
                        }
                    }
                }
            }

            if (subtitleError != null) {
                val failedKind = subtitleError.kind
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(BiliScriptRadius.md))
                        .background(colors.dangerSoft)
                        .padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.detail)
                        .testTag("subtitle_${failedKind.wire}_error_banner"),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                ) {
                    Text(
                        text = subtitleError.message,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.danger,
                        modifier = Modifier.weight(1f)
                    )
                    if (offerRecognition && (failedKind == SubtitleTaskKind.OCR || asrSetup == null)) {
                        BiliSecondaryButton(
                            text = if (failedKind == SubtitleTaskKind.OCR) "重试识别" else "重试转写",
                            onClick = { onStartSubtitleTask(failedKind) },
                            modifier = Modifier.testTag("subtitle_${failedKind.wire}_retry_button")
                        )
                    }
                }
            }

            if (!translationError.isNullOrBlank()) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(BiliScriptRadius.md))
                        .background(colors.dangerSoft)
                        .padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.detail)
                        .testTag("subtitle_translation_error_banner")
                ) {
                    Text(
                        text = translationError,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.danger
                    )
                }
            }

            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("subtitle_controls_strip"),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
            ) {
                BiliInputField(
                    value = searchQuery,
                    onValueChange = onSearchQueryChange,
                    placeholder = "搜索字幕",
                    inputTestTag = "reader_subtitle_search",
                    modifier = Modifier.weight(1f).focusRequester(searchFocus),
                    minHeight = 42.dp,
                    onFocusChanged = { focused ->
                        if (focused) onRequestFullSheet()
                    },
                    leading = {
                        Icon(
                            imageVector = Icons.Outlined.Search,
                            contentDescription = null,
                            tint = colors.textFaint,
                            modifier = Modifier.size(18.dp)
                        )
                    },
                    trailing = if (searchQuery.isNotEmpty()) {
                        {
                            BiliTouchIconButton(
                                onClick = { onSearchQueryChange("") },
                                contentDescription = "清空字幕搜索",
                                tint = colors.textSecondary
                            ) {
                                Icon(
                                    imageVector = Icons.Outlined.Close,
                                    contentDescription = null,
                                    modifier = Modifier.size(18.dp)
                                )
                            }
                        }
                    } else {
                        null
                    }
                )

                if (trimmedQuery.isNotEmpty()) {
                    BiliTouchIconButton(
                        onClick = {
                            if (matchIndices.isNotEmpty()) {
                                val prev = if (safeMatchCursor == 0) matchIndices.lastIndex else safeMatchCursor - 1
                                activeMatchCursor = prev
                                scope.launch { listState.animateScrollToItem(matchIndices[prev]) }
                            }
                        },
                        contentDescription = "上一条匹配字幕",
                        enabled = matchIndices.isNotEmpty(),
                        tint = colors.textPrimary,
                        modifier = Modifier.testTag("subtitle_search_prev")
                    ) {
                        Icon(
                            imageVector = Icons.Outlined.KeyboardArrowUp,
                            contentDescription = null,
                            modifier = Modifier.size(22.dp)
                        )
                    }
                    BiliTouchIconButton(
                        onClick = {
                            if (matchIndices.isNotEmpty()) {
                                val next = (safeMatchCursor + 1) % matchIndices.size
                                activeMatchCursor = next
                                scope.launch { listState.animateScrollToItem(matchIndices[next]) }
                            }
                        },
                        contentDescription = "下一条匹配字幕",
                        enabled = matchIndices.isNotEmpty(),
                        tint = colors.textPrimary,
                        modifier = Modifier.testTag("subtitle_search_next")
                    ) {
                        Icon(
                            imageVector = Icons.Outlined.KeyboardArrowDown,
                            contentDescription = null,
                            modifier = Modifier.size(22.dp)
                        )
                    }
                } else if (cues.isNotEmpty() || clip.subtitleTracks.isNotEmpty()) {
                    val translationActive = showingTranslation || busyTranslating
                    BiliTouchIconButton(
                        onClick = {
                            if (busyTranslating) {
                                activeTranslationTask?.let { onCancelTask(it.requestId) }
                            } else {
                                onToggleTranslation()
                            }
                        },
                        contentDescription = when {
                            busyTranslating -> "停止翻译"
                            showingTranslation -> "显示原文"
                            else -> "翻译字幕"
                        },
                        enabled = busyTranslating || (languageView != null && cues.isNotEmpty() && !toolbarLocked),
                        busy = busyTranslating,
                        active = translationActive,
                        tint = if (translationActive) colors.tintedAccentText else colors.textSecondary,
                        modifier = Modifier.testTag("subtitle_translation_toggle")
                    ) {
                        Icon(
                            imageVector = Icons.Outlined.Translate,
                            contentDescription = null,
                            modifier = Modifier.size(20.dp)
                        )
                    }

                    BiliTouchIconButton(
                        onClick = { showExportDialog = true },
                        contentDescription = "导出字幕",
                        enabled = cues.isNotEmpty() && !subtitleLoading,
                        tint = colors.textSecondary,
                        modifier = Modifier.testTag("subtitle_export_button")
                    ) {
                        Icon(
                            imageVector = Icons.Outlined.Download,
                            contentDescription = null,
                            modifier = Modifier.size(20.dp)
                        )
                    }

                    Box {
                        BiliTouchIconButton(
                            onClick = { showOptionsMenu = true },
                            contentDescription = "字幕选项",
                            enabled = (cues.isNotEmpty() || clip.subtitleTracks.size > 1) && !toolbarLocked,
                            tint = colors.textSecondary,
                            modifier = Modifier.testTag("subtitle_options_menu_button")
                        ) {
                            Icon(
                                imageVector = Icons.Outlined.Tune,
                                contentDescription = null,
                                modifier = Modifier.size(20.dp)
                            )
                        }
                        ChatFloatingMenu(
                            expanded = showOptionsMenu,
                            onDismissRequest = { showOptionsMenu = false },
                            preferEndAligned = true,
                            cornerRadius = if (colors.isEditorial) 14.dp else 18.dp
                        ) {
                            if (cues.isNotEmpty() && !subtitleLoading && activeSubtitleTask == null) {
                                DropdownMenuItem(
                                    text = { Text("复制字幕和提示词", color = colors.textPrimary) },
                                    onClick = {
                                        showOptionsMenu = false
                                        deliver = VideoOpening(VideoOpenMode.COPY)
                                    },
                                    modifier = Modifier.testTag("subtitle_copy_summary")
                                )
                                DropdownMenuItem(
                                    text = { Text("分享到 AI App", color = colors.textPrimary) },
                                    onClick = {
                                        showOptionsMenu = false
                                        deliver = videoOpening.copy(mode = VideoOpenMode.SHARE)
                                    },
                                    modifier = Modifier.testTag("subtitle_share_summary")
                                )
                            }
                            if (clip.subtitleTracks.size > 1) {
                                val activeTrackLabel = clip.subtitleTracks
                                    .firstOrNull { it.id == clip.selectedSubtitleId }
                                    ?.let { it.label.ifBlank { it.language.ifBlank { it.id } } }
                                    ?: "字幕轨"
                                DropdownMenuItem(
                                    text = {
                                        Text(
                                            text = "字幕轨 · $activeTrackLabel",
                                            style = MaterialTheme.typography.bodyMedium,
                                            color = colors.textPrimary
                                        )
                                    },
                                    onClick = {
                                        showOptionsMenu = false
                                        showTrackPicker = true
                                    },
                                    modifier = Modifier.testTag("subtitle_track_picker")
                                )
                            }
                            DropdownMenuItem(
                                text = {
                                    Text(
                                        text = targetLabel?.let { "译至 $it" } ?: "字幕翻译目标语言",
                                        style = MaterialTheme.typography.bodyMedium,
                                        color = colors.textPrimary
                                    )
                                },
                                enabled = languageView != null && cues.isNotEmpty() && !busyTranslating,
                                onClick = {
                                    showOptionsMenu = false
                                    showTargetLangPicker = true
                                },
                                modifier = Modifier.testTag("subtitle_target_lang_picker")
                            )

                        }
                    }
                }
            }

            if (trimmedQuery.isNotEmpty() && matchIndices.isEmpty() && displayCues.isNotEmpty()) {
                Text(
                    text = "未找到包含“$trimmedQuery”的字幕片段。",
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.textSecondary,
                    modifier = Modifier.testTag("subtitle_search_no_match")
                )
            }

            if (!actionNotice.isNullOrBlank()) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(BiliScriptRadius.sm))
                        .background(colors.accentSoft)
                        .padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.related)
                        .testTag("subtitle_action_notice"),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Text(
                        text = actionNotice.orEmpty(),
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.accent,
                        modifier = Modifier.weight(1f)
                    )
                    BiliTouchIconButton(
                        onClick = { actionNotice = null },
                        contentDescription = "关闭提示",
                        tint = colors.accent
                    ) {
                        Icon(
                            imageVector = Icons.Outlined.Close,
                            contentDescription = null,
                            modifier = Modifier.size(16.dp)
                        )
                    }
                }
            }
        }

        HorizontalDivider(color = colors.divider, thickness = 0.5.dp)

        Box(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
        ) {
            val hasSelection = !isStreamingPreview && selectedIndices.isNotEmpty()
            val bottomOverlayPadding = LocalBottomOverlayPadding.current
            val listBottomPadding = if (hasSelection) 132.dp else BiliScriptSpacing.group

            BiliLazyColumn(
                state = listState,
                modifier = Modifier
                    .fillMaxSize()
                    .testTag("reader_subtitles_list"),
                contentPadding = PaddingValues(
                    start = BiliScriptTheme.pageGutter - BiliScriptSpacing.related,
                    end = BiliScriptTheme.pageGutter - BiliScriptSpacing.related,
                    top = BiliScriptSpacing.detail,
                    bottom = bottomOverlayPadding + listBottomPadding
                ),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
            ) {
                if (displayCues.isEmpty()) {
                    item(key = "subtitle_empty_state") {
                        BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                            if (offerRecognition && asrSetup != null) {
                                AsrSetupPrompt(asrSetup, onOpenAsrSettings)
                                return@BiliSurfaceCard
                            }
                            val emptyText = when {
                                subtitleLoading -> "正在加载字幕内容..."
                                scanningVideo -> "正在本机识别视频画面中的中文字幕…"
                                activeSubtitleTask != null ->
                                    "正在解析音频并等待首个转写片段..."
                                isUpowerExclusive ->
                                    "该视频为充电专属内容，请在 B 站确认观看权限后重试。"
                                previewOnly ->
                                    "试看内容无法转写，请在 B 站取得完整播放权限后重试。"
                                fetchFailed ->
                                    "字幕请求失败，请检查网络连接后重试。"
                                asrEligible ->
                                    "未找到公开字幕。转写会将音频发送给所选平台，可能产生费用。"
                                loginRequired && loggedIn -> "请重新获取当前视频的字幕。"
                                loginRequired -> "请登录 B 站后重新获取该视频的字幕。"
                                else -> "该视频暂未提供字幕内容。"
                            }
                            Text(
                                text = emptyText,
                                style = MaterialTheme.typography.bodyMedium,
                                color = colors.textSecondary
                            )
                            if (fetchFailed && !subtitleLoading && !(loginRequired && loggedIn)) {
                                Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
                                BiliPrimaryButton(text = "重试获取字幕", onClick = onRetrySubtitles)
                            } else if (offerRecognition && subtitleError?.kind != SubtitleTaskKind.ASR) {
                                Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
                                BiliPrimaryButton(
                                    text = "语音转写",
                                    onClick = { onStartSubtitleTask(SubtitleTaskKind.ASR) },
                                    modifier = Modifier.testTag("subtitle_asr_start_button")
                                )
                            }
                        }
                    }
                    if (offerRecognition && subtitleError?.kind != SubtitleTaskKind.OCR) {
                        item(key = "subtitle_ocr") {
                            BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                                Text(
                                    text = "在本机识别画面中的中文字幕。首次使用需下载约 6.3 MB 模型，读取视频会消耗流量。",
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = colors.textSecondary
                                )
                                Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
                                BiliSecondaryButton(
                                    text = "识别画面字幕",
                                    onClick = { onStartSubtitleTask(SubtitleTaskKind.OCR) },
                                    modifier = Modifier.testTag("subtitle_ocr_start_button")
                                )
                            }
                        }
                    }
                } else {
                    if (isStreamingPreview) {
                        item(key = "asr_preview_banner") {
                            BiliStatusDot(
                                label = if (scanningVideo) "画面字幕预览" else "实时转写预览 · 完成后将自动切换至正式字幕轨",
                                tone = BiliStatusTone.ACCENT,
                                modifier = Modifier
                                    .padding(bottom = BiliScriptSpacing.detail)
                                    .testTag("subtitle_asr_preview_header")
                            )
                        }
                    }
                    itemsIndexed(
                        items = displayCues,
                        key = { index, cue ->
                            if (isStreamingPreview) "preview_${index}_${cue.from}" else "${index}_${cue.from}"
                        }
                    ) { index, cue ->
                        SubtitleCueRow(
                            index = index,
                            cue = cue,
                            isStreamingPreview = isStreamingPreview,
                            isHighlighted = index in highlighted,
                            isSelected = !isStreamingPreview && index in selectedIndices,
                            isActiveSearchMatch = activeMatchCueIndex == index,
                            trimmedQuery = trimmedQuery,
                            onJumpToBilibili = onJumpToBilibili,
                            onSelect = {
                                val (nextSel, nextAnchor, nextMulti) = applyNextSelectionStep(
                                    currentSelection = selectedIndices,
                                    anchorIndex = selectionAnchor,
                                    multiSelectMode = multiSelectMode,
                                    tappedIndex = index
                                )
                                if (nextSel != selectedIndices) haptic.performHapticFeedback(HapticFeedbackType.SegmentTick)
                                selectedIndices = nextSel
                                selectionAnchor = nextAnchor
                                multiSelectMode = nextMulti
                            },
                            onLongPress = {
                                multiSelectMode = true
                                selectionAnchor = index
                                selectedIndices = selectedIndices + index
                            }
                        )
                    }
                }
            }

            if (hasSelection) {
                val sortedSelection = remember(selectedIndices) { selectedIndices.sorted() }
                val allSelectedHighlighted = remember(sortedSelection, highlighted) {
                    sortedSelection.all { it in highlighted }
                }
                SubtitleSelectionCapsule(
                    selectedCount = sortedSelection.size,
                    read = {
                        SpeechButton(speech, "subtitles", if (showingTranslation) "朗读选中译文" else "朗读选中字幕") {
                            sortedSelection.mapNotNull { currentCues.getOrNull(it)?.content }.joinToString("\n")
                        }
                    },
                    multiSelectMode = multiSelectMode,
                    allHighlighted = allSelectedHighlighted,
                    onToggleHighlight = {
                        val (updated, added) = toggleSubtitleHighlights(
                            existing = highlights,
                            matchedByIndex = highlighted,
                            selectedIndices = sortedSelection,
                            cues = currentCues
                        )
                        if (updated != highlights) haptic.performToggleFeedback(added)
                        onSaveHighlights(updated)
                        actionNotice = if (added) "已高亮选中字幕" else "已取消选中字幕高亮"
                    },
                    onQuoteToChat = {
                        val draft = buildSubtitleQuoteDraft(
                            clipKey = clip.clipKey,
                            selectedIndices = sortedSelection,
                            cues = currentCues
                        )
                        if (draft != null) {
                            clearSelection()
                            onQuoteToChat(draft)
                        }
                    },
                    onCopySubtitle = {
                        val text = buildSelectedSubtitleCopyText(
                            sortedIndices = sortedSelection,
                            cues = currentCues
                        )
                        if (text.isNotBlank()) {
                            copyAndNotify("BiliScript 字幕", text, "已复制 ${sortedSelection.size} 条字幕")
                        }
                    },
                    onCopyTimestampUrl = {
                        val firstCue = sortedSelection.firstOrNull()?.let { currentCues.getOrNull(it) }
                        if (firstCue != null) {
                            val url = buildTimestampedBilibiliUrl(clip, firstCue.from)
                            copyAndNotify("BiliScript 时间戳链接", url, "已复制带时间戳 B 站链接")
                        }
                    },
                    onOpenQuoteCard = {
                        val lines = sortedSelection.mapNotNull { idx ->
                            currentCues.getOrNull(idx)?.content?.trim()?.takeIf { it.isNotEmpty() }
                        }
                        if (lines.isNotEmpty()) {
                            val firstSec = sortedSelection.first().let { currentCues[it].from }
                            val lastCue = sortedSelection.last().let { currentCues[it] }
                            val endSec = maxOf(lastCue.to, lastCue.from)
                            val startLabel = formatTimestampSeconds(firstSec)
                            val endLabel = formatTimestampSeconds(endSec)
                            val label = if (sortedSelection.size > 1 && endLabel != startLabel) {
                                "$startLabel - $endLabel"
                            } else {
                                startLabel
                            }
                            quoteCardStartSec = firstSec
                            quoteCardSpec = QuoteCardSpec(
                                videoTitle = clip.title,
                                author = clip.author,
                                timestampLabel = label,
                                lines = lines,
                                palette = palette,
                                isDark = isDark
                            )
                        }
                    },
                    onClearSelection = {
                        haptic.performHapticFeedback(HapticFeedbackType.SegmentTick)
                        clearSelection()
                    },
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .padding(bottom = bottomOverlayPadding)
                        .padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.related)
                )
            }
        }
    }
}

private val subtitleHighlightWidth = 3.dp
private val subtitleRowShape = RoundedCornerShape(14.dp)

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun SubtitleCueRow(
    index: Int,
    cue: SubtitleCue,
    isStreamingPreview: Boolean,
    isHighlighted: Boolean,
    isSelected: Boolean,
    isActiveSearchMatch: Boolean,
    trimmedQuery: String,
    onJumpToBilibili: (Double) -> Unit,
    onSelect: () -> Unit,
    onLongPress: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    val haptic = LocalHapticFeedback.current
    val rowBg = when {
        isSelected -> colors.accentSoft
        isActiveSearchMatch -> colors.surface2
        else -> Color.Transparent
    }
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = BiliScriptTouchMin)
            .clip(subtitleRowShape)
            .background(rowBg)
            .testTag(if (isStreamingPreview) "subtitle_asr_preview_cue_$index" else "reader_subtitle_cue_$index")
    ) {
        if (isHighlighted) {
            Spacer(
                modifier = Modifier
                    .matchParentSize()
                    .wrapContentWidth(Alignment.Start)
                    .width(subtitleHighlightWidth)
                    .drawBehind { drawRect(colors.accent) }
                    .testTag("subtitle_cue_highlight_bar_$index")
            )
        }
        Row(modifier = Modifier.fillMaxWidth().padding(start = if (isHighlighted) subtitleHighlightWidth else 0.dp)) {
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .sizeIn(minWidth = 56.dp, minHeight = BiliScriptTouchMin)
                    .clip(RoundedCornerShape(BiliScriptRadius.sm))
                    .clickable(role = Role.Button) {
                        haptic.performHapticFeedback(HapticFeedbackType.SegmentTick)
                        onJumpToBilibili(cue.from)
                    }
                    .padding(BiliScriptSpacing.related)
                    .semantics {
                        contentDescription = "跳转到 ${formatTimestampSeconds(cue.from)}"
                    }
                    .testTag("subtitle_cue_timestamp_$index")
            ) {
                Text(
                    text = formatTimestampSeconds(cue.from),
                    style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                    color = colors.timeAccent,
                    maxLines = 1
                )
            }

            Column(
                modifier = Modifier
                    .weight(1f)
                    .heightIn(min = BiliScriptTouchMin)
                    .clip(RoundedCornerShape(BiliScriptRadius.sm))
                    .combinedClickable(
                        enabled = !isStreamingPreview,
                        onClick = onSelect,
                        onLongClick = onLongPress
                    )
                    .padding(
                        start = BiliScriptSpacing.detail,
                        end = BiliScriptSpacing.item,
                        top = BiliScriptSpacing.related,
                        bottom = BiliScriptSpacing.related
                    )
                    .semantics {
                        this.selected = isSelected
                    }
                    .testTag("subtitle_cue_body_$index")
            ) {
                Text(
                    text = highlightQueryMatches(
                        text = cue.content,
                        query = trimmedQuery,
                        highlightBg = colors.accentSoft,
                        highlightFg = colors.accent
                    ),
                    style = MaterialTheme.typography.bodyMedium,
                    color = if (isStreamingPreview) colors.textSecondary else colors.textPrimary
                )
            }
        }
    }
}

private fun buildSelectedSubtitleCopyText(
    sortedIndices: List<Int>,
    cues: List<SubtitleCue>
): String = sortedIndices.mapNotNull { index ->
    cues.getOrNull(index)?.content?.trim()?.takeIf { it.isNotEmpty() }
}.joinToString("\n")

@Composable
private fun highlightQueryMatches(
    text: String,
    query: String,
    highlightBg: Color,
    highlightFg: Color
): AnnotatedString = remember(text, query, highlightBg, highlightFg) {
    if (query.isEmpty() || text.isEmpty()) return@remember AnnotatedString(text)
    buildAnnotatedString {
        append(text)
        var start = 0
        while (start < text.length) {
            val match = text.indexOf(query, startIndex = start, ignoreCase = true)
            if (match < 0) break
            val end = match + query.length
            addStyle(
                style = SpanStyle(
                    background = highlightBg,
                    color = highlightFg,
                    fontWeight = BiliType.strong
                ),
                start = match,
                end = end
            )
            start = end
        }
    }
}

@Composable
private fun SubtitleSelectionCapsule(
    selectedCount: Int,
    read: @Composable () -> Unit,
    multiSelectMode: Boolean,
    allHighlighted: Boolean,
    onToggleHighlight: () -> Unit,
    onQuoteToChat: () -> Unit,
    onCopySubtitle: () -> Unit,
    onCopyTimestampUrl: () -> Unit,
    onOpenQuoteCard: () -> Unit,
    onClearSelection: () -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    val shape = RoundedCornerShape(BiliScriptRadius.xl)
    val elevation = if (colors.isEditorial || colors.isDark) 0.dp else 4.dp

    Surface(
        modifier = modifier
            .fillMaxWidth()
            .testTag("subtitle_selection_capsule"),
        shape = shape,
        color = colors.elevated,
        contentColor = colors.textPrimary,
        border = BorderStroke(1.dp, colors.border),
        tonalElevation = 0.dp,
        shadowElevation = elevation
    ) {
        Column(modifier = Modifier.fillMaxWidth()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = BiliScriptSpacing.item, end = BiliScriptSpacing.detail),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Text(
                    text = if (multiSelectMode) "连选 · 已选 $selectedCount 条" else "已选 $selectedCount 条",
                    style = tabularNumberStyle(MaterialTheme.typography.labelMedium),
                    color = colors.textSecondary,
                    modifier = Modifier.testTag("subtitle_selection_count")
                )
                Row(verticalAlignment = Alignment.CenterVertically) {
                    read()
                    Row(
                        modifier = Modifier
                            .heightIn(min = BiliScriptTouchMin)
                            .clip(RoundedCornerShape(BiliScriptRadius.sm))
                            .clickable(role = Role.Button, onClick = onCopyTimestampUrl)
                            .padding(horizontal = BiliScriptSpacing.related)
                            .testTag("subtitle_action_copy_url"),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                    ) {
                        Icon(
                            imageVector = Icons.Outlined.Link,
                            contentDescription = null,
                            tint = colors.accent,
                            modifier = Modifier.size(16.dp)
                        )
                        Text(
                            text = "复制链接",
                            style = MaterialTheme.typography.labelMedium,
                            color = colors.accent,
                            maxLines = 1
                        )
                    }
                    BiliTouchIconButton(
                        onClick = onClearSelection,
                        contentDescription = "退出选择",
                        tint = colors.textSecondary,
                        modifier = Modifier.testTag("subtitle_selection_clear")
                    ) {
                        Icon(
                            imageVector = Icons.Outlined.Close,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp)
                        )
                    }
                }
            }
            HorizontalDivider(color = colors.border, thickness = 1.dp)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(BiliScriptSpacing.detail),
                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail),
                verticalAlignment = Alignment.CenterVertically
            ) {
                CapsuleActionButton(
                    icon = if (allHighlighted) Icons.Outlined.BookmarkRemove else Icons.Outlined.BookmarkAdd,
                    label = if (allHighlighted) "取消高亮" else "高亮",
                    highlighted = allHighlighted,
                    onClick = onToggleHighlight,
                    modifier = Modifier
                        .weight(1f)
                        .testTag("subtitle_action_highlight")
                )
                CapsuleActionButton(
                    icon = Icons.Outlined.AutoAwesome,
                    label = "引用问 AI",
                    highlighted = false,
                    onClick = onQuoteToChat,
                    modifier = Modifier
                        .weight(1f)
                        .testTag("subtitle_action_ask_ai")
                )
                CapsuleActionButton(
                    icon = Icons.Outlined.ContentCopy,
                    label = "复制",
                    highlighted = false,
                    onClick = onCopySubtitle,
                    modifier = Modifier
                        .weight(1f)
                        .testTag("subtitle_action_copy")
                )
                CapsuleActionButton(
                    icon = Icons.Outlined.Image,
                    label = "金句卡",
                    highlighted = false,
                    onClick = onOpenQuoteCard,
                    modifier = Modifier
                        .weight(1f)
                        .testTag("subtitle_action_quote_card")
                )
            }
        }
    }
}

@Composable
private fun CapsuleActionButton(
    icon: ImageVector,
    label: String,
    highlighted: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    val shape = RoundedCornerShape(BiliScriptRadius.md)
    val contentColor = if (highlighted) colors.accent else colors.textPrimary
    val bgColor = if (highlighted) colors.accentSoft else Color.Transparent

    Column(
        modifier = modifier
            .heightIn(min = BiliScriptTouchMin)
            .clip(shape)
            .background(bgColor, shape)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = BiliScriptSpacing.detail, vertical = BiliScriptSpacing.related),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = contentColor,
            modifier = Modifier.size(18.dp)
        )
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall,
            color = contentColor,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}

@Composable
private fun SingleChoicePickerDialog(
    title: String,
    options: List<SettingsOption<String>>,
    selected: String,
    onSelect: (String) -> Unit,
    onDismiss: () -> Unit,
    dialogTestTag: String
) {
    val colors = BiliScriptTheme.colors
    AlertDialog(
        onDismissRequest = onDismiss,
        modifier = Modifier.testTag(dialogTestTag),
        shape = RoundedCornerShape(BiliScriptRadius.xl),
        containerColor = colors.elevated,
        titleContentColor = colors.textPrimary,
        textContentColor = colors.textSecondary,
        tonalElevation = 0.dp,
        title = {
            Text(
                text = title,
                style = MaterialTheme.typography.titleLarge,
                color = colors.textPrimary
            )
        },
        text = {
            BiliLazyColumn(
                compact = true,
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(max = 320.dp),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
            ) {
                itemsIndexed(
                    items = options,
                    key = { _, option -> option.value }
                ) { _, option ->
                    val isSelected = option.value == selected
                    val shape = RoundedCornerShape(BiliScriptRadius.md)
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = BiliScriptTouchMin)
                            .clip(shape)
                            .background(if (isSelected) colors.accentSoft else colors.surface2)
                            .selectable(
                                selected = isSelected,
                                role = Role.RadioButton,
                                onClick = { onSelect(option.value) }
                            )
                            .padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.related),
                        verticalArrangement = Arrangement.Center
                    ) {
                        Text(
                            text = option.label,
                            style = BiliScriptTheme.typography.option(isSelected),
                            color = if (isSelected) colors.accent else colors.textPrimary
                        )
                        if (!option.description.isNullOrBlank()) {
                            Text(
                                text = option.description,
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.textSecondary
                            )
                        }
                    }
                }
            }
        },
        confirmButton = {
            BiliSecondaryButton(
                text = "关闭",
                onClick = onDismiss
            )
        }
    )
}

@Composable
private fun SubtitleExportDialog(
    exporter: SubtitleExporter,
    clip: VideoClip,
    cues: List<SubtitleCue>,
    language: String?,
    defaultFormat: SubtitleExportFormat,
    formats: List<Choice>,
    onDismiss: () -> Unit,
    onExportMessage: (String) -> Unit
) {
    val colors = BiliScriptTheme.colors
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var selectedFormat by remember { mutableStateOf(defaultFormat) }
    var busy by remember { mutableStateOf(false) }
    var dialogNotice by remember { mutableStateOf<String?>(null) }

    var payload by remember(exporter, clip, cues, language, selectedFormat) {
        mutableStateOf<SubtitleExportPayload?>(null)
    }
    LaunchedEffect(exporter, clip, cues, language, selectedFormat) {
        dialogNotice = null
        try {
            payload = exporter.prepare(clip, cues, selectedFormat, language)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            dialogNotice = error.message ?: "生成字幕文件失败，请重新选择格式。"
        }
    }

    fun export(success: String?, write: suspend () -> Result<*>) {
        if (busy) return
        busy = true
        dialogNotice = null
        scope.launch {
            try {
                write().onSuccess {
                    success?.let(onExportMessage)
                    onDismiss()
                }.onFailure { error ->
                    dialogNotice = error.message?.takeIf { it.isNotBlank() } ?: "字幕导出失败，请重新选择保存位置。"
                }
            } finally {
                busy = false
            }
        }
    }

    var pendingDocument by remember { mutableStateOf<SubtitleExportPayload?>(null) }
    val safLauncher = rememberLauncherForActivityResult(ArtifactExporter.CreateDocumentWithMimeContract) { uri ->
        val file = pendingDocument
        pendingDocument = null
        if (uri != null && file != null) {
            export("已保存字幕文件：${file.fileName}") {
                ArtifactExporter.writeSafStream(context, uri, file.writeTo)
            }
        }
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        modifier = Modifier.testTag("subtitle_export_dialog"),
        shape = RoundedCornerShape(BiliScriptRadius.xl),
        containerColor = colors.elevated,
        titleContentColor = colors.textPrimary,
        textContentColor = colors.textSecondary,
        tonalElevation = 0.dp,
        title = {
            Text(
                text = "导出字幕",
                style = MaterialTheme.typography.titleLarge,
                color = colors.textPrimary
            )
        },
        text = {
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
            ) {
                BiliSegmentedControl(
                    options = formats.map { BiliSegmentOption(SubtitleExportFormat.fromWire(it.value), it.label) },
                    selected = selectedFormat,
                    onSelect = { selectedFormat = it },
                    enabled = !busy,
                    backdropColor = colors.elevated,
                    modifier = Modifier.testTag("subtitle_export_format_segment")
                )

                payload?.let { file ->
                    Text(
                        text = file.fileName,
                        style = tabularMonospaceStyle(MaterialTheme.typography.bodySmall),
                        color = colors.textSecondary,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.testTag("subtitle_export_filename")
                    )
                }

                if (!dialogNotice.isNullOrBlank()) {
                    Text(
                        text = dialogNotice.orEmpty(),
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.danger
                    )
                }

                Column(
                    modifier = Modifier.fillMaxWidth(),
                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                ) {
                    BiliPrimaryButton(
                        text = "系统分享",
                        enabled = payload != null,
                        busy = busy,
                        leadingIcon = {
                            Icon(
                                imageVector = Icons.Outlined.Share,
                                contentDescription = null,
                                modifier = Modifier.size(18.dp)
                            )
                        },
                        onClick = {
                            val currentPayload = payload ?: return@BiliPrimaryButton
                            export(null) {
                                ArtifactExporter.shareStream(
                                    context, currentPayload.fileName, currentPayload.mimeType,
                                    chooserTitle = "分享字幕文件", write = currentPayload.writeTo
                                )
                            }
                        },
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("subtitle_export_share_button")
                    )

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                    ) {
                        BiliSecondaryButton(
                            text = "存入下载",
                            enabled = payload != null && !busy,
                            onClick = {
                                val currentPayload = payload ?: return@BiliSecondaryButton
                                export("已存入下载目录：Downloads/BiliScript/${currentPayload.fileName}") {
                                    ArtifactExporter.saveToDownloads(
                                        context, currentPayload.fileName, currentPayload.mimeType, currentPayload.writeTo
                                    )
                                }
                            },
                            modifier = Modifier
                                .weight(1f)
                                .testTag("subtitle_export_downloads_button")
                        )

                        BiliSecondaryButton(
                            text = "另存为",
                            enabled = payload != null && !busy,
                            onClick = {
                                val currentPayload = payload ?: return@BiliSecondaryButton
                                pendingDocument = currentPayload
                                ArtifactExporter.launchSafCreateDocument(
                                    launcher = safLauncher,
                                    fileName = currentPayload.fileName,
                                    mimeType = currentPayload.mimeType
                                ).onFailure { error ->
                                    pendingDocument = null
                                    dialogNotice = error.message?.takeIf { it.isNotBlank() }
                                        ?: "当前环境无法打开系统文件选择器，请稍后重试。"
                                }
                            },
                            modifier = Modifier
                                .weight(1f)
                                .testTag("subtitle_export_save_as_button")
                        )
                    }
                }
            }
        },
        confirmButton = {
            BiliSecondaryButton(
                text = "取消",
                onClick = onDismiss
            )
        }
    )
}

@Composable
private fun QuoteCardPreviewDialog(
    clip: VideoClip,
    spec: QuoteCardSpec,
    startSec: Double?,
    includeDateInFilename: Boolean,
    onDismiss: () -> Unit,
    onExportMessage: (String) -> Unit
) {
    val colors = BiliScriptTheme.colors
    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    var previewBitmap by remember(spec) { mutableStateOf<Bitmap?>(null) }
    var busy by remember { mutableStateOf(false) }
    var dialogError by remember { mutableStateOf<String?>(null) }

    val fileName = remember(clip, startSec, includeDateInFilename) {
        QuoteCardRenderer.buildFileName(
            clip = clip,
            startSec = startSec,
            includeDateInFilename = includeDateInFilename
        )
    }

    LaunchedEffect(spec) {
        val rendered = withContext(Dispatchers.Default) {
            QuoteCardRenderer.renderBitmap(spec)
        }
        previewBitmap = rendered
    }

    val safLauncher = rememberLauncherForActivityResult(ArtifactExporter.CreateDocumentWithMimeContract) { uri ->
        if (uri == null) return@rememberLauncherForActivityResult
        scope.launch {
            busy = true
            val result = ArtifactExporter.writeToSafUri(context, uri) {
                QuoteCardRenderer.renderPngBytes(spec)
            }
            busy = false
            result
                .onSuccess {
                    onExportMessage("已保存金句卡：$fileName")
                    onDismiss()
                }
                .onFailure { error ->
                    dialogError = error.message ?: "保存金句卡失败。"
                }
        }
    }

    AlertDialog(
        onDismissRequest = { if (!busy) onDismiss() },
        modifier = Modifier.testTag("quote_card_preview_dialog"),
        shape = RoundedCornerShape(BiliScriptRadius.xl),
        containerColor = colors.elevated,
        titleContentColor = colors.textPrimary,
        textContentColor = colors.textSecondary,
        tonalElevation = 0.dp,
        title = {
            Text(
                text = "字幕金句卡",
                style = MaterialTheme.typography.titleLarge,
                color = colors.textPrimary
            )
        },
        text = {
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
            ) {
                val bmp = previewBitmap
                if (bmp == null || bmp.isRecycled) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(180.dp)
                            .clip(RoundedCornerShape(BiliScriptRadius.md))
                            .background(colors.surface2),
                        contentAlignment = Alignment.Center
                    ) {
                        CircularProgressIndicator(
                            modifier = Modifier.size(22.dp),
                            strokeWidth = 2.dp,
                            color = colors.accent
                        )
                    }
                } else {
                    val ratio = (bmp.width.toFloat() / bmp.height.coerceAtLeast(1).toFloat()).coerceIn(0.45f, 2.2f)
                    Image(
                        bitmap = bmp.asImageBitmap(),
                        contentDescription = "金句卡预览图",
                        contentScale = ContentScale.Fit,
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(max = 320.dp)
                            .aspectRatio(ratio, matchHeightConstraintsFirst = false)
                            .clip(RoundedCornerShape(BiliScriptRadius.md))
                            .border(1.dp, colors.border, RoundedCornerShape(BiliScriptRadius.md))
                            .testTag("quote_card_preview_image")
                    )
                }

                if (!dialogError.isNullOrBlank()) {
                    Text(
                        text = dialogError.orEmpty(),
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.danger
                    )
                }

                Column(
                    modifier = Modifier.fillMaxWidth(),
                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                ) {
                    BiliPrimaryButton(
                        text = "系统分享",
                        enabled = previewBitmap != null,
                        busy = busy,
                        leadingIcon = {
                            Icon(
                                imageVector = Icons.Outlined.Share,
                                contentDescription = null,
                                modifier = Modifier.size(18.dp)
                            )
                        },
                        onClick = {
                            scope.launch {
                                busy = true
                                val result = ArtifactExporter.shareTempFile(
                                    context = context,
                                    fileName = fileName,
                                    mimeType = "image/png",
                                    chooserTitle = "分享金句卡",
                                    bytesProvider = { QuoteCardRenderer.renderPngBytes(spec) }
                                )
                                busy = false
                                result
                                    .onSuccess { onDismiss() }
                                    .onFailure { error ->
                                        dialogError = error.message?.takeIf { it.isNotBlank() } ?: "无法调起系统分享。"
                                    }
                            }
                        },
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("quote_card_share_button")
                    )

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                    ) {
                        BiliSecondaryButton(
                            text = "存入相册",
                            enabled = previewBitmap != null && !busy,
                            onClick = {
                                scope.launch {
                                    busy = true
                                    val result = ArtifactExporter.saveToPictures(
                                        context = context,
                                        fileName = fileName,
                                        mimeType = "image/png",
                                        bytesProvider = { QuoteCardRenderer.renderPngBytes(spec) }
                                    )
                                    busy = false
                                    result
                                        .onSuccess {
                                            onExportMessage("已存入系统相册：Pictures/BiliScript")
                                            onDismiss()
                                        }
                                        .onFailure { error ->
                                            dialogError = error.message ?: "存入系统相册失败。"
                                        }
                                }
                            },
                            modifier = Modifier
                                .weight(1f)
                                .testTag("quote_card_save_gallery_button")
                        )

                        BiliSecondaryButton(
                            text = "另存为",
                            enabled = previewBitmap != null && !busy,
                            onClick = {
                                ArtifactExporter.launchSafCreateDocument(
                                    launcher = safLauncher,
                                    fileName = fileName,
                                    mimeType = "image/png"
                                ).onFailure { error ->
                                    dialogError = error.message?.takeIf { it.isNotBlank() }
                                        ?: "当前环境无法打开系统文件选择器，请稍后重试。"
                                }
                            },
                            modifier = Modifier
                                .weight(1f)
                                .testTag("quote_card_save_as_button")
                        )
                    }
                }
            }
        },
        confirmButton = {
            BiliSecondaryButton(
                text = "关闭",
                enabled = !busy,
                onClick = onDismiss
            )
        }
    )
}
