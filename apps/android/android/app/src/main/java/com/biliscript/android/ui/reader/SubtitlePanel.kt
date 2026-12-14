package com.biliscript.android.ui.reader

import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContract
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.BookmarkAdd
import androidx.compose.material.icons.rounded.BookmarkRemove
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.Download
import androidx.compose.material.icons.rounded.Image
import androidx.compose.material.icons.rounded.KeyboardArrowDown
import androidx.compose.material.icons.rounded.KeyboardArrowUp
import androidx.compose.material.icons.rounded.Link
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Share
import androidx.compose.material.icons.rounded.Translate
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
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
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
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
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.biliscript.android.export.ArtifactExporter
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
import com.biliscript.android.ui.navigation.findActivity
import com.biliscript.android.ui.navigation.formatTimestampSeconds
import com.biliscript.android.ui.settings.SEGMENTATION_STRATEGY_OPTIONS
import com.biliscript.android.ui.settings.SettingsOption
import com.biliscript.android.ui.settings.TARGET_LANG_OPTIONS
import com.biliscript.android.ui.theme.BiliDangerButton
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

private object CreateDocumentWithMimeContract : ActivityResultContract<Pair<String, String>, Uri?>() {
    override fun createIntent(context: Context, input: Pair<String, String>): Intent {
        val (fileName, mimeType) = input
        return Intent(Intent.ACTION_CREATE_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType(mimeType)
            .putExtra(Intent.EXTRA_TITLE, fileName)
    }

    override fun parseResult(resultCode: Int, intent: Intent?): Uri? =
        if (resultCode == Activity.RESULT_OK) intent?.data else null
}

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

internal fun segmentationStrategyShortLabel(strategy: String): String = when (strategy) {
    "rule" -> "规则断句"
    "stats" -> "统计断句"
    "off" -> "原始分段"
    else -> "自动断句"
}

internal fun findMatchingSubtitleHighlight(
    highlights: List<HighlightItem>,
    index: Int,
    cue: SubtitleCue
): HighlightItem? {
    val trimmedContent = cue.content.trim()
    return highlights.firstOrNull { item ->
        if (item.source != "subtitle") return@firstOrNull false
        val itemPrimary = item.text.lineSequence().firstOrNull()?.trim().orEmpty()
        val textMatches = trimmedContent.isNotEmpty() && itemPrimary.isNotEmpty() && (
            itemPrimary == trimmedContent ||
                itemPrimary.contains(trimmedContent) ||
                trimmedContent.contains(itemPrimary)
            )
        val itemFrom = item.from
        val timeNear = itemFrom != null && abs(cue.from - itemFrom) < 1.5
        if (item.subtitleIndex != null && item.subtitleIndex == index) {
            return@firstOrNull textMatches || timeNear
        }
        timeNear && textMatches
    }
}

internal fun toggleSubtitleHighlights(
    existing: List<HighlightItem>,
    selectedIndices: Collection<Int>,
    cues: List<SubtitleCue>,
    secondaryCues: List<SubtitleCue>,
    includeSecondary: Boolean,
    nowMillis: Long = System.currentTimeMillis()
): Pair<List<HighlightItem>, Boolean> {
    val sorted = selectedIndices.distinct().filter { it in cues.indices }.sorted()
    if (sorted.isEmpty()) return existing to false
    val matchedByIndex = sorted.associateWith { idx ->
        findMatchingSubtitleHighlight(existing, idx, cues[idx])
    }
    val allHighlighted = matchedByIndex.values.all { it != null }
    if (allHighlighted) {
        val removeIds = matchedByIndex.values.filterNotNull().map { it.id }.toSet()
        return existing.filterNot { it.id in removeIds } to false
    }
    val additions = buildList {
        sorted.forEachIndexed { offset, idx ->
            if (matchedByIndex[idx] != null) return@forEachIndexed
            val cue = cues[idx]
            val primary = cue.content.trim()
            if (primary.isEmpty()) return@forEachIndexed
            val secondary = if (includeSecondary && secondaryCues.isNotEmpty()) {
                SubtitleExporter.resolveSecondaryLine(idx, cue, cues, secondaryCues)
            } else {
                ""
            }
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
    bilingualEnabled: Boolean = false,
    bilingualDisplayOrder: String = "original-first",
    targetLanguage: String = "zh",
    segmentationStrategy: String = "auto",
    fontSizeScale: Int = 100,
    defaultExportFormat: String = "srt",
    includeDateInFilename: Boolean = true,
    asrEligible: Boolean = false,
    asrAutoFallback: String = "on-demand",
    asrFraction: Double? = null,
    asrPreview: AsrPreviewSnapshot? = null,
    asrError: String? = null,
    activeTranslationTask: ActiveTaskItem? = null,
    translationError: String? = null,
    highlights: List<HighlightItem> = emptyList(),
    onToggleBilingual: () -> Unit = {},
    onSelectTargetLanguage: (String) -> Unit = {},
    onSelectSegmentationStrategy: (String) -> Unit = {},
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
    val haptic = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    val listState = rememberLazyListState()

    val effectiveTargetLang = remember(clip.selectedSubtitleLang, targetLanguage) {
        resolveEffectiveTargetLanguage(clip.selectedSubtitleLang, targetLanguage)
    }
    val hasSecondary = remember(secondaryCues) { secondaryCues.any { it.content.isNotBlank() } }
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

    var selectedIndices by remember(clip.clipKey, clip.selectedSubtitleId) { mutableStateOf<Set<Int>>(emptySet()) }
    var selectionAnchor by remember(clip.clipKey, clip.selectedSubtitleId) { mutableStateOf<Int?>(null) }
    var multiSelectMode by remember(clip.clipKey, clip.selectedSubtitleId) { mutableStateOf(false) }
    var actionNotice by remember(clip.clipKey) { mutableStateOf<String?>(null) }

    var showTrackPicker by remember { mutableStateOf(false) }
    var showTargetLangPicker by remember { mutableStateOf(false) }
    var showSegmentationPicker by remember { mutableStateOf(false) }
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
    val matchIndices = remember(displayCues, secondaryCues, showBilingual, trimmedQuery) {
        if (trimmedQuery.isEmpty()) {
            emptyList()
        } else {
            buildList {
                displayCues.forEachIndexed { index, cue ->
                    val secondary = if (showBilingual && !isStreamingPreview) {
                        SubtitleExporter.resolveSecondaryLine(index, cue, displayCues, secondaryCues)
                    } else {
                        ""
                    }
                    if (cue.content.contains(trimmedQuery, ignoreCase = true) ||
                        secondary.contains(trimmedQuery, ignoreCase = true)
                    ) {
                        add(index)
                    }
                }
            }
        }
    }
    var activeMatchCursor by remember(trimmedQuery) { mutableIntStateOf(0) }
    val safeMatchCursor = if (matchIndices.isEmpty()) 0 else activeMatchCursor.coerceIn(0, matchIndices.lastIndex)
    val activeMatchCueIndex = matchIndices.getOrNull(safeMatchCursor)

    LaunchedEffect(trimmedQuery, matchIndices) {
        activeMatchCursor = 0
        val firstTarget = matchIndices.firstOrNull()
        if (trimmedQuery.isNotEmpty() && firstTarget != null) {
            listState.animateScrollToItem(firstTarget)
        }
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

    if (showSegmentationPicker) {
        SingleChoicePickerDialog(
            title = "字幕断句策略",
            options = SEGMENTATION_STRATEGY_OPTIONS,
            selected = segmentationStrategy,
            onSelect = { strategy ->
                showSegmentationPicker = false
                onSelectSegmentationStrategy(strategy)
            },
            onDismiss = { showSegmentationPicker = false },
            dialogTestTag = "subtitle_segmentation_dialog"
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
                .padding(horizontal = BiliScriptSpacing.lg, vertical = BiliScriptSpacing.sm),
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)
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
                        val translatedCount = secondaryCues.count { it.content.isNotBlank() }
                        val label = if (translatedCount > 0 && cues.isNotEmpty()) {
                            "双语翻译中 · $translatedCount/${cues.size}"
                        } else {
                            activeTranslationTask?.progress?.ifBlank { "正在翻译双语字幕..." } ?: "正在翻译双语字幕..."
                        }
                        label to BiliStatusTone.ACCENT
                    }
                    subtitleLoading -> "正在获取字幕" to BiliStatusTone.ACCENT
                    loginRequired -> formatNoSubtitleReason("bili-login-required") to BiliStatusTone.WARN
                    isUpowerExclusive -> formatNoSubtitleReason("upower-exclusive") to BiliStatusTone.WARN
                    clip.subtitleFetchState == "error" -> (
                        if (clip.noSubtitleReason.isNullOrBlank()) "字幕加载失败"
                        else formatNoSubtitleReason(clip.noSubtitleReason)
                    ) to BiliStatusTone.DANGER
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
                if (activeAsrTask != null) {
                    Spacer(modifier = Modifier.width(BiliScriptSpacing.sm))
                    BiliDangerButton(
                        text = "取消",
                        onClick = { onCancelTask(activeAsrTask.requestId) },
                        modifier = Modifier.testTag("subtitle_asr_cancel_button")
                    )
                } else if (loginRequired) {
                    Spacer(modifier = Modifier.width(BiliScriptSpacing.sm))
                    BiliSecondaryButton(
                        text = "去登录",
                        onClick = onOpenAuthLogin,
                        modifier = Modifier.testTag("reader_subtitle_login_button")
                    )
                }
            }

            if (activeAsrTask != null) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("subtitle_asr_progress_bar"),
                    verticalArrangement = Arrangement.spacedBy(4.dp)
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
                        .padding(horizontal = BiliScriptSpacing.md, vertical = BiliScriptSpacing.xs)
                        .testTag("subtitle_asr_error_banner"),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)
                ) {
                    Text(
                        text = asrError,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.danger,
                        modifier = Modifier.weight(1f)
                    )
                    if (asrEligible && activeAsrTask == null) {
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
                        .padding(horizontal = BiliScriptSpacing.md, vertical = BiliScriptSpacing.xs)
                        .testTag("subtitle_translation_error_banner")
                ) {
                    Text(
                        text = translationError,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.danger
                    )
                }
            }

            if (cues.isNotEmpty() || clip.subtitleTracks.isNotEmpty()) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState())
                        .testTag("subtitle_controls_strip"),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.xs)
                ) {
                    if (clip.subtitleTracks.size > 1) {
                        val activeTrackLabel = clip.subtitleTracks
                            .firstOrNull { it.id == clip.selectedSubtitleId }
                            ?.let { it.label.ifBlank { it.language.ifBlank { it.id } } }
                            ?: "字幕轨"
                        SubtitleControlChip(
                            label = activeTrackLabel,
                            active = false,
                            enabled = !toolbarLocked,
                            busy = subtitleLoading,
                            trailingChevron = true,
                            onClick = { showTrackPicker = true },
                            modifier = Modifier.testTag("subtitle_track_picker")
                        )
                    }

                    SubtitleControlChip(
                        label = if (busyTranslating) "停止翻译" else "双语",
                        active = showBilingual || busyTranslating,
                        enabled = busyTranslating || (cues.isNotEmpty() && !toolbarLocked),
                        busy = busyTranslating,
                        leadingIcon = Icons.Rounded.Translate,
                        onClick = {
                            if (busyTranslating) {
                                activeTranslationTask?.let { onCancelTask(it.requestId) }
                            } else {
                                onToggleBilingual()
                            }
                        },
                        modifier = Modifier.testTag("subtitle_bilingual_toggle")
                    )

                    SubtitleControlChip(
                        label = "译至 ${targetLanguageLabel(effectiveTargetLang)}",
                        active = false,
                        enabled = cues.isNotEmpty() && !toolbarLocked && !busyTranslating,
                        trailingChevron = true,
                        onClick = { showTargetLangPicker = true },
                        modifier = Modifier.testTag("subtitle_target_lang_picker")
                    )

                    SubtitleControlChip(
                        label = segmentationStrategyShortLabel(segmentationStrategy),
                        active = false,
                        enabled = cues.isNotEmpty() && !toolbarLocked && !busyTranslating,
                        trailingChevron = true,
                        onClick = { showSegmentationPicker = true },
                        modifier = Modifier.testTag("subtitle_segmentation_picker")
                    )

                    SubtitleControlChip(
                        label = "导出",
                        active = false,
                        enabled = cues.isNotEmpty() && !subtitleLoading,
                        leadingIcon = Icons.Rounded.Download,
                        onClick = { showExportDialog = true },
                        modifier = Modifier.testTag("subtitle_export_button")
                    )
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.xs)
            ) {
                OutlinedTextField(
                    value = searchQuery,
                    onValueChange = onSearchQueryChange,
                    modifier = Modifier
                        .weight(1f)
                        .onFocusChanged { state ->
                            if (state.isFocused) onRequestFullSheet()
                        }
                        .testTag("reader_subtitle_search"),
                    singleLine = true,
                    textStyle = MaterialTheme.typography.bodyMedium.copy(color = colors.textPrimary),
                    placeholder = {
                        Text(
                            text = "搜索字幕关键词",
                            style = MaterialTheme.typography.bodyMedium,
                            color = colors.textFaint
                        )
                    },
                    leadingIcon = {
                        Icon(
                            imageVector = Icons.Rounded.Search,
                            contentDescription = null,
                            tint = colors.textFaint,
                            modifier = Modifier.size(18.dp)
                        )
                    },
                    trailingIcon = if (searchQuery.isNotEmpty()) {
                        {
                            BiliTouchIconButton(
                                onClick = { onSearchQueryChange("") },
                                contentDescription = "清空字幕搜索",
                                tint = colors.textSecondary
                            ) {
                                Icon(
                                    imageVector = Icons.Rounded.Close,
                                    contentDescription = null,
                                    modifier = Modifier.size(18.dp)
                                )
                            }
                        }
                    } else {
                        null
                    },
                    shape = RoundedCornerShape(BiliScriptRadius.md),
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedContainerColor = colors.card,
                        unfocusedContainerColor = colors.card,
                        focusedBorderColor = colors.accent,
                        unfocusedBorderColor = colors.border,
                        cursorColor = colors.accent
                    )
                )

                if (searchQuery.isNotEmpty()) {
                    Text(
                        text = if (matchIndices.isEmpty()) "0/0" else "${safeMatchCursor + 1}/${matchIndices.size}",
                        style = tabularNumberStyle(MaterialTheme.typography.labelMedium),
                        color = if (matchIndices.isEmpty()) colors.textFaint else colors.accent,
                        maxLines = 1,
                        softWrap = false,
                        modifier = Modifier
                            .padding(horizontal = 2.dp)
                            .testTag("subtitle_search_match_count")
                    )
                }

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
                            imageVector = Icons.Rounded.KeyboardArrowUp,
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
                            imageVector = Icons.Rounded.KeyboardArrowDown,
                            contentDescription = null,
                            modifier = Modifier.size(22.dp)
                        )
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
                        .padding(horizontal = BiliScriptSpacing.md, vertical = 6.dp)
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
                            imageVector = Icons.Rounded.Close,
                            contentDescription = null,
                            modifier = Modifier.size(16.dp)
                        )
                    }
                }
            }
        }

        HorizontalDivider(color = colors.border, thickness = 1.dp)

        Box(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
        ) {
            val hasSelection = !isStreamingPreview && selectedIndices.isNotEmpty()
            val listBottomPadding = if (hasSelection) 132.dp else BiliScriptSpacing.lg

            LazyColumn(
                state = listState,
                modifier = Modifier
                    .fillMaxSize()
                    .testTag("reader_subtitles_list"),
                contentPadding = PaddingValues(
                    start = BiliScriptSpacing.lg,
                    end = BiliScriptSpacing.lg,
                    top = BiliScriptSpacing.md,
                    bottom = listBottomPadding
                ),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)
            ) {
                if (displayCues.isEmpty()) {
                    item(key = "subtitle_empty_state") {
                        BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                            val emptyText = when {
                                subtitleLoading -> "正在加载字幕内容..."
                                loginRequired ->
                                    "该视频字幕需登录 B 站账号后读取，请前往登录后重试。"
                                isUpowerExclusive ->
                                    "该视频为充电专属内容，请在 B 站确认观看权限后重试。"
                                clip.subtitleFetchState == "error" ->
                                    "字幕请求失败，请检查网络连接后重试。"
                                activeAsrTask != null ->
                                    "正在解析音频并等待首个转写片段..."
                                asrEligible && asrAutoFallback == "manual" ->
                                    "当前视频无公开字幕，已设为手动转写模式，可点击下方按钮启动语音转写。"
                                asrEligible && asrAutoFallback == "always" ->
                                    "当前视频无公开字幕，支持云端语音转写生成字幕。"
                                asrEligible ->
                                    "当前视频无公开字幕，可按需启动云端语音转写。"
                                else -> "该视频暂未提供字幕内容。"
                            }
                            Text(
                                text = emptyText,
                                style = MaterialTheme.typography.bodyMedium,
                                color = colors.textSecondary
                            )
                            if (asrEligible && activeAsrTask == null && !subtitleLoading && !loginRequired && !isUpowerExclusive) {
                                Spacer(modifier = Modifier.height(BiliScriptSpacing.md))
                                BiliPrimaryButton(
                                    text = if (!asrError.isNullOrBlank()) "重新语音转写" else "语音转写",
                                    onClick = if (!asrError.isNullOrBlank()) onRetryAsr else onStartAsr,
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
                                    .padding(bottom = BiliScriptSpacing.xs)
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
                        val secondary = if (showBilingual && !isStreamingPreview) {
                            SubtitleExporter.resolveSecondaryLine(index, cue, displayCues, secondaryCues)
                        } else {
                            ""
                        }
                        val isHighlighted = !isStreamingPreview &&
                            findMatchingSubtitleHighlight(highlights, index, cue) != null
                        val isSelected = !isStreamingPreview && index in selectedIndices
                        val isActiveSearchMatch = activeMatchCueIndex == index
                        val translationFirst = bilingualDisplayOrder == "translation-first"
                        val topRaw = if (secondary.isNotEmpty() && translationFirst) secondary else cue.content
                        val bottomRaw = if (secondary.isNotEmpty() && translationFirst) cue.content else secondary

                        val rowShape = RoundedCornerShape(BiliScriptRadius.md)
                        val rowBg = when {
                            isSelected -> colors.accentSoft
                            isActiveSearchMatch -> colors.surface2
                            else -> colors.card
                        }
                        val rowBorder = when {
                            isSelected -> BorderStroke(1.dp, colors.accent.copy(alpha = if (colors.isEditorial) 0.55f else 0.35f))
                            isActiveSearchMatch -> BorderStroke(1.dp, colors.accent.copy(alpha = 0.28f))
                            else -> null
                        }

                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(IntrinsicSize.Min)
                                .heightIn(min = BiliScriptTouchMin)
                                .clip(rowShape)
                                .background(rowBg, rowShape)
                                .let { base -> if (rowBorder != null) base.border(rowBorder, rowShape) else base }
                                .testTag(if (isStreamingPreview) "subtitle_asr_preview_cue_$index" else "reader_subtitle_cue_$index"),
                            verticalAlignment = Alignment.Top
                        ) {
                            if (isHighlighted) {
                                Box(
                                    modifier = Modifier
                                        .width(3.dp)
                                        .fillMaxHeight()
                                        .background(colors.accent)
                                        .testTag("subtitle_cue_highlight_bar_$index")
                                )
                            }

                            Box(
                                contentAlignment = Alignment.Center,
                                modifier = Modifier
                                    .sizeIn(minWidth = 56.dp, minHeight = BiliScriptTouchMin)
                                    .clip(RoundedCornerShape(BiliScriptRadius.sm))
                                    .clickable(role = Role.Button) {
                                        haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                        onJumpToBilibili(cue.from)
                                    }
                                    .padding(horizontal = 8.dp, vertical = 10.dp)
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
                                        onClick = {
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
                                        onLongClick = {
                                            haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                                            multiSelectMode = true
                                            selectionAnchor = index
                                            selectedIndices = selectedIndices + index
                                        }
                                    )
                                    .padding(
                                        start = BiliScriptSpacing.xs,
                                        end = BiliScriptSpacing.md,
                                        top = 10.dp,
                                        bottom = 10.dp
                                    )
                                    .semantics {
                                        this.selected = isSelected
                                    }
                                    .testTag("subtitle_cue_body_$index"),
                                verticalArrangement = Arrangement.spacedBy(3.dp)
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
            }

            if (hasSelection) {
                val sortedSelection = remember(selectedIndices) { selectedIndices.sorted() }
                val allSelectedHighlighted = remember(sortedSelection, highlights, cues) {
                    sortedSelection.isNotEmpty() && sortedSelection.all { idx ->
                        idx in cues.indices && findMatchingSubtitleHighlight(highlights, idx, cues[idx]) != null
                    }
                }
                SubtitleSelectionCapsule(
                    selectedCount = sortedSelection.size,
                    multiSelectMode = multiSelectMode,
                    allHighlighted = allSelectedHighlighted,
                    onToggleHighlight = {
                        val (updated, added) = toggleSubtitleHighlights(
                            existing = highlights,
                            selectedIndices = sortedSelection,
                            cues = cues,
                            secondaryCues = secondaryCues,
                            includeSecondary = showBilingual
                        )
                        onSaveHighlights(updated)
                        actionNotice = if (added) "已高亮并同步至笔记摘录" else "已取消选中字幕高亮"
                    },
                    onQuoteToChat = {
                        val draft = buildSubtitleQuoteDraft(
                            clipKey = clip.clipKey,
                            selectedIndices = sortedSelection,
                            cues = cues,
                            secondaryCues = secondaryCues,
                            includeSecondary = showBilingual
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
                            secondaryCues = secondaryCues,
                            includeSecondary = showBilingual,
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
                            val sec = if (showBilingual) {
                                SubtitleExporter.resolveSecondaryLine(idx, cue, cues, secondaryCues)
                            } else {
                                ""
                            }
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
                        .padding(horizontal = BiliScriptSpacing.md, vertical = BiliScriptSpacing.sm)
                )
            }
        }
    }
}

private fun buildSelectedSubtitleCopyText(
    sortedIndices: List<Int>,
    cues: List<SubtitleCue>,
    secondaryCues: List<SubtitleCue>,
    includeSecondary: Boolean,
    bilingualDisplayOrder: String
): String {
    val translationFirst = bilingualDisplayOrder == "translation-first"
    return sortedIndices.mapNotNull { idx ->
        val cue = cues.getOrNull(idx) ?: return@mapNotNull null
        val primary = cue.content.trim()
        if (primary.isEmpty()) return@mapNotNull null
        val secondary = if (includeSecondary && secondaryCues.isNotEmpty()) {
            SubtitleExporter.resolveSecondaryLine(idx, cue, cues, secondaryCues)
        } else {
            ""
        }
        when {
            secondary.isEmpty() -> primary
            translationFirst -> "$secondary\n$primary"
            else -> "$primary\n$secondary"
        }
    }.joinToString("\n")
}

private fun highlightQueryMatches(
    text: String,
    query: String,
    highlightBg: Color,
    highlightFg: Color
): AnnotatedString {
    if (query.isEmpty() || text.isEmpty()) return AnnotatedString(text)
    val lowerText = text.lowercase(Locale.ROOT)
    val lowerQuery = query.lowercase(Locale.ROOT)
    return buildAnnotatedString {
        append(text)
        var start = 0
        while (start < lowerText.length) {
            val match = lowerText.indexOf(lowerQuery, startIndex = start)
            if (match < 0) break
            val end = (match + lowerQuery.length).coerceAtMost(text.length)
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
private fun SubtitleControlChip(
    label: String,
    active: Boolean,
    enabled: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    busy: Boolean = false,
    leadingIcon: ImageVector? = null,
    trailingChevron: Boolean = false
) {
    val colors = BiliScriptTheme.colors
    val interactive = enabled && (!busy || active)
    val trueDisabled = !enabled && !busy
    val shape = RoundedCornerShape(BiliScriptRadius.pill)
    val container = when {
        trueDisabled -> colors.surface3
        active -> colors.accentSoft
        else -> colors.surface2
    }
    val content = when {
        trueDisabled -> colors.textFaint
        active -> colors.accent
        else -> colors.textPrimary
    }
    val border = when {
        trueDisabled -> null
        active -> BorderStroke(1.dp, colors.accent.copy(alpha = 0.24f))
        else -> BorderStroke(1.dp, colors.border)
    }

    Surface(
        modifier = modifier
            .heightIn(min = BiliScriptTouchMin)
            .clip(shape)
            .clickable(enabled = interactive, role = Role.Button, onClick = onClick)
            .semantics {
                if (busy) stateDescription = "处理中"
            },
        shape = shape,
        color = container,
        contentColor = content,
        border = border,
        tonalElevation = 0.dp,
        shadowElevation = 0.dp
    ) {
        Row(
            modifier = Modifier.padding(horizontal = BiliScriptSpacing.md),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp)
        ) {
            if (busy) {
                CircularProgressIndicator(
                    modifier = Modifier.size(14.dp),
                    strokeWidth = 2.dp,
                    color = content
                )
            } else if (leadingIcon != null) {
                Icon(
                    imageVector = leadingIcon,
                    contentDescription = null,
                    tint = content,
                    modifier = Modifier.size(16.dp)
                )
            }
            Text(
                text = label,
                style = MaterialTheme.typography.labelMedium.copy(
                    fontWeight = if (active) FontWeight.SemiBold else FontWeight.Medium
                ),
                color = content,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            if (trailingChevron) {
                Icon(
                    imageVector = Icons.Rounded.KeyboardArrowDown,
                    contentDescription = null,
                    tint = content,
                    modifier = Modifier.size(16.dp)
                )
            }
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
                    .padding(start = BiliScriptSpacing.md, end = BiliScriptSpacing.xs),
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
                            .padding(horizontal = BiliScriptSpacing.sm)
                            .testTag("subtitle_action_copy_url"),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.Link,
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
                            imageVector = Icons.Rounded.Close,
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
                    .padding(horizontal = BiliScriptSpacing.xs, vertical = BiliScriptSpacing.xs),
                horizontalArrangement = Arrangement.spacedBy(2.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                CapsuleActionButton(
                    icon = if (allHighlighted) Icons.Rounded.BookmarkRemove else Icons.Rounded.BookmarkAdd,
                    label = if (allHighlighted) "取消高亮" else "高亮入笔记",
                    highlighted = allHighlighted,
                    onClick = onToggleHighlight,
                    modifier = Modifier
                        .weight(1f)
                        .testTag("subtitle_action_highlight")
                )
                CapsuleActionButton(
                    icon = Icons.Rounded.AutoAwesome,
                    label = "引用问 AI",
                    highlighted = false,
                    onClick = onQuoteToChat,
                    modifier = Modifier
                        .weight(1f)
                        .testTag("subtitle_action_ask_ai")
                )
                CapsuleActionButton(
                    icon = Icons.Rounded.ContentCopy,
                    label = "复制",
                    highlighted = false,
                    onClick = onCopySubtitle,
                    modifier = Modifier
                        .weight(1f)
                        .testTag("subtitle_action_copy")
                )
                CapsuleActionButton(
                    icon = Icons.Rounded.Image,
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
            .padding(horizontal = 4.dp, vertical = 6.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(2.dp)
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
            LazyColumn(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(max = 320.dp),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.xs)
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
                            .padding(horizontal = BiliScriptSpacing.md, vertical = BiliScriptSpacing.sm),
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

    val safLauncher = rememberLauncherForActivityResult(CreateDocumentWithMimeContract) { uri ->
        val currentPayload = payload ?: return@rememberLauncherForActivityResult
        if (uri == null) return@rememberLauncherForActivityResult
        scope.launch {
            busy = true
            val result = withContext(Dispatchers.IO) {
                ArtifactExporter.writeToSafUri(context, uri, currentPayload.text)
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
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.md)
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
                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.xs)
                ) {
                    BiliPrimaryButton(
                        text = "系统分享",
                        enabled = payload != null,
                        busy = busy,
                        leadingIcon = {
                            Icon(
                                imageVector = Icons.Rounded.Share,
                                contentDescription = null,
                                modifier = Modifier.size(18.dp)
                            )
                        },
                        onClick = {
                            val currentPayload = payload ?: return@BiliPrimaryButton
                            scope.launch {
                                busy = true
                                val fileResult = withContext(Dispatchers.IO) {
                                    runCatching {
                                        ArtifactExporter.writeTempExportFile(
                                            context = context,
                                            fileName = currentPayload.fileName,
                                            text = currentPayload.text
                                        )
                                    }
                                }
                                busy = false
                                fileResult
                                    .onSuccess { file ->
                                        runCatching {
                                            val intent = ArtifactExporter.createShareIntent(
                                                context = context,
                                                file = file,
                                                mimeType = currentPayload.mimeType,
                                                chooserTitle = "分享字幕文件"
                                            )
                                            launchChooserIntent(context, intent)
                                            onDismiss()
                                        }.onFailure { error ->
                                            dialogNotice = error.message ?: "无法调起系统分享。"
                                        }
                                    }
                                    .onFailure { error ->
                                        dialogNotice = error.message ?: "无法写入临时分享文件。"
                                    }
                            }
                        },
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("subtitle_export_share_button")
                    )

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.xs)
                    ) {
                        BiliSecondaryButton(
                            text = "存入下载",
                            enabled = payload != null && !busy,
                            onClick = {
                                val currentPayload = payload ?: return@BiliSecondaryButton
                                scope.launch {
                                    busy = true
                                    val result = withContext(Dispatchers.IO) {
                                        ArtifactExporter.saveToDownloads(
                                            context = context,
                                            fileName = currentPayload.fileName,
                                            mimeType = currentPayload.mimeType,
                                            bytes = currentPayload.text.toByteArray(Charsets.UTF_8)
                                        )
                                    }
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
                                runCatching {
                                    safLauncher.launch(currentPayload.fileName to currentPayload.mimeType)
                                }.onFailure { error ->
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

    val safLauncher = rememberLauncherForActivityResult(CreateDocumentWithMimeContract) { uri ->
        if (uri == null) return@rememberLauncherForActivityResult
        scope.launch {
            busy = true
            val result = withContext(Dispatchers.IO) {
                val bytes = QuoteCardRenderer.renderPngBytes(spec)
                ArtifactExporter.writeToSafUri(context, uri, bytes)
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
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.md)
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
                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.xs)
                ) {
                    BiliPrimaryButton(
                        text = "系统分享",
                        enabled = previewBitmap != null,
                        busy = busy,
                        leadingIcon = {
                            Icon(
                                imageVector = Icons.Rounded.Share,
                                contentDescription = null,
                                modifier = Modifier.size(18.dp)
                            )
                        },
                        onClick = {
                            scope.launch {
                                busy = true
                                val fileResult = withContext(Dispatchers.IO) {
                                    runCatching {
                                        val bytes = QuoteCardRenderer.renderPngBytes(spec)
                                        ArtifactExporter.writeTempExportFile(
                                            context = context,
                                            fileName = fileName,
                                            bytes = bytes
                                        )
                                    }
                                }
                                busy = false
                                fileResult
                                    .onSuccess { file ->
                                        runCatching {
                                            val intent = ArtifactExporter.createShareIntent(
                                                context = context,
                                                file = file,
                                                mimeType = "image/png",
                                                chooserTitle = "分享金句卡"
                                            )
                                            launchChooserIntent(context, intent)
                                            onDismiss()
                                        }.onFailure { error ->
                                            dialogError = error.message ?: "无法调起系统分享。"
                                        }
                                    }
                                    .onFailure { error ->
                                        dialogError = error.message ?: "生成金句卡文件失败。"
                                    }
                            }
                        },
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("quote_card_share_button")
                    )

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.xs)
                    ) {
                        BiliSecondaryButton(
                            text = "存入相册",
                            enabled = previewBitmap != null && !busy,
                            onClick = {
                                scope.launch {
                                    busy = true
                                    val result = withContext(Dispatchers.IO) {
                                        val bytes = QuoteCardRenderer.renderPngBytes(spec)
                                        ArtifactExporter.saveToPictures(
                                            context = context,
                                            fileName = fileName,
                                            mimeType = "image/png",
                                            bytes = bytes
                                        )
                                    }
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
                                runCatching {
                                    safLauncher.launch(fileName to "image/png")
                                }.onFailure { error ->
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

private fun launchChooserIntent(context: Context, intent: Intent) {
    val activity = context.findActivity()
    if (activity != null) {
        activity.startActivity(intent)
    } else {
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
    }
}
