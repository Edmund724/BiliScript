package com.biliscript.android.ui.reader

import com.biliscript.mobile.reader.PartSearchActions
import com.biliscript.mobile.reader.ReaderJump
import com.biliscript.mobile.reader.SubtitleQuoteDraft
import com.biliscript.mobile.reader.SubtitlePane
import com.biliscript.mobile.reader.SubtitleSelectionActions
import com.biliscript.mobile.reader.indexSubtitleHighlights
import com.biliscript.mobile.reader.toggleSubtitleHighlights
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.view.KeyEvent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.dp
import com.biliscript.android.R
import com.biliscript.android.ReaderHost
import com.biliscript.android.VideoOpenMode
import com.biliscript.android.VideoOpening
import com.biliscript.android.export.ArtifactExporter
import com.biliscript.android.export.QuoteCardRenderer
import com.biliscript.mobile.reader.QuoteCardPreviewDialog
import com.biliscript.mobile.reader.SelectedQuoteCard
import com.biliscript.mobile.reader.buildQuoteCard
import com.biliscript.android.export.SubtitleExportFormat
import com.biliscript.android.export.SubtitleExportPayload
import com.biliscript.android.export.SubtitleExporter
import com.biliscript.android.model.ActiveTaskItem
import com.biliscript.android.model.AsrPreviewSnapshot
import com.biliscript.android.model.AsrRecovery
import com.biliscript.android.model.Choice
import com.biliscript.mobile.reader.AsrProgressBar
import com.biliscript.mobile.reader.HighlightItem
import com.biliscript.android.model.SubtitleCue
import com.biliscript.android.model.SubtitleTaskKind
import com.biliscript.android.model.TranslationLanguageView
import com.biliscript.android.model.VideoClip
import com.biliscript.android.ui.chat.rememberChatSpeech
import com.biliscript.android.ui.navigation.CtrlShortcut
import com.biliscript.mobile.settings.SettingsOption
import com.biliscript.mobile.settings.SettingsSection
import com.biliscript.android.ui.share.SummaryDelivery
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.mobile.theme.performToggleFeedback
import com.biliscript.mobile.reader.SubtitleAccess
import com.biliscript.mobile.reader.SubtitleAccessButton
import com.biliscript.mobile.reader.SubtitleAccessEmpty
import com.biliscript.mobile.reader.SubtitleExportDialog
import com.biliscript.mobile.reader.SubtitleLanguageSwitch
import com.biliscript.mobile.reader.SubtitleOptionsMenu
import com.biliscript.mobile.reader.SubtitlePicker
import com.biliscript.mobile.reader.rememberSubtitleSelection
import com.biliscript.mobile.theme.BiliDangerButton
import com.biliscript.mobile.theme.BiliConfirmDialog
import com.biliscript.mobile.theme.BiliScriptRadius
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliSecondaryButton
import com.biliscript.mobile.theme.BiliSegmentOption
import com.biliscript.mobile.theme.BiliStatusTone
import com.biliscript.mobile.theme.BiliTouchIconButton
import com.biliscript.mobile.theme.tabularNumberStyle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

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
    partSearch: PartSearchActions? = null,
    partJump: ReaderJump? = null,
    onPartScrolled: (ReaderJump) -> Unit = {},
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
    asrRecovery: AsrRecovery? = null,
    onDiscardRecovery: (String, AsrRecovery) -> Unit = { _, _ -> },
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

    val effectiveTargetLang = languageView?.effectiveTarget
    val translatedCount = remember(secondaryCues) { secondaryCues.count { it.content.isNotBlank() } }
    val showingTranslation = showTranslatedSubtitles && translatedCount > 0
    val translationAvailable = translatedCount > 0 && secondaryLang != null && secondaryLang == effectiveTargetLang
    val previewCues = remember(cues, activeSubtitleTask, asrPreview) {
        if (cues.isEmpty() && activeSubtitleTask != null) asrPreview?.flattenedCues.orEmpty() else emptyList()
    }
    val isStreamingPreview = cues.isEmpty() && previewCues.isNotEmpty()
    val currentCues = if (showingTranslation) secondaryCues else cues
    val displayCues = currentCues.ifEmpty { previewCues }
    val currentLanguage = if (showingTranslation) secondaryLang ?: effectiveTargetLang else clip.selectedSubtitleLang

    val selection = rememberSubtitleSelection(clip.clipKey, clip.selectedSubtitleId, showingTranslation, currentCues.size)
    val selectedIndices = selection.indices
    val speech = rememberChatSpeech(listOf(clip.clipKey, clip.selectedSubtitleId, showingTranslation, selectedIndices), host = speechHost)
    var actionNotice by remember(clip.clipKey) { mutableStateOf<String?>(null) }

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
    var quoteCard by remember(clip.clipKey, clip.selectedSubtitleId, showingTranslation) {
        mutableStateOf<SelectedQuoteCard?>(null)
    }

    val highlighted = remember(currentCues, highlights) { indexSubtitleHighlights(highlights, currentCues) }

    fun copyAndNotify(label: String, text: String, notice: String) {
        val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
        clipboard?.setPrimaryClip(ClipData.newPlainText(label, text))
        onCopyText?.invoke(text)
        actionNotice = notice
    }

    if (showExportDialog && currentCues.isNotEmpty()) {
        AndroidSubtitleExport(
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

    quoteCard?.let { card ->
        AndroidQuoteCard(
            clip = clip,
            card = card,
            includeDateInFilename = includeDateInFilename,
            onDismiss = { quoteCard = null },
            onExportMessage = { msg -> actionNotice = msg }
        )
    }

    val access = SubtitleAccess(
        noSubtitleReason = clip.noSubtitleReason,
        subtitleFetchState = clip.subtitleFetchState,
        hasCues = cues.isNotEmpty(),
        asrEligible = asrEligible,
        loggedIn = loggedIn,
        loading = subtitleLoading,
        transcribing = activeSubtitleTask != null
    )
    val busyTranslating = activeTranslationTask != null
    val toolbarLocked = subtitleLoading || activeSubtitleTask != null
    SubtitlePane(
        clipKey = clip.clipKey,
        trackId = clip.selectedSubtitleId,
        cues = displayCues,
        translated = showingTranslation,
        translationAvailable = translationAvailable,
        query = searchQuery,
        onQueryChange = onSearchQueryChange,
        partSearch = partSearch.takeUnless { toolbarLocked },
        pending = partJump,
        onScrolled = {
            if (partJump != null) {
                selection.clear()
                selection.select(partJump.index)
                onPartScrolled(partJump)
            }
        },
        selection = selection,
        highlighted = highlighted.keys,
        onJump = { onJumpToBilibili(displayCues[it].from) },
        modifier = modifier,
        isStreamingPreview = isStreamingPreview,
        hasOtherTracks = clip.subtitleTracks.size > 1,
        searchShortcut = { CtrlShortcut(KeyEvent.KEYCODE_F, "搜索字幕", it) },
        onSearchFocus = onRequestFullSheet,
        status = { searchStatus ->
            when {
                activeSubtitleTask != null -> {
                    val label = subtitleProgress.ifBlank { activeSubtitleTask.progress }.ifBlank { "语音转写中" }
                    label to BiliStatusTone.ACCENT
                }
                activeTranslationTask != null -> {
                    val label = if (translatedCount > 0 && cues.isNotEmpty()) {
                        "字幕翻译中 · $translatedCount/${cues.size}"
                    } else {
                        activeTranslationTask.progress.ifBlank { "正在翻译字幕..." }
                    }
                    label to BiliStatusTone.ACCENT
                }
                else -> access.status(
                    searchStatus = searchStatus,
                    trackCount = clip.subtitleTracks.size
                )
            }
        },
        statusAction = {
            if (activeSubtitleTask != null) {
                Spacer(modifier = Modifier.width(BiliScriptSpacing.related))
                BiliDangerButton(
                    text = "取消",
                    onClick = { onCancelTask(activeSubtitleTask.requestId) },
                    modifier = Modifier.testTag("subtitle_${activeSubtitleTask.kind}_cancel_button")
                )
            } else if (activeTranslationTask != null) {
                Spacer(modifier = Modifier.width(BiliScriptSpacing.related))
                BiliSecondaryButton(
                    text = "停止翻译",
                    onClick = { onCancelTask(activeTranslationTask.requestId) },
                    modifier = Modifier.testTag("subtitle_stop_translation")
                )
            } else {
                SubtitleAccessButton(
                    access = access,
                    onOpenAuthLogin = onOpenAuthLogin,
                    onRetrySubtitles = onRetrySubtitles,
                    modifier = Modifier.padding(start = BiliScriptSpacing.related)
                )
            }
        },
        beforeSearch = {
            if (activeSubtitleTask != null) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("subtitle_${activeSubtitleTask.kind}_progress_bar"),
                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                ) {
                    AsrProgressBar(fraction = subtitleFraction, modifier = Modifier.fillMaxWidth())
                    val totalChunks = asrPreview?.totalChunks
                    if (totalChunks != null && totalChunks > 0) {
                        Text(
                            text = "已完成 ${asrPreview.completedChunkIndices.size}/$totalChunks 个片段",
                            style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                            color = colors.textSecondary,
                            modifier = Modifier.testTag("subtitle_asr_chunk_progress")
                        )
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
                    if (access.offerRecognition && asrSetup == null && asrRecovery == null) {
                        BiliSecondaryButton(
                            text = "重试转写",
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
        },
        actions = {
            if (cues.isNotEmpty() || clip.subtitleTracks.isNotEmpty()) {
                if (!busyTranslating && cues.isNotEmpty()) {
                    SubtitleLanguageSwitch(
                        translationAvailable = translationAvailable,
                        showingTranslation = showingTranslation,
                        enabled = languageView != null && !toolbarLocked,
                        onToggle = onToggleTranslation
                    )
                }
                val canDeliver = cues.isNotEmpty() && !toolbarLocked
                val targets = remember(languageView?.options) {
                    languageView?.options.orEmpty().map { SettingsOption(it.value, it.label) }
                }
                val tracks = remember(clip.subtitleTracks) {
                    clip.subtitleTracks.map { track ->
                        SettingsOption(
                            value = track.id,
                            label = track.label.ifBlank { track.language.ifBlank { track.id } },
                            description = if (track.isAuto) "自动生成 / 语音转写" else track.language.takeIf { it.isNotBlank() }
                        )
                    }
                }
                SubtitleOptionsMenu(
                    enabled = (cues.isNotEmpty() || tracks.size > 1) && !toolbarLocked,
                    onExport = if (canDeliver) ({ showExportDialog = true }) else null,
                    onCopy = if (canDeliver) ({ deliver = VideoOpening(VideoOpenMode.COPY) }) else null,
                    onShare = if (canDeliver) ({ deliver = videoOpening.copy(mode = VideoOpenMode.SHARE) }) else null,
                    target = SubtitlePicker(
                        options = targets,
                        selected = effectiveTargetLang,
                        enabled = languageView != null && cues.isNotEmpty() && !busyTranslating,
                        onSelect = onSelectTargetLanguage
                    ),
                    tracks = if (tracks.size > 1) {
                        SubtitlePicker(tracks, clip.selectedSubtitleId, !toolbarLocked) { trackId ->
                            if (trackId != clip.selectedSubtitleId) {
                                selection.clear()
                                onSelectTrack(trackId)
                            }
                        }
                    } else null
                )
            }
        },
        afterSearch = {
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
                            painter = painterResource(R.drawable.ms_close),
                            contentDescription = null,
                            modifier = Modifier.size(16.dp)
                        )
                    }
                }
            }
        },
        empty = {
            if (access.offerRecognition && asrRecovery != null) {
                var deleting by remember(clip.clipKey, asrRecovery) { mutableStateOf(false) }
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                ) {
                    Text(
                        text = if (asrRecovery.completed > 0) "转写未完成 · 已保存 ${asrRecovery.completed} 个片段"
                            else "转写中断 · 上次请求结果未知",
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.textPrimary,
                        modifier = Modifier.testTag("subtitle_asr_recovery")
                    )
                    if (asrSetup != null) AsrSetupPrompt(asrSetup, onOpenAsrSettings)
                    Row(horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)) {
                        if (asrSetup == null) BiliSecondaryButton(
                            text = "继续转写",
                            onClick = { onStartSubtitleTask(SubtitleTaskKind.ASR) },
                            modifier = Modifier.testTag("subtitle_asr_resume")
                        )
                        BiliDangerButton(
                            text = "删除进度",
                            onClick = { deleting = true },
                            modifier = Modifier.testTag("subtitle_asr_discard")
                        )
                    }
                }
                if (deleting) BiliConfirmDialog(
                    title = "删除当前分 P 的转写进度？",
                    message = "已保存的转写片段将被清除，下次需要重新转写。",
                    confirmLabel = "删除进度",
                    destructive = true,
                    onConfirm = {
                        deleting = false
                        onDiscardRecovery(clip.clipKey, asrRecovery)
                    },
                    onDismiss = { deleting = false },
                    confirmModifier = Modifier.testTag("confirm_asr_discard")
                )
            } else if (access.offerRecognition && asrSetup != null) {
                AsrSetupPrompt(asrSetup, onOpenAsrSettings)
            } else {
                SubtitleAccessEmpty(
                    access = access,
                    canStartRecognition = subtitleError == null,
                    onRetrySubtitles = onRetrySubtitles,
                    onStartRecognition = { onStartSubtitleTask(SubtitleTaskKind.ASR) }
                )
            }
        },
        selectionActions = {
            SubtitleSelectionActions(
                clipKey = clip.clipKey,
                selection = selection,
                cues = currentCues,
                endTime = SubtitleCue::to,
                highlighted = highlighted.keys,
                read = { draft ->
                    SpeechButton(speech, "subtitles", if (showingTranslation) "朗读选中译文" else "朗读选中字幕") {
                        draft.cueIndices.mapNotNull { currentCues.getOrNull(it)?.content }.joinToString("\n")
                    }
                },
                onToggleHighlight = { draft ->
                    val (updated, added) = toggleSubtitleHighlights(
                        existing = highlights,
                        matchedByIndex = highlighted,
                        nowMillis = System.currentTimeMillis(),
                        selectedIndices = draft.cueIndices,
                        cues = currentCues
                    )
                    if (updated != highlights) haptic.performToggleFeedback(added)
                    onSaveHighlights(updated)
                    actionNotice = if (added) "已高亮选中字幕" else "已取消选中字幕高亮"
                },
                onQuoteToChat = onQuoteToChat,
                onCopySubtitle = { draft ->
                    copyAndNotify("BiliScript 字幕", draft.text, "已复制 ${draft.cueIndices.size} 条字幕")
                },
                onCopyTimestampUrl = { draft ->
                    val url = buildTimestampedBilibiliUrl(clip, currentCues[draft.cueIndices.first()].from)
                    copyAndNotify("BiliScript 时间戳链接", url, "已复制带时间戳 B 站链接")
                },
                quoteCard = { draft ->
                    val card = remember(clip.title, clip.author, palette, isDark, draft.cueIndices, currentCues) {
                        buildQuoteCard(clip.title, clip.author, palette, isDark, draft.cueIndices, currentCues, SubtitleCue::to)
                    }
                    card?.let { { quoteCard = it } }
                }
            )
        }
    )
}

@Composable
private fun AndroidSubtitleExport(
    exporter: SubtitleExporter,
    clip: VideoClip,
    cues: List<SubtitleCue>,
    language: String?,
    defaultFormat: SubtitleExportFormat,
    formats: List<Choice>,
    onDismiss: () -> Unit,
    onExportMessage: (String) -> Unit
) {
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

    SubtitleExportDialog(
        formats = formats.map { BiliSegmentOption(SubtitleExportFormat.fromWire(it.value), it.label) },
        selected = selectedFormat,
        onSelect = { selectedFormat = it },
        fileName = payload?.fileName,
        ready = payload != null,
        busy = busy,
        error = dialogNotice,
        onDismiss = onDismiss,
        onShare = {
            payload?.let { file ->
                export(null) {
                    ArtifactExporter.shareStream(
                        context, file.fileName, file.mimeType,
                        chooserTitle = "分享字幕文件", write = file.writeTo
                    )
                }
            }
        },
        onDownload = {
            payload?.let { file ->
                export("已存入下载目录：Downloads/BiliScript/${file.fileName}") {
                    ArtifactExporter.saveToDownloads(context, file.fileName, file.mimeType, file.writeTo)
                }
            }
        },
        onSaveAs = {
            payload?.let { file ->
                pendingDocument = file
                ArtifactExporter.launchSafCreateDocument(
                    launcher = safLauncher,
                    fileName = file.fileName,
                    mimeType = file.mimeType
                ).onFailure { error ->
                    pendingDocument = null
                    dialogNotice = error.message?.takeIf { it.isNotBlank() }
                        ?: "当前环境无法打开系统文件选择器，请稍后重试。"
                }
            }
        }
    )
}

@Composable
private fun AndroidQuoteCard(
    clip: VideoClip,
    card: SelectedQuoteCard,
    includeDateInFilename: Boolean,
    onDismiss: () -> Unit,
    onExportMessage: (String) -> Unit
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val spec = card.spec
    var preview by remember(spec) { mutableStateOf<ImageBitmap?>(null) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val fileName = remember(clip, card.startSec, includeDateInFilename) {
        QuoteCardRenderer.buildFileName(clip, card.startSec, includeDateInFilename)
    }

    LaunchedEffect(spec) {
        try {
            preview = withContext(Dispatchers.Default) { QuoteCardRenderer.renderBitmap(spec).asImageBitmap() }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            error = "无法生成金句卡，请缩短选段后重试。"
        }
    }

    fun export(success: String?, failure: String, action: suspend () -> Result<*>) {
        if (busy) return
        scope.launch {
            busy = true
            try {
                action().onSuccess {
                    success?.let(onExportMessage)
                    onDismiss()
                }.onFailure { error = it.message?.takeIf(String::isNotBlank) ?: failure }
            } finally {
                busy = false
            }
        }
    }

    val safLauncher = rememberLauncherForActivityResult(ArtifactExporter.CreateDocumentWithMimeContract) { uri ->
        if (uri == null) return@rememberLauncherForActivityResult
        export("已保存金句卡：$fileName", "保存金句卡失败。") {
            ArtifactExporter.writeToSafUri(context, uri) { QuoteCardRenderer.renderPngBytes(spec) }
        }
    }
    QuoteCardPreviewDialog(
        preview = preview,
        busy = busy,
        error = error,
        onShare = {
            export(null, "无法调起系统分享。") {
                ArtifactExporter.shareTempFile(
                    context = context,
                    fileName = fileName,
                    mimeType = "image/png",
                    chooserTitle = "分享金句卡",
                    bytesProvider = { QuoteCardRenderer.renderPngBytes(spec) }
                )
            }
        },
        onSaveGallery = {
            export("已存入系统相册：Pictures/BiliScript", "存入系统相册失败。") {
                ArtifactExporter.saveToPictures(context, fileName, "image/png") {
                    QuoteCardRenderer.renderPngBytes(spec)
                }
            }
        },
        onSaveAs = {
            ArtifactExporter.launchSafCreateDocument(safLauncher, fileName, "image/png").onFailure {
                error = it.message?.takeIf(String::isNotBlank) ?: "当前环境无法打开系统文件选择器，请稍后重试。"
            }
        },
        onDismiss = onDismiss
    )
}
