package com.biliscript.android.ui.reader

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Launch
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.Download
import androidx.compose.material.icons.rounded.SaveAs
import androidx.compose.material.icons.rounded.Share
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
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
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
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
import com.biliscript.android.ui.richmedia.RichMediaBlockCard
import com.biliscript.android.ui.richmedia.RichMediaSegment
import com.biliscript.android.ui.richmedia.splitRichMediaSegments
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
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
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
    onOpenObsidianOverride: ((ObsidianUriResult, String) -> Unit)? = null
) {
    val colors = BiliScriptTheme.colors
    val palette = BiliScriptTheme.palette
    val fontSizeScale = (BiliScriptTheme.fontScale * 100f).roundToInt()
    val context = LocalContext.current
    val haptic = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()

    var editorMode by rememberSaveable { mutableStateOf(NOTES_MODE_EDIT) }
    var exportFeedback by remember { mutableStateOf<Pair<String, BiliStatusTone>?>(null) }
    var exporting by remember { mutableStateOf(false) }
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
        contract = ActivityResultContracts.CreateDocument(MARKDOWN_MIME_TYPE)
    ) { uri: Uri? ->
        val markdown = pendingSafMarkdown
        pendingSafMarkdown = null
        if (uri == null || markdown == null) return@rememberLauncherForActivityResult
        scope.launch {
            exporting = true
            val result = withContext(Dispatchers.IO) {
                ArtifactExporter.writeToSafUri(context, uri, markdown)
            }
            exportFeedback = result.fold(
                onSuccess = { "已另存为 Markdown 文件" to BiliStatusTone.SUCCESS },
                onFailure = { err ->
                    (err.message?.takeIf { it.isNotBlank() } ?: "另存为失败，请重试。") to BiliStatusTone.DANGER
                }
            )
            exporting = false
        }
    }

    val previewSegments = remember(noteDraft, editorMode) {
        if (editorMode == NOTES_MODE_PREVIEW && noteDraft.isNotBlank()) {
            splitRichMediaSegments(noteDraft, isStreaming = false)
        } else {
            emptyList()
        }
    }

    LazyColumn(
        modifier = modifier
            .fillMaxSize()
            .testTag("reader_notes_panel"),
        contentPadding = PaddingValues(BiliScriptSpacing.lg),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.md)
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
                        .padding(horizontal = BiliScriptSpacing.md, vertical = BiliScriptSpacing.sm)
                        .testTag("reader_notes_export_feedback")
                ) {
                    BiliStatusDot(label = message, tone = tone)
                }
            }
        }

        item(key = "notes_header_and_mode") {
            Column(verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)) {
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
                    modifier = Modifier.testTag("reader_notes_mode_toggle")
                )
            }
        }

        if (editorMode == NOTES_MODE_EDIT) {
            item(key = "notes_editor") {
                BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                    OutlinedTextField(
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
                        textStyle = MaterialTheme.typography.bodyMedium.copy(color = colors.textPrimary),
                        placeholder = {
                            Text(
                                text = "记录视频要点与思考（支持 Markdown 与公式）...",
                                style = MaterialTheme.typography.bodyMedium,
                                color = colors.textFaint
                            )
                        },
                        shape = RoundedCornerShape(BiliScriptRadius.md),
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedContainerColor = colors.surface2,
                            unfocusedContainerColor = colors.surface2,
                            focusedBorderColor = colors.accent,
                            unfocusedBorderColor = colors.border,
                            cursorColor = colors.accent
                        )
                    )
                    Spacer(modifier = Modifier.height(BiliScriptSpacing.sm))
                    BiliSecondaryButton(
                        text = "保存笔记",
                        onClick = onSaveNow,
                        busy = saving,
                        modifier = Modifier.testTag("reader_notes_save_button")
                    )
                }
            }
        } else {
            if (previewSegments.isEmpty()) {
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
                itemsIndexed(
                    items = previewSegments,
                    key = { index, _ -> "notes_preview_seg_$index" }
                ) { index, segment ->
                    when (segment) {
                        is RichMediaSegment.Text -> {
                            BiliSurfaceCard(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .testTag(if (index == 0) "reader_notes_preview" else "reader_notes_preview_$index")
                            ) {
                                MarkdownPreviewTextSegment(
                                    markdown = segment.content,
                                    fontSizeScale = fontSizeScale
                                )
                            }
                        }
                        is RichMediaSegment.Block -> {
                            RichMediaBlockCard(
                                spec = segment.spec,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .testTag("reader_notes_preview_block_$index")
                            )
                        }
                    }
                }
            }
        }

        item(key = "notes_export_section") {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("reader_notes_export_bar"),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)
            ) {
                BiliSectionHeader(title = "导出笔记")
                FlowRow(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm),
                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)
                ) {
                    NotesExportActionChip(
                        label = "复制",
                        icon = Icons.Rounded.ContentCopy,
                        enabled = !exporting,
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
                        icon = Icons.Rounded.Share,
                        enabled = !exporting,
                        onClick = {
                            onSaveNow()
                            val rendered = buildRenderedExport()
                            scope.launch {
                                exporting = true
                                val result = runCatching {
                                    val tempFile = withContext(Dispatchers.IO) {
                                        ArtifactExporter.writeTempExportFile(
                                            context = context,
                                            fileName = rendered.fileName,
                                            text = rendered.markdown
                                        )
                                    }
                                    val shareIntent = ArtifactExporter.createShareIntent(
                                        context = context,
                                        file = tempFile,
                                        mimeType = MARKDOWN_MIME_TYPE,
                                        chooserTitle = "分享 Markdown 笔记"
                                    )
                                    if (onShareExportOverride != null) {
                                        onShareExportOverride(shareIntent, tempFile, rendered.markdown)
                                    } else {
                                        launchIntentSafely(context, shareIntent)
                                    }
                                }
                                exportFeedback = result.fold(
                                    onSuccess = { "已打开系统分享" to BiliStatusTone.SUCCESS },
                                    onFailure = { err ->
                                        (err.message?.takeIf { it.isNotBlank() } ?: "分享失败，请重试。") to BiliStatusTone.DANGER
                                    }
                                )
                                exporting = false
                            }
                        },
                        modifier = Modifier.testTag("reader_notes_export_share")
                    )
                    NotesExportActionChip(
                        label = "存入下载",
                        icon = Icons.Rounded.Download,
                        enabled = !exporting,
                        onClick = {
                            onSaveNow()
                            val rendered = buildRenderedExport()
                            scope.launch {
                                exporting = true
                                val result = if (onSaveToDownloadsOverride != null) {
                                    onSaveToDownloadsOverride(rendered.fileName, rendered.markdown)
                                } else {
                                    withContext(Dispatchers.IO) {
                                        ArtifactExporter.saveToDownloads(
                                            context = context,
                                            fileName = rendered.fileName,
                                            mimeType = MARKDOWN_MIME_TYPE,
                                            bytes = rendered.markdown.toByteArray(Charsets.UTF_8)
                                        ).map { "已存入 下载/BiliScript/${rendered.fileName}" }
                                    }
                                }
                                exportFeedback = result.fold(
                                    onSuccess = { msg -> msg to BiliStatusTone.SUCCESS },
                                    onFailure = { err ->
                                        (err.message?.takeIf { it.isNotBlank() } ?: "存入下载失败，请重试。") to BiliStatusTone.DANGER
                                    }
                                )
                                exporting = false
                            }
                        },
                        modifier = Modifier.testTag("reader_notes_export_downloads")
                    )
                    NotesExportActionChip(
                        label = "另存为",
                        icon = Icons.Rounded.SaveAs,
                        enabled = !exporting,
                        onClick = {
                            onSaveNow()
                            val rendered = buildRenderedExport()
                            pendingSafMarkdown = rendered.markdown
                            runCatching {
                                createDocumentLauncher.launch(rendered.fileName)
                            }.onFailure {
                                pendingSafMarkdown = null
                                exportFeedback = "当前环境无法打开系统文件选择器" to BiliStatusTone.DANGER
                            }
                        },
                        modifier = Modifier.testTag("reader_notes_export_save_as")
                    )
                    if (isObsidianAvailable) {
                        NotesExportActionChip(
                            label = "Obsidian",
                            icon = Icons.AutoMirrored.Rounded.Launch,
                            enabled = !exporting,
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
                                        launchIntentSafely(context, intent)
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
                        start = BiliScriptSpacing.md,
                        end = BiliScriptSpacing.xs,
                        top = BiliScriptSpacing.sm,
                        bottom = BiliScriptSpacing.sm
                    )
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)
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
                                imageVector = Icons.Rounded.DeleteOutline,
                                contentDescription = null,
                                modifier = Modifier.size(18.dp)
                            )
                        }
                    }
                    Spacer(modifier = Modifier.height(BiliScriptSpacing.xs))
                    RichMediaInlineTextBlock(
                        text = highlight.text,
                        style = if (highlight.source == "overview") {
                            editorialQuoteStyle(palette, fontSizeScale)
                        } else {
                            MaterialTheme.typography.bodyMedium
                        },
                        color = colors.textPrimary,
                        modifier = Modifier.padding(end = BiliScriptSpacing.sm, bottom = BiliScriptSpacing.xs)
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
    accent: Boolean = false
) {
    val colors = BiliScriptTheme.colors
    val shape = RoundedCornerShape(BiliScriptRadius.md)
    val bgColor = when {
        !enabled -> colors.surface3
        accent -> colors.accentSoft
        else -> colors.surface2
    }
    val contentColor = when {
        !enabled -> colors.textFaint
        accent -> colors.accent
        else -> colors.textPrimary
    }
    val border = when {
        !enabled -> null
        accent -> BorderStroke(1.dp, colors.accent.copy(alpha = 0.24f))
        else -> BorderStroke(1.dp, colors.border)
    }

    Surface(
        modifier = modifier
            .heightIn(min = BiliScriptTouchMin)
            .clip(shape)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .semantics { contentDescription = label },
        shape = shape,
        color = bgColor,
        border = border,
        tonalElevation = 0.dp,
        shadowElevation = 0.dp
    ) {
        Row(
            modifier = Modifier.padding(horizontal = BiliScriptSpacing.md),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.xs)
        ) {
            Icon(
                imageVector = icon,
                contentDescription = null,
                tint = contentColor,
                modifier = Modifier.size(16.dp)
            )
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

@Composable
private fun MarkdownPreviewTextSegment(
    markdown: String,
    fontSizeScale: Int
) {
    val colors = BiliScriptTheme.colors
    val palette = BiliScriptTheme.palette
    val lines = remember(markdown) { markdown.replace("\r\n", "\n").split("\n") }

    Column(verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.xs)) {
        lines.forEach { rawLine ->
            val trimmed = rawLine.trim()
            if (trimmed.isEmpty()) {
                Spacer(modifier = Modifier.height(2.dp))
                return@forEach
            }
            when {
                trimmed.startsWith("### ") -> {
                    RichMediaInlineTextBlock(
                        text = trimmed.removePrefix("### ").trim(),
                        style = MaterialTheme.typography.titleSmall,
                        color = colors.textPrimary
                    )
                }
                trimmed.startsWith("## ") -> {
                    RichMediaInlineTextBlock(
                        text = trimmed.removePrefix("## ").trim(),
                        style = MaterialTheme.typography.titleMedium,
                        color = colors.textPrimary
                    )
                }
                trimmed.startsWith("# ") -> {
                    RichMediaInlineTextBlock(
                        text = trimmed.removePrefix("# ").trim(),
                        style = MaterialTheme.typography.titleLarge,
                        color = colors.textPrimary
                    )
                }
                trimmed.startsWith("> ") || trimmed == ">" -> {
                    val quoteBody = trimmed.removePrefix(">").trim()
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(IntrinsicSize.Min),
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)
                    ) {
                        Box(
                            modifier = Modifier
                                .width(3.dp)
                                .fillMaxHeight()
                                .clip(RoundedCornerShape(BiliScriptRadius.xs))
                                .background(colors.accent)
                        )
                        RichMediaInlineTextBlock(
                            text = quoteBody,
                            style = editorialQuoteStyle(palette, fontSizeScale),
                            color = colors.textSecondary,
                            modifier = Modifier.weight(1f)
                        )
                    }
                }
                trimmed.startsWith("- ") || trimmed.startsWith("* ") -> {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.xs)
                    ) {
                        Text(
                            text = "•",
                            style = MaterialTheme.typography.bodyMedium,
                            color = colors.textFaint
                        )
                        RichMediaInlineTextBlock(
                            text = trimmed.drop(2).trim(),
                            style = MaterialTheme.typography.bodyMedium,
                            color = colors.textPrimary,
                            modifier = Modifier.weight(1f)
                        )
                    }
                }
                else -> {
                    RichMediaInlineTextBlock(
                        text = rawLine,
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.textPrimary
                    )
                }
            }
        }
    }
}

private fun launchIntentSafely(context: Context, intent: Intent) {
    val prepared = if (context !is Activity) {
        Intent(intent).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    } else {
        intent
    }
    try {
        context.startActivity(prepared)
    } catch (error: ActivityNotFoundException) {
        throw IllegalStateException("未找到可处理该操作的应用。", error)
    }
}
