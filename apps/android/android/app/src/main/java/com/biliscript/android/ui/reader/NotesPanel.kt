package com.biliscript.android.ui.reader

import android.view.KeyEvent
import com.biliscript.android.ui.navigation.CtrlShortcut

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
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
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.DeleteOutline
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
import com.biliscript.android.export.RenderedNoteExport
import com.biliscript.android.model.HighlightItem
import com.biliscript.android.model.OverviewAnalysisModel
import com.biliscript.android.model.SubtitleCue
import com.biliscript.android.model.VideoClip
import com.biliscript.android.ui.markdown.MarkdownView
import com.biliscript.android.ui.markdown.isSafeMarkdownUrl
import com.biliscript.android.ui.navigation.LocalBottomOverlayPadding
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
    onFlushDraft: (() -> Unit)? = null,
    onCopyMarkdownOverride: ((String) -> Unit)? = null,
    onShareExportOverride: ((Intent, File, String) -> Unit)? = null,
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
    var exporting by remember { mutableStateOf(false) }

    val latestFlush by rememberUpdatedState(onFlushDraft)
    if (!saving) CtrlShortcut(KeyEvent.KEYCODE_S, "保存笔记", onSaveNow)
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
            cues = cues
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
            bottom = LocalBottomOverlayPadding.current + BiliScriptSpacing.group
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
                        showSpinner = exporting,
                        onClick = {
                            onSaveNow()
                            val rendered = buildRenderedExport()
                            scope.launch {
                                exporting = true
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
                                exporting = false
                            }
                        },
                        modifier = Modifier.testTag("reader_notes_export_share")
                    )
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
                            text = if (highlight.source == "overview") "总结摘录" else "字幕摘录",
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
