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
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.biliscript.android.VideoOpenMode
import com.biliscript.android.VideoOpening
import com.biliscript.android.export.ArtifactExporter
import com.biliscript.android.ui.chat.ChatFloatingMenu
import com.biliscript.android.export.QuoteCardLine
import com.biliscript.android.export.QuoteCardRenderer
import com.biliscript.android.export.QuoteCardSpec
import com.biliscript.android.export.SubtitleExportFormat
import com.biliscript.android.export.SubtitleExporter
import com.biliscript.android.model.ActiveTaskItem
import com.biliscript.android.model.AsrPreviewSnapshot
import com.biliscript.android.model.HighlightItem
import com.biliscript.android.model.SubtitleCue
import com.biliscript.android.model.VideoClip
import com.biliscript.android.ui.navigation.formatTimestampSeconds
import com.biliscript.android.ui.settings.SettingsOption
import com.biliscript.android.ui.settings.TARGET_LANG_OPTIONS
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
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.BiliSecondaryButton
import com.biliscript.android.ui.theme.BiliSegmentOption
import com.biliscript.android.ui.theme.BiliSegmentedControl
import com.biliscript.android.ui.theme.BiliStatusDot
import com.biliscript.android.ui.theme.BiliStatusTone
import com.biliscript.android.ui.theme.BiliSurfaceCard
import com.biliscript.android.ui.theme.BiliTouchIconButton
import com.biliscript.android.ui.theme.tabularMonospaceStyle
import com.biliscript.android.ui.theme.tabularNumberStyle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.Locale
import kotlin.math.abs
import kotlin.math.floor

internal fun subtitleLangFamily(raw: String?): String {
    val trimmed = raw?.trim()?.lowercase(Locale.ROOT).orEmpty()
    if (trimmed.isEmpty()) return ""
    val stripped = trimmed.removePrefix("ai-")
    return stripped.substringBefore('-').substringBefore('_')
}

internal fun resolveEffectiveTargetLanguage(
    sourceLang: String?,
    preferredTarget: String
): String {
    val sourceFamily = subtitleLangFamily(sourceLang)
    val preferred = preferredTarget.trim().lowercase(Locale.ROOT)
    val preferredFamily = subtitleLangFamily(preferred)
    if (preferred.isNotEmpty() && (sourceFamily.isEmpty() || preferredFamily != sourceFamily)) {
        return preferred
    }
    return if (sourceFamily == "zh") "en" else "zh"
}

internal fun targetLanguageLabel(code: String): String {
    val normalized = code.trim().lowercase(Locale.ROOT)
    return TARGET_LANG_OPTIONS.firstOrNull { it.value == normalized }?.label
        ?: TARGET_LANG_OPTIONS.firstOrNull { it.value == subtitleLangFamily(normalized) }?.label
        ?: code.ifBlank { "中文" }
}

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
    secondaryLines: List<String>,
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
            val primary = cue.content.trim()
            if (primary.isEmpty()) return@forEachIndexed
            val secondary = secondaryLines.getOrNull(idx).orEmpty()
            val text = if (secondary.isNotEmpty()) "$primary\n$secondary" else primary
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
    clip: VideoClip,
    cues: List<SubtitleCue>,
    secondaryCues: List<SubtitleCue>,
    subtitleLoading: Boolean,
    activeAsrTask: ActiveTaskItem?,
    asrProgress: String,
    searchQuery: String,
    onSearchQueryChange: (String) -> Unit,
    onSelectTrack: (String) -> Unit,
    onCancelTask: (String) -> Unit,
    onJumpToBilibili: (Double) -> Unit,
    onOpenAuthLogin: () -> Unit,
    onRequestFullSheet: () -> Unit,
    modifier: Modifier = Modifier,
    secondaryLang: String? = null,
    videoOpening: VideoOpening = VideoOpening(),
    bilingualEnabled: Boolean = false,
    bilingualDisplayOrder: String = "original-first",
    targetLanguage: String = "zh",
    fontSizeScale: Int = 100,
    defaultExportFormat: String = "srt",
    includeDateInFilename: Boolean = true,
    asrEligible: Boolean = false,
    asrSetup: AsrSetup? = null,
    onOpenAsrSettings: (SettingsSection) -> Unit = {},
    loggedIn: Boolean = false,
    onRetrySubtitles: () -> Unit = {},
    asrFraction: Double? = null,
    asrPreview: AsrPreviewSnapshot? = null,
    asrError: String? = null,
    activeTranslationTask: ActiveTaskItem? = null,
    translationError: String? = null,
    highlights: List<HighlightItem> = emptyList(),
    onToggleBilingual: () -> Unit = {},
    onSelectTargetLanguage: (String) -> Unit = {},
    onStartAsr: () -> Unit = {},
    onRetryAsr: () -> Unit = onStartAsr,
    onSaveHighlights: (List<HighlightItem>) -> Unit = {},
    onQuoteToChat: (SubtitleQuoteDraft) -> Unit = {},
    onCopyText: ((String) -> Unit)? = null
) {
    val colors = BiliScriptTheme.colors
    val palette = BiliScriptTheme.palette
    val isDark = BiliScriptTheme.isDark
    val themeFontScale = BiliScriptTheme.fontScale
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val listState = rememberLazyListState()
    val searchFocus = remember { FocusRequester() }
    CtrlShortcut(KeyEvent.KEYCODE_F, "搜索字幕") { searchFocus.requestFocus() }

    val effectiveTargetLang = remember(clip.selectedSubtitleLang, targetLanguage) {
        resolveEffectiveTargetLanguage(clip.selectedSubtitleLang, targetLanguage)
    }
    val translatedCount = remember(secondaryCues) { secondaryCues.count { it.content.isNotBlank() } }
    val hasSecondary = translatedCount > 0
    val showBilingual = remember(bilingualEnabled, hasSecondary, activeTranslationTask) {
        (bilingualEnabled || activeTranslationTask != null) && hasSecondary
    }
    val previewCues = remember(cues, activeAsrTask, asrPreview) {
        if (cues.isEmpty() && activeAsrTask != null) asrPreview?.flattenedCues.orEmpty() else emptyList()
    }
    val isStreamingPreview = cues.isEmpty() && previewCues.isNotEmpty()
    val displayCues = if (cues.isNotEmpty()) cues else previewCues

    // Scale relative to current theme typography without double-scaling when BiliScriptTheme already applied fontSizeScale.
    val fontScaleRatio = remember(fontSizeScale, themeFontScale) {
        val target = fontSizeScale.coerceIn(70, 130) / 100f
        (target / themeFontScale.coerceAtLeast(0.7f)).coerceIn(0.6f, 1.85f)
    }
    val primaryCueTextStyle = MaterialTheme.typography.bodyMedium.let { base ->
        if (abs(fontScaleRatio - 1f) < 0.01f) base else base.copy(
            fontSize = (base.fontSize.value * fontScaleRatio).coerceAtLeast(12f).sp,
            lineHeight = (base.lineHeight.value * fontScaleRatio).coerceAtLeast(18f).sp
        )
    }
    val secondaryCueTextStyle = MaterialTheme.typography.bodySmall.let { base ->
        if (abs(fontScaleRatio - 1f) < 0.01f) base else base.copy(
            fontSize = (base.fontSize.value * fontScaleRatio).coerceAtLeast(12f).sp,
            lineHeight = (base.lineHeight.value * fontScaleRatio).coerceAtLeast(16f).sp
        )
    }

    var selectedIndices by rememberSaveable(
        clip.clipKey, clip.selectedSubtitleId,
        stateSaver = Saver<Set<Int>, IntArray>(save = { it.toIntArray() }, restore = { it.toSet() })
    ) { mutableStateOf(emptySet()) }
    var selectionAnchor by rememberSaveable(clip.clipKey, clip.selectedSubtitleId) { mutableStateOf<Int?>(null) }
    var multiSelectMode by rememberSaveable(clip.clipKey, clip.selectedSubtitleId) { mutableStateOf(false) }
    var actionNotice by remember(clip.clipKey) { mutableStateOf<String?>(null) }

    var showTrackPicker by remember { mutableStateOf(false) }
    var showTargetLangPicker by remember { mutableStateOf(false) }
    var showOptionsMenu by remember { mutableStateOf(false) }
    var deliver by remember(clip.clipKey, cues) { mutableStateOf<VideoOpening?>(null) }
    deliver?.let { requested ->
        SummaryDelivery(
            clip = clip.copy(subtitleBody = cues),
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
    LaunchedEffect(cues.size) {
        if (selectedIndices.any { it !in cues.indices }) {
            selectedIndices = selectedIndices.filter { it in cues.indices }.toSet()
            if (selectedIndices.isEmpty()) {
                selectionAnchor = null
                multiSelectMode = false
            }
        }
    }

    val trimmedQuery = searchQuery.trim()
    val secondaryLines = remember(cues, secondaryCues, showBilingual) {
        if (showBilingual) SubtitleExporter.alignSecondaryLines(cues, secondaryCues) else emptyList()
    }
    val highlighted = remember(cues, highlights) { indexSubtitleHighlights(highlights, cues) }
    val matchIndices = remember(displayCues, secondaryLines, trimmedQuery) {
        if (trimmedQuery.isEmpty()) {
            emptyList()
        } else {
            buildList {
                displayCues.forEachIndexed { index, cue ->
                    val secondary = secondaryLines.getOrNull(index).orEmpty()
                    if (cue.content.contains(trimmedQuery, ignoreCase = true) ||
                        secondary.contains(trimmedQuery, ignoreCase = true)
                    ) {
                        add(index)
                    }
                }
            }
        }
    }
    var activeMatchCursor by rememberSaveable(clip.clipKey, clip.selectedSubtitleId, trimmedQuery) { mutableIntStateOf(0) }
    val safeMatchCursor = if (matchIndices.isEmpty()) 0 else activeMatchCursor.coerceIn(0, matchIndices.lastIndex)
    val activeMatchCueIndex = matchIndices.getOrNull(safeMatchCursor)

    var located by rememberSaveable(clip.clipKey, clip.selectedSubtitleId, trimmedQuery) { mutableStateOf(false) }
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

    if (showTargetLangPicker) {
        SingleChoicePickerDialog(
            title = "双语翻译目标语言",
            options = TARGET_LANG_OPTIONS,
            selected = effectiveTargetLang,
            onSelect = { lang ->
                showTargetLangPicker = false
                onSelectTargetLanguage(lang)
            },
            onDismiss = { showTargetLangPicker = false },
            dialogTestTag = "subtitle_target_lang_dialog"
        )
    }

    if (showExportDialog && cues.isNotEmpty()) {
        SubtitleExportDialog(
            clip = clip,
            cues = cues,
            secondaryCues = secondaryCues,
            secondaryLang = secondaryLang ?: effectiveTargetLang,
            bilingualDisplayOrder = bilingualDisplayOrder,
            defaultFormat = SubtitleExportFormat.fromWire(defaultExportFormat),
            defaultBilingual = showBilingual && hasSecondary,
            includeDateInFilename = includeDateInFilename,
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
    val offerAsr = asrEligible && activeAsrTask == null && !subtitleLoading && !fetchFailed && cues.isEmpty()
    val busyTranslating = activeTranslationTask != null
    val toolbarLocked = subtitleLoading || activeAsrTask != null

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
                    activeAsrTask != null -> {
                        val label = asrProgress.ifBlank { activeAsrTask.progress.ifBlank { "语音转写中" } }
                        val suffix = if (previewCues.isNotEmpty()) " · 预览 ${previewCues.size} 条" else ""
                        "$label$suffix" to BiliStatusTone.ACCENT
                    }
                    busyTranslating -> {
                        val label = if (translatedCount > 0 && cues.isNotEmpty()) {
                            "双语翻译中 · $translatedCount/${cues.size}"
                        } else {
                            activeTranslationTask?.progress?.ifBlank { "正在翻译双语字幕..." } ?: "正在翻译双语字幕..."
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
                            "${matchIndices.size}/${cues.size} 条匹配"
                        } else if (showBilingual) {
                            "双语就绪 · ${cues.size} 条"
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

                if (activeAsrTask != null) {
                    Spacer(modifier = Modifier.width(BiliScriptSpacing.related))
                    BiliDangerButton(
                        text = "取消",
                        onClick = { onCancelTask(activeAsrTask.requestId) },
                        modifier = Modifier.testTag("subtitle_asr_cancel_button")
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

            if (activeAsrTask != null) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("subtitle_asr_progress_bar"),
                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                ) {
                    val progressFraction = asrFraction?.takeIf { it.isFinite() }?.toFloat()?.coerceIn(0f, 1f)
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
                        val chunkSummary = if (asrPreview.totalChunks != null && asrPreview.totalChunks > 0) {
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

            if (!asrError.isNullOrBlank()) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(BiliScriptRadius.md))
                        .background(colors.dangerSoft)
                        .padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.detail)
                        .testTag("subtitle_asr_error_banner"),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                ) {
                    Text(
                        text = asrError,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.danger,
                        modifier = Modifier.weight(1f)
                    )
                    if (offerAsr && asrSetup == null) {
                        BiliSecondaryButton(
                            text = "重试转写",
                            onClick = onRetryAsr,
                            modifier = Modifier.testTag("subtitle_asr_retry_button")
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

            // Single-row compact search + icon toolbar (bilingual, export, overflow options)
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
                    val bilingualActive = showBilingual || busyTranslating
                    BiliTouchIconButton(
                        onClick = {
                            if (busyTranslating) {
                                activeTranslationTask?.let { onCancelTask(it.requestId) }
                            } else {
                                onToggleBilingual()
                            }
                        },
                        contentDescription = if (busyTranslating) "停止翻译" else "双语字幕",
                        enabled = busyTranslating || (cues.isNotEmpty() && !toolbarLocked),
                        busy = busyTranslating,
                        active = bilingualActive,
                        tint = if (bilingualActive) colors.tintedAccentText else colors.textSecondary,
                        modifier = Modifier.testTag("subtitle_bilingual_toggle")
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
                            if (cues.isNotEmpty() && !subtitleLoading && activeAsrTask == null) {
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
                                        text = "译至 ${targetLanguageLabel(effectiveTargetLang)}",
                                        style = MaterialTheme.typography.bodyMedium,
                                        color = colors.textPrimary
                                    )
                                },
                                enabled = cues.isNotEmpty() && !busyTranslating,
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
                            if (offerAsr && asrSetup != null) {
                                AsrSetupPrompt(asrSetup, onOpenAsrSettings)
                                return@BiliSurfaceCard
                            }
                            val emptyText = when {
                                subtitleLoading -> "正在加载字幕内容..."
                                activeAsrTask != null ->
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
                            } else if (offerAsr && asrError.isNullOrBlank()) {
                                Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
                                BiliPrimaryButton(
                                    text = "语音转写",
                                    onClick = onStartAsr,
                                    modifier = Modifier.testTag("subtitle_asr_start_button")
                                )
                            }
                        }
                    }
                } else {
                    if (isStreamingPreview) {
                        item(key = "asr_preview_banner") {
                            BiliStatusDot(
                                label = "实时转写预览 · 完成后将自动切换至正式字幕轨",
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
                            secondary = secondaryLines.getOrNull(index).orEmpty(),
                            translationFirst = bilingualDisplayOrder == "translation-first",
                            isStreamingPreview = isStreamingPreview,
                            isHighlighted = index in highlighted,
                            isSelected = !isStreamingPreview && index in selectedIndices,
                            isActiveSearchMatch = activeMatchCueIndex == index,
                            trimmedQuery = trimmedQuery,
                            primaryCueTextStyle = primaryCueTextStyle,
                            secondaryCueTextStyle = secondaryCueTextStyle,
                            onJumpToBilibili = onJumpToBilibili,
                            onSelect = {
                                val (nextSel, nextAnchor, nextMulti) = applyNextSelectionStep(
                                    currentSelection = selectedIndices,
                                    anchorIndex = selectionAnchor,
                                    multiSelectMode = multiSelectMode,
                                    tappedIndex = index
                                )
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
                    multiSelectMode = multiSelectMode,
                    allHighlighted = allSelectedHighlighted,
                    onToggleHighlight = {
                        val (updated, added) = toggleSubtitleHighlights(
                            existing = highlights,
                            matchedByIndex = highlighted,
                            selectedIndices = sortedSelection,
                            cues = cues,
                            secondaryLines = secondaryLines
                        )
                        onSaveHighlights(updated)
                        actionNotice = if (added) "已高亮并同步至笔记摘录" else "已取消选中字幕高亮"
                    },
                    onQuoteToChat = {
                        val draft = buildSubtitleQuoteDraft(
                            clipKey = clip.clipKey,
                            selectedIndices = sortedSelection,
                            cues = cues,
                            secondaryLines = secondaryLines
                        )
                        if (draft != null) {
                            clearSelection()
                            onQuoteToChat(draft)
                        }
                    },
                    onCopySubtitle = {
                        val text = buildSelectedSubtitleCopyText(
                            sortedIndices = sortedSelection,
                            cues = cues,
                            secondaryLines = secondaryLines,
                            bilingualDisplayOrder = bilingualDisplayOrder
                        )
                        if (text.isNotBlank()) {
                            copyAndNotify("BiliScript 字幕", text, "已复制 ${sortedSelection.size} 条字幕")
                        }
                    },
                    onCopyTimestampUrl = {
                        val firstCue = sortedSelection.firstOrNull()?.let { cues.getOrNull(it) }
                        if (firstCue != null) {
                            val url = buildTimestampedBilibiliUrl(clip, firstCue.from)
                            copyAndNotify("BiliScript 时间戳链接", url, "已复制带时间戳 B 站链接")
                        }
                    },
                    onOpenQuoteCard = {
                        val lines = sortedSelection.mapNotNull { idx ->
                            val cue = cues.getOrNull(idx) ?: return@mapNotNull null
                            val sec = secondaryLines.getOrNull(idx).orEmpty()
                            QuoteCardLine(primary = cue.content.trim(), secondary = sec)
                        }
                        if (lines.isNotEmpty()) {
                            val firstSec = sortedSelection.first().let { cues[it].from }
                            val lastCue = sortedSelection.last().let { cues[it] }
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
                                bilingualDisplayOrder = bilingualDisplayOrder,
                                palette = palette,
                                isDark = isDark
                            )
                        }
                    },
                    onClearSelection = ::clearSelection,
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
    secondary: String,
    translationFirst: Boolean,
    isStreamingPreview: Boolean,
    isHighlighted: Boolean,
    isSelected: Boolean,
    isActiveSearchMatch: Boolean,
    trimmedQuery: String,
    primaryCueTextStyle: TextStyle,
    secondaryCueTextStyle: TextStyle,
    onJumpToBilibili: (Double) -> Unit,
    onSelect: () -> Unit,
    onLongPress: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    val haptic = LocalHapticFeedback.current
    val secondaryOnTop = secondary.isNotEmpty() && translationFirst
    val topRaw = if (secondaryOnTop) secondary else cue.content
    val bottomRaw = if (secondaryOnTop) cue.content else secondary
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
                        haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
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
                        onLongClick = {
                            haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                            onLongPress()
                        }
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
                    .testTag("subtitle_cue_body_$index"),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
            ) {
                Text(
                    text = highlightQueryMatches(
                        text = topRaw,
                        query = trimmedQuery,
                        highlightBg = colors.accentSoft,
                        highlightFg = colors.accent
                    ),
                    style = primaryCueTextStyle,
                    color = if (isStreamingPreview) colors.textSecondary else colors.textPrimary
                )
                if (bottomRaw.isNotBlank()) {
                    Text(
                        text = highlightQueryMatches(
                            text = bottomRaw,
                            query = trimmedQuery,
                            highlightBg = colors.accentSoft,
                            highlightFg = colors.accent
                        ),
                        style = secondaryCueTextStyle,
                        color = colors.textSecondary
                    )
                }
            }
        }
    }
}

private fun buildSelectedSubtitleCopyText(
    sortedIndices: List<Int>,
    cues: List<SubtitleCue>,
    secondaryLines: List<String>,
    bilingualDisplayOrder: String
): String {
    val translationFirst = bilingualDisplayOrder == "translation-first"
    return sortedIndices.mapNotNull { idx ->
        val cue = cues.getOrNull(idx) ?: return@mapNotNull null
        val primary = cue.content.trim()
        if (primary.isEmpty()) return@mapNotNull null
        val secondary = secondaryLines.getOrNull(idx).orEmpty()
        when {
            secondary.isEmpty() -> primary
            translationFirst -> "$secondary\n$primary"
            else -> "$primary\n$secondary"
        }
    }.joinToString("\n")
}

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
                    fontWeight = FontWeight.SemiBold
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
                    label = if (allHighlighted) "取消高亮" else "高亮入笔记",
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
                            style = MaterialTheme.typography.bodyMedium.copy(
                                fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Normal
                            ),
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
    clip: VideoClip,
    cues: List<SubtitleCue>,
    secondaryCues: List<SubtitleCue>,
    secondaryLang: String?,
    bilingualDisplayOrder: String,
    defaultFormat: SubtitleExportFormat,
    defaultBilingual: Boolean,
    includeDateInFilename: Boolean,
    onDismiss: () -> Unit,
    onExportMessage: (String) -> Unit
) {
    val colors = BiliScriptTheme.colors
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val hasSecondary = remember(secondaryCues) { secondaryCues.any { it.content.isNotBlank() } }

    var selectedFormat by remember { mutableStateOf(defaultFormat) }
    var bilingualMode by remember { mutableStateOf(defaultBilingual && hasSecondary) }
    var busy by remember { mutableStateOf(false) }
    var dialogNotice by remember { mutableStateOf<String?>(null) }

    val payload = remember(
        clip,
        cues,
        secondaryCues,
        selectedFormat,
        bilingualMode,
        bilingualDisplayOrder,
        secondaryLang,
        includeDateInFilename
    ) {
        SubtitleExporter.buildExportPayload(
            clip = clip,
            cues = cues,
            secondaryCues = secondaryCues,
            format = selectedFormat,
            bilingualRequested = bilingualMode,
            bilingualDisplayOrder = bilingualDisplayOrder,
            secondaryLang = secondaryLang,
            includeDateInFilename = includeDateInFilename
        )
    }

    val safLauncher = rememberLauncherForActivityResult(ArtifactExporter.CreateDocumentWithMimeContract) { uri ->
        val currentPayload = payload ?: return@rememberLauncherForActivityResult
        if (uri == null) return@rememberLauncherForActivityResult
        scope.launch {
            busy = true
            val result = ArtifactExporter.writeToSafUri(context, uri) {
                currentPayload.text.toByteArray(Charsets.UTF_8)
            }
            busy = false
            result
                .onSuccess {
                    onExportMessage("已保存字幕文件：${currentPayload.fileName}")
                    onDismiss()
                }
                .onFailure { error ->
                    dialogNotice = error.message?.takeIf { it.isNotBlank() } ?: "保存文件失败，请重试。"
                }
        }
    }

    AlertDialog(
        onDismissRequest = { if (!busy) onDismiss() },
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
                    options = listOf(
                        BiliSegmentOption(SubtitleExportFormat.SRT, "SRT"),
                        BiliSegmentOption(SubtitleExportFormat.VTT, "VTT"),
                        BiliSegmentOption(SubtitleExportFormat.TXT, "TXT")
                    ),
                    selected = selectedFormat,
                    onSelect = { selectedFormat = it },
                    enabled = !busy,
                    backdropColor = colors.elevated,
                    modifier = Modifier.testTag("subtitle_export_format_segment")
                )

                if (hasSecondary) {
                    BiliSegmentedControl(
                        options = listOf(
                            BiliSegmentOption(false, "单语原文"),
                            BiliSegmentOption(true, "双语对照")
                        ),
                        selected = bilingualMode,
                        onSelect = { bilingualMode = it },
                        enabled = !busy,
                        backdropColor = colors.elevated,
                        modifier = Modifier.testTag("subtitle_export_mode_segment")
                    )
                }

                if (payload != null) {
                    Text(
                        text = payload.fileName,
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
                            scope.launch {
                                busy = true
                                val result = ArtifactExporter.shareTempFile(
                                    context = context,
                                    fileName = currentPayload.fileName,
                                    mimeType = currentPayload.mimeType,
                                    chooserTitle = "分享字幕文件",
                                    bytesProvider = { currentPayload.text.toByteArray(Charsets.UTF_8) }
                                )
                                busy = false
                                result
                                    .onSuccess { onDismiss() }
                                    .onFailure { error ->
                                        dialogNotice = error.message?.takeIf { it.isNotBlank() } ?: "无法调起系统分享。"
                                    }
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
                                scope.launch {
                                    busy = true
                                    val result = ArtifactExporter.saveToDownloads(
                                        context = context,
                                        fileName = currentPayload.fileName,
                                        mimeType = currentPayload.mimeType,
                                        bytesProvider = { currentPayload.text.toByteArray(Charsets.UTF_8) }
                                    )
                                    busy = false
                                    result
                                        .onSuccess {
                                            onExportMessage("已存入下载目录：Downloads/BiliScript/${currentPayload.fileName}")
                                            onDismiss()
                                        }
                                        .onFailure { error ->
                                            dialogNotice = error.message ?: "存入下载目录失败。"
                                        }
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
                                ArtifactExporter.launchSafCreateDocument(
                                    launcher = safLauncher,
                                    fileName = currentPayload.fileName,
                                    mimeType = currentPayload.mimeType
                                ).onFailure { error ->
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
                enabled = !busy,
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
