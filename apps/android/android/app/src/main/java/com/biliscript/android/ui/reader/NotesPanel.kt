package com.biliscript.android.ui.reader

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Launch
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.DeleteOutline
import androidx.compose.material.icons.outlined.Download
import androidx.compose.material.icons.outlined.SaveAs
import androidx.compose.material.icons.outlined.Share
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.biliscript.android.export.ArtifactExporter
import com.biliscript.android.export.NoteTemplateRenderer
import com.biliscript.android.export.ObsidianUriResult
import com.biliscript.android.export.RenderedNoteExport
import com.biliscript.android.model.HighlightItem
import com.biliscript.android.model.MobileSettings
import com.biliscript.android.model.OverviewAnalysisModel
import com.biliscript.android.model.SubtitleCue
import com.biliscript.android.model.VideoClip
import com.biliscript.android.ui.markdown.MarkdownView
import com.biliscript.android.ui.markdown.isSafeMarkdownUrl
import com.biliscript.android.ui.theme.BiliLazyColumn
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.BiliSecondaryButton
import com.biliscript.android.ui.theme.BiliSectionHeader
import com.biliscript.android.ui.theme.BiliSegmentOption
import com.biliscript.android.ui.theme.BiliSegmentedControl
import com.biliscript.android.ui.theme.BiliStatusDot
import com.biliscript.android.ui.theme.BiliStatusTone
import com.biliscript.android.ui.theme.BiliSurfaceCard
import com.biliscript.android.ui.theme.BiliTouchIconButton
import com.biliscript.android.ui.theme.editorialQuoteStyle
import com.biliscript.android.ui.theme.tabularNumberStyle
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.io.File
import kotlin.math.roundToInt

private const val NOTES_MODE_EDIT = "edit"
private const val NOTES_MODE_PREVIEW = "preview"
private const val MARKDOWN_MIME_TYPE = "text/markdown"

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun NotesPanel(
    noteDraft: String,
    onNoteDraftChange: (String) -> Unit,
    saving: Boolean,
    savedNotice: String?,
    highlights: List<HighlightItem>,
    onSaveNow: () -> Unit,
    onDeleteHighlight: (String) -> Unit,
    onJumpToBilibili: (Double) -> Unit,
    onRequestFullSheet: () -> Unit,
    modifier: Modifier = Modifier,
    clip: VideoClip? = null,
    overview: OverviewAnalysisModel? = null,
    cues: List<SubtitleCue> = clip?.subtitleBody.orEmpty(),
    secondaryCues: List<SubtitleCue> = emptyList(),
    settings: MobileSettings = MobileSettings(),
    onFlushDraft: (() -> Unit)? = null,
    obsidianInstalledOverride: Boolean? = null,
    onCopyMarkdownOverride: ((String) -> Unit)? = null,
    onShareExportOverride: ((Intent, File, String) -> Unit)? = null,
    onSaveToDownloadsOverride: ((String, String) -> Result<String>)? = null,
    onOpenObsidianOverride: ((ObsidianUriResult, String) -> Unit)? = null,
    topOverlayPadding: Dp = 0.dp,
    listState: LazyListState = rememberLazyListState()
) {
    val colors = BiliScriptTheme.colors
    val palette = BiliScriptTheme.palette
    val fontSizeScale = (BiliScriptTheme.fontScale * 100f).roundToInt()
    val context = LocalContext.current
    val haptic = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()

    var editorMode by rememberSaveable { mutableStateOf(NOTES_MODE_EDIT) }
    var exportFeedback by remember { mutableStateOf<Pair<String, BiliStatusTone>?>(null) }
    var exportingAction by remember { mutableStateOf<String?>(null) }
    val exporting = exportingAction != null
    var pendingSafMarkdown by remember { mutableStateOf<String?>(null) }

    val latestFlush by rememberUpdatedState(onFlushDraft)
    DisposableEffect(Unit) {
        onDispose {
            latestFlush?.invoke()
        }
    }

    LaunchedEffect(exportFeedback) {
        if (exportFeedback != null) {
            delay(2800L)
            exportFeedback = null
        }
    }

    val isObsidianAvailable = remember(context, obsidianInstalledOverride) {
        obsidianInstalledOverride ?: NoteTemplateRenderer.isObsidianInstalled(context)
    }

    fun buildRenderedExport(): RenderedNoteExport {
        val effectiveClip = clip ?: VideoClip(
            clipKey = "draft",
            title = "视频笔记",
            subtitleBody = cues
        )
        return NoteTemplateRenderer.renderVideoNote(
            clip = effectiveClip,
            overview = overview,
            noteDraft = noteDraft,
            highlights = highlights,
            cues = cues,
            secondaryCues = secondaryCues,
            settings = settings
        )
    }

    fun copyToClipboard(label: String, text: String) {
        if (onCopyMarkdownOverride != null) {
            onCopyMarkdownOverride(text)
            return
        }
        val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
        clipboard?.setPrimaryClip(ClipData.newPlainText(label, text))
    }

    val createDocumentLauncher = rememberLauncherForActivityResult(
        contract = ArtifactExporter.CreateDocumentWithMimeContract
    ) { uri: Uri? ->
        val markdown = pendingSafMarkdown
        pendingSafMarkdown = null
        if (uri == null || markdown == null) return@rememberLauncherForActivityResult
        scope.launch {
            exportingAction = "save_as"
            val result = ArtifactExporter.writeToSafUri(context, uri) {
                markdown.toByteArray(Charsets.UTF_8)
            }
            exportFeedback = result.fold(
                onSuccess = { "已另存为 Markdown 文件" to BiliStatusTone.SUCCESS },
                onFailure = { err ->
                    (err.message?.takeIf { it.isNotBlank() } ?: "另存为失败，请重试。") to BiliStatusTone.DANGER
                }
            )
            exportingAction = null
        }
    }

    val sectionHeader = Modifier.padding(top = BiliScriptSpacing.section - BiliScriptSpacing.item)
    BiliLazyColumn(
        state = listState,
        modifier = modifier
            .fillMaxSize()
            .testTag("reader_notes_panel"),
        contentPadding = PaddingValues(
            start = BiliScriptTheme.pageGutter,
            end = BiliScriptTheme.pageGutter,
            top = topOverlayPadding + BiliScriptSpacing.group,
            bottom = BiliScriptSpacing.group
        ),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
    ) {
        if (exportFeedback != null) {
            item(key = "notes_export_feedback") {
                val (message, tone) = exportFeedback!!
                val bg = when (tone) {
                    BiliStatusTone.DANGER -> colors.dangerSoft
                    BiliStatusTone.WARN -> colors.warnSoft
                    else -> colors.accentSoft
                }
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(BiliScriptRadius.md))
                        .background(bg)
                        .padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.related)
                        .testTag("reader_notes_export_feedback")
                ) {
                    BiliStatusDot(label = message, tone = tone)
                }
            }
        }

        item(key = "notes_header_and_mode") {
            Column(verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)) {
                BiliSectionHeader(
                    title = "笔记草稿",
                    trailing = {
                        val (label, tone) = when {
                            saving -> "保存中" to BiliStatusTone.ACCENT
                            !savedNotice.isNullOrBlank() -> savedNotice to BiliStatusTone.SUCCESS
                            else -> "自动保存" to BiliStatusTone.NEUTRAL
                        }
                        BiliStatusDot(label = label, tone = tone)
                    }
                )
                BiliSegmentedControl(
                    options = listOf(
                        BiliSegmentOption(NOTES_MODE_EDIT, "编辑"),
                        BiliSegmentOption(NOTES_MODE_PREVIEW, "预览")
                    ),
                    selected = editorMode,
                    onSelect = { editorMode = it },
                    backdropColor = colors.canvas,
                    modifier = Modifier.testTag("reader_notes_mode_toggle")
                )
            }
        }

        if (editorMode == NOTES_MODE_EDIT) {
            item(key = "notes_editor") {
                BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                    BasicTextField(
                        value = noteDraft,
                        onValueChange = onNoteDraftChange,
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 160.dp)
                            .onFocusChanged { state ->
                                if (state.isFocused) onRequestFullSheet()
                            }
                            .testTag("reader_notes_input"),
                        minLines = 6,
                        textStyle = MaterialTheme.typography.bodyLarge.copy(color = colors.textPrimary),
                        cursorBrush = SolidColor(colors.accent),
                        decorationBox = { innerTextField ->
                            Box(modifier = Modifier.fillMaxWidth()) {
                                if (noteDraft.isEmpty()) {
                                    Text(
                                        text = "记录视频要点与思考（支持 Markdown 与公式）...",
                                        style = MaterialTheme.typography.bodyMedium,
                                        color = colors.textFaint
                                    )
                                }
                                innerTextField()
                            }
                        }
                    )
                    Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
                    HorizontalDivider(color = colors.divider, thickness = 0.5.dp)
                    Spacer(modifier = Modifier.height(BiliScriptSpacing.related))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.End
                    ) {
                        BiliSecondaryButton(
                            text = "保存笔记",
                            onClick = onSaveNow,
                            busy = saving,
                            modifier = Modifier.testTag("reader_notes_save_button")
                        )
                    }
                }
            }
        } else {
            if (noteDraft.isBlank()) {
                item(key = "notes_preview_empty") {
                    BiliSurfaceCard(
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("reader_notes_preview")
                    ) {
                        Text(
                            text = "暂无笔记内容，切换到「编辑」开始记录。",
                            style = MaterialTheme.typography.bodyMedium,
                            color = colors.textSecondary
                        )
                    }
                }
            } else {
                item(key = "notes_preview_content") {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("reader_notes_preview")
                    ) {
                        MarkdownView(
                            markdown = noteDraft,
                            videoTitle = clip?.title.orEmpty(),
                            onJumpToTime = onJumpToBilibili,
                            onOpenUrl = { url ->
                                val trimmed = url.trim()
                                if (isSafeMarkdownUrl(trimmed)) {
                                    runCatching {
                                        ArtifactExporter.launchIntentSafely(context, Intent(Intent.ACTION_VIEW, Uri.parse(trimmed)))
                                    }
                                }
                            },
                            selectable = true,
                            modifier = Modifier.fillMaxWidth()
                        )
                    }
                }
            }
        }

        item(key = "notes_export_section") {
            Column(
                modifier = sectionHeader
                    .fillMaxWidth()
                    .testTag("reader_notes_export_bar"),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
            ) {
                BiliSectionHeader(title = "导出笔记")
                FlowRow(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related),
                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                ) {
                    NotesExportActionChip(
                        label = "复制",
                        icon = Icons.Outlined.ContentCopy,
                        busy = exporting,
                        onClick = {
                            onSaveNow()
                            val rendered = buildRenderedExport()
                            copyToClipboard(rendered.fileName, rendered.markdown)
                            exportFeedback = "已复制 Markdown 笔记" to BiliStatusTone.SUCCESS
                        },
                        modifier = Modifier.testTag("reader_notes_export_copy")
                    )
                    NotesExportActionChip(
                        label = "分享",
                        icon = Icons.Outlined.Share,
                        busy = exporting,
                        showSpinner = exportingAction == "share",
                        onClick = {
                            onSaveNow()
                            val rendered = buildRenderedExport()
                            scope.launch {
                                exportingAction = "share"
                                val result = ArtifactExporter.shareTempFile(
                                    context = context,
                                    fileName = rendered.fileName,
                                    mimeType = MARKDOWN_MIME_TYPE,
                                    chooserTitle = "分享 Markdown 笔记",
                                    bytesProvider = { rendered.markdown.toByteArray(Charsets.UTF_8) },
                                    onDispatchIntent = onShareExportOverride?.let { override ->
                                        { file, intent -> override(intent, file, rendered.markdown) }
                                    }
                                )
                                exportFeedback = result.fold(
                                    onSuccess = { "已打开系统分享" to BiliStatusTone.SUCCESS },
                                    onFailure = { err ->
                                        (err.message?.takeIf { it.isNotBlank() } ?: "分享失败，请重试。") to BiliStatusTone.DANGER
                                    }
                                )
                                exportingAction = null
                            }
                        },
                        modifier = Modifier.testTag("reader_notes_export_share")
                    )
                    NotesExportActionChip(
                        label = "存入下载",
                        icon = Icons.Outlined.Download,
                        busy = exporting,
                        showSpinner = exportingAction == "downloads",
                        onClick = {
                            onSaveNow()
                            val rendered = buildRenderedExport()
                            scope.launch {
                                exportingAction = "downloads"
                                val result = if (onSaveToDownloadsOverride != null) {
                                    onSaveToDownloadsOverride(rendered.fileName, rendered.markdown)
                                } else {
                                    ArtifactExporter.saveToDownloads(
                                        context = context,
                                        fileName = rendered.fileName,
                                        mimeType = MARKDOWN_MIME_TYPE,
                                        bytesProvider = { rendered.markdown.toByteArray(Charsets.UTF_8) }
                                    ).map { "已存入 下载/BiliScript/${rendered.fileName}" }
                                }
                                exportFeedback = result.fold(
                                    onSuccess = { msg -> msg to BiliStatusTone.SUCCESS },
                                    onFailure = { err ->
                                        (err.message?.takeIf { it.isNotBlank() } ?: "存入下载失败，请重试。") to BiliStatusTone.DANGER
                                    }
                                )
                                exportingAction = null
                            }
                        },
                        modifier = Modifier.testTag("reader_notes_export_downloads")
                    )
                    NotesExportActionChip(
                        label = "另存为",
                        icon = Icons.Outlined.SaveAs,
                        busy = exporting,
                        showSpinner = exportingAction == "save_as",
                        onClick = {
                            onSaveNow()
                            val rendered = buildRenderedExport()
                            pendingSafMarkdown = rendered.markdown
                            ArtifactExporter.launchSafCreateDocument(
                                launcher = createDocumentLauncher,
                                fileName = rendered.fileName,
                                mimeType = MARKDOWN_MIME_TYPE
                            ).onFailure { err ->
                                pendingSafMarkdown = null
                                exportFeedback = (err.message ?: "当前环境无法打开系统文件选择器") to BiliStatusTone.DANGER
                            }
                        },
                        modifier = Modifier.testTag("reader_notes_export_save_as")
                    )
                    if (isObsidianAvailable) {
                        NotesExportActionChip(
                            label = "Obsidian",
                            icon = Icons.AutoMirrored.Outlined.Launch,
                            busy = exporting,
                            accent = true,
                            onClick = {
                                onSaveNow()
                                val rendered = buildRenderedExport()
                                val uriResult = NoteTemplateRenderer.buildObsidianUri(
                                    vault = settings.obsidianVaultName,
                                    folder = settings.obsidianFolder,
                                    fileName = rendered.fileName,
                                    content = rendered.markdown
                                )
                                if (uriResult.usedClipboardFallback) {
                                    copyToClipboard(rendered.fileName, rendered.markdown)
                                }
                                if (onOpenObsidianOverride != null) {
                                    onOpenObsidianOverride(uriResult, rendered.markdown)
                                    exportFeedback = if (uriResult.usedClipboardFallback) {
                                        "笔记较长，已复制全文并打开 Obsidian" to BiliStatusTone.ACCENT
                                    } else {
                                        "正在打开 Obsidian" to BiliStatusTone.SUCCESS
                                    }
                                } else {
                                    val launchResult = runCatching {
                                        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(uriResult.uri))
                                        ArtifactExporter.launchIntentSafely(context, intent)
                                    }
                                    exportFeedback = launchResult.fold(
                                        onSuccess = {
                                            if (uriResult.usedClipboardFallback) {
                                                "笔记较长，已复制全文并打开 Obsidian" to BiliStatusTone.ACCENT
                                            } else {
                                                "正在打开 Obsidian" to BiliStatusTone.SUCCESS
                                            }
                                        },
                                        onFailure = {
                                            "无法唤起 Obsidian，请确认应用已安装。" to BiliStatusTone.DANGER
                                        }
                                    )
                                }
                            },
                            modifier = Modifier.testTag("reader_notes_export_obsidian")
                        )
                    }
                }
            }
        }

        item(key = "highlights_header") {
            BiliSectionHeader(
                title = "高亮摘录",
                modifier = sectionHeader,
                trailing = if (highlights.isNotEmpty()) {
                    {
                        Text(
                            text = "${highlights.size}",
                            style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                            color = colors.textFaint
                        )
                    }
                } else {
                    null
                }
            )
        }

        if (highlights.isEmpty()) {
            item(key = "highlights_empty") {
                BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                    Text(
                        text = "暂无高亮摘录。",
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.textSecondary
                    )
                }
            }
        } else {
            items(
                items = highlights,
                key = { it.id.ifBlank { "${it.createdAt}_${it.text.hashCode()}" } }
            ) { highlight ->
                BiliSurfaceCard(
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("reader_notes_highlight_${highlight.id}"),
                    contentPadding = PaddingValues(
                        start = BiliScriptSpacing.item,
                        end = BiliScriptSpacing.detail,
                        top = BiliScriptSpacing.related,
                        bottom = BiliScriptSpacing.related
                    )
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                    ) {
                        if (highlight.from != null) {
                            OverviewTimestampPill(
                                seconds = highlight.from,
                                onClick = {
                                    haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                    onJumpToBilibili(highlight.from)
                                },
                                modifier = Modifier.testTag("reader_notes_highlight_jump_${highlight.id}")
                            )
                        }
                        Text(
                            text = if (highlight.source == "overview") "概览金句" else "字幕摘录",
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.textFaint,
                            modifier = Modifier.weight(1f)
                        )
                        BiliTouchIconButton(
                            onClick = { onDeleteHighlight(highlight.id) },
                            contentDescription = "删除摘录",
                            tint = colors.textSecondary,
                            modifier = Modifier.testTag("reader_notes_highlight_delete_${highlight.id}")
                        ) {
                            Icon(
                                imageVector = Icons.Outlined.DeleteOutline,
                                contentDescription = null,
                                modifier = Modifier.size(18.dp)
                            )
                        }
                    }
                    Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
                    RichMediaInlineTextBlock(
                        text = highlight.text,
                        style = if (highlight.source == "overview") {
                            editorialQuoteStyle(palette, fontSizeScale)
                        } else {
                            MaterialTheme.typography.bodyMedium
                        },
                        color = colors.textPrimary,
                        modifier = Modifier.padding(end = BiliScriptSpacing.related, bottom = BiliScriptSpacing.detail)
                    )
                }
            }
        }
    }
}

@Composable
private fun NotesExportActionChip(
    label: String,
    icon: ImageVector,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    busy: Boolean = false,
    showSpinner: Boolean = false,
    accent: Boolean = false
) {
    val colors = BiliScriptTheme.colors
    val interactive = enabled && !busy
    val trueDisabled = !enabled && !busy
    val bgColor = when {
        trueDisabled -> colors.surface3
        accent -> colors.accentSoft
        else -> colors.card
    }
    val contentColor = when {
        trueDisabled -> colors.textFaint
        accent -> colors.tintedAccentText
        else -> colors.textPrimary
    }
    val border = if (!trueDisabled && !accent) BorderStroke(0.5.dp, colors.border) else null

    Box(
        contentAlignment = Alignment.Center,
        modifier = modifier
            .heightIn(min = BiliScriptTouchMin)
            .clip(CircleShape)
            .clickable(enabled = interactive, role = Role.Button, onClick = onClick)
            .semantics {
                contentDescription = label
                if (busy) stateDescription = "处理中"
            }
    ) {
        Surface(
            shape = CircleShape,
            color = bgColor,
            border = border,
            tonalElevation = 0.dp,
            shadowElevation = 0.dp
        ) {
            Row(
                modifier = Modifier
                    .height(36.dp)
                    .padding(horizontal = BiliScriptSpacing.item),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
            ) {
                if (busy && showSpinner) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(14.dp),
                        strokeWidth = 2.dp,
                        color = contentColor
                    )
                } else {
                    Icon(
                        imageVector = icon,
                        contentDescription = null,
                        tint = contentColor,
                        modifier = Modifier.size(16.dp)
                    )
                }
                Text(
                    text = label,
                    style = MaterialTheme.typography.labelLarge.copy(
                        fontWeight = if (accent) FontWeight.Medium else FontWeight.Normal
                    ),
                    color = contentColor,
                    maxLines = 1
                )
            }
        }
    }
}
