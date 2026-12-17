package com.biliscript.android.ui.markdown

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.DisableSelection
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.CheckBox
import androidx.compose.material.icons.outlined.CheckBoxOutlineBlank
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.android.ui.richmedia.RichMediaBlockCard
import com.biliscript.android.ui.theme.biliHorizontalScroll
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.BiliStatusDot
import com.biliscript.android.ui.theme.BiliStatusTone
import com.biliscript.android.ui.theme.BiliTouchIconButton
import com.biliscript.android.ui.theme.codeTextStyle
import com.biliscript.android.ui.theme.tabularNumberStyle
import com.biliscript.android.ui.widgets.CardsWidgetCard
import com.biliscript.android.ui.widgets.ClipsWidgetCard
import com.biliscript.android.ui.widgets.NativeWidgetKind
import com.biliscript.android.ui.widgets.QuizWidgetCard
import kotlinx.coroutines.delay

internal const val TAG_MARKDOWN_ROOT = "markdown_view_root"
internal const val TAG_MARKDOWN_CODE_BLOCK = "markdown_code_block"
internal const val TAG_MARKDOWN_CODE_COPY = "markdown_code_copy"
internal const val TAG_MARKDOWN_TABLE = "markdown_table"
internal const val TAG_MARKDOWN_BLOCKQUOTE = "markdown_blockquote"

@Composable
internal fun MarkdownView(
    markdown: String,
    modifier: Modifier = Modifier,
    isStreaming: Boolean = false,
    videoTitle: String = "",
    onJumpToTime: (Double) -> Unit = {},
    onOpenUrl: (String) -> Unit = {},
    selectable: Boolean = false
) {
    val parser = remember(isStreaming) { if (isStreaming) StreamingMarkdownParser() else null }
    val blocks = remember(markdown, parser) {
        parser?.parse(markdown) ?: parseMarkdownBlocks(markdown)
    }
    if (blocks.isEmpty()) return

    val currentJump by rememberUpdatedState(onJumpToTime)
    val currentOpen by rememberUpdatedState(onOpenUrl)
    val jump = remember { { seconds: Double -> currentJump(seconds) } }
    val open = remember { { url: String -> currentOpen(url) } }

    val content: @Composable () -> Unit = {
        MarkdownBlocksColumn(
            blocks = blocks,
            isStreaming = isStreaming,
            videoTitle = videoTitle,
            onJumpToTime = jump,
            onOpenUrl = open,
            mutedTone = false,
            modifier = modifier
                .fillMaxWidth()
                .testTag(TAG_MARKDOWN_ROOT)
        )
    }

    if (selectable) {
        SelectionContainer {
            content()
        }
    } else {
        content()
    }
}

@Composable
private fun MarkdownBlocksColumn(
    blocks: List<MarkdownBlock>,
    isStreaming: Boolean,
    videoTitle: String,
    onJumpToTime: (Double) -> Unit,
    onOpenUrl: (String) -> Unit,
    mutedTone: Boolean,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    val typography = MaterialTheme.typography
    val baseTextColor = if (mutedTone) colors.textSecondary else colors.textPrimary
    val inlineStyle = remember(colors, baseTextColor, typography.bodySmall.fontSize) {
        MarkdownInlineStyle(
            textColor = baseTextColor,
            accentColor = colors.accent,
            timeAccentColor = colors.timeAccent,
            codeTextColor = colors.textPrimary,
            codeBackground = colors.surface2,
            codeFontSize = typography.bodySmall.fontSize
        )
    }

    Column(
        modifier = modifier,
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
    ) {
        blocks.forEach { block ->
            when (block) {
                is MarkdownBlock.Heading -> {
                    val headingStyle = when (block.level) {
                        1 -> typography.headlineMedium
                        2 -> typography.headlineSmall
                        3 -> typography.titleLarge
                        4 -> typography.titleMedium
                        else -> typography.titleSmall
                    }
                    val headingColor = if (block.level >= 6) colors.textSecondary else baseTextColor
                    val headingInlineStyle = remember(inlineStyle, headingColor) {
                        inlineStyle.copy(textColor = headingColor)
                    }
                    val annotated = remember(block.text, headingInlineStyle) {
                        parseMarkdownInline(
                            text = block.text,
                            style = headingInlineStyle,
                            onJumpToTime = onJumpToTime,
                            onOpenUrl = onOpenUrl
                        )
                    }
                    Text(
                        text = annotated,
                        style = headingStyle,
                        color = headingColor,
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(top = if (block.level <= 2) BiliScriptSpacing.detail else 0.dp)
                    )
                }

                is MarkdownBlock.Paragraph -> {
                    val annotated = remember(block.text, inlineStyle) {
                        parseMarkdownInline(
                            text = block.text,
                            style = inlineStyle,
                            onJumpToTime = onJumpToTime,
                            onOpenUrl = onOpenUrl
                        )
                    }
                    Text(
                        text = annotated,
                        style = typography.bodyMedium,
                        color = baseTextColor,
                        modifier = Modifier.fillMaxWidth()
                    )
                }

                is MarkdownBlock.BlockQuote -> {
                    val barColor = colors.accent.copy(alpha = 0.55f)
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(
                                RoundedCornerShape(
                                    topEnd = BiliScriptRadius.sm,
                                    bottomEnd = BiliScriptRadius.sm
                                )
                            )
                            .background(colors.surface2)
                            .drawBehind {
                                drawRect(
                                    color = barColor,
                                    topLeft = Offset.Zero,
                                    size = Size(3.dp.toPx(), size.height)
                                )
                            }
                            .padding(
                                start = BiliScriptSpacing.item,
                                end = BiliScriptSpacing.item,
                                top = BiliScriptSpacing.related,
                                bottom = BiliScriptSpacing.related
                            )
                            .testTag(TAG_MARKDOWN_BLOCKQUOTE)
                    ) {
                        MarkdownBlocksColumn(
                            blocks = block.blocks,
                            isStreaming = isStreaming,
                            videoTitle = videoTitle,
                            onJumpToTime = onJumpToTime,
                            onOpenUrl = onOpenUrl,
                            mutedTone = true
                        )
                    }
                }

                is MarkdownBlock.BulletList -> {
                    Column(
                        modifier = Modifier.fillMaxWidth(),
                        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                    ) {
                        block.items.forEach { item ->
                            val annotated = remember(item, inlineStyle) {
                                parseMarkdownInline(
                                    text = item,
                                    style = inlineStyle,
                                    onJumpToTime = onJumpToTime,
                                    onOpenUrl = onOpenUrl
                                )
                            }
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related),
                                verticalAlignment = Alignment.Top
                            ) {
                                DisableSelection {
                                    Text(
                                        text = "•",
                                        style = typography.bodyMedium,
                                        color = colors.textSecondary
                                    )
                                }
                                Text(
                                    text = annotated,
                                    style = typography.bodyMedium,
                                    color = baseTextColor,
                                    modifier = Modifier.weight(1f)
                                )
                            }
                        }
                    }
                }

                is MarkdownBlock.OrderedList -> {
                    Column(
                        modifier = Modifier.fillMaxWidth(),
                        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                    ) {
                        block.items.forEachIndexed { idx, item ->
                            val annotated = remember(item, inlineStyle) {
                                parseMarkdownInline(
                                    text = item,
                                    style = inlineStyle,
                                    onJumpToTime = onJumpToTime,
                                    onOpenUrl = onOpenUrl
                                )
                            }
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related),
                                verticalAlignment = Alignment.Top
                            ) {
                                DisableSelection {
                                    Text(
                                        text = "${block.start + idx}.",
                                        style = tabularNumberStyle(typography.bodyMedium),
                                        color = colors.textSecondary
                                    )
                                }
                                Text(
                                    text = annotated,
                                    style = typography.bodyMedium,
                                    color = baseTextColor,
                                    modifier = Modifier.weight(1f)
                                )
                            }
                        }
                    }
                }

                is MarkdownBlock.TaskList -> {
                    Column(
                        modifier = Modifier.fillMaxWidth(),
                        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                    ) {
                        block.items.forEach { task ->
                            val taskColor = if (task.checked) colors.textSecondary else baseTextColor
                            val taskInlineStyle = remember(inlineStyle, taskColor) {
                                inlineStyle.copy(textColor = taskColor)
                            }
                            val annotated = remember(task.text, taskInlineStyle) {
                                parseMarkdownInline(
                                    text = task.text,
                                    style = taskInlineStyle,
                                    onJumpToTime = onJumpToTime,
                                    onOpenUrl = onOpenUrl
                                )
                            }
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related),
                                verticalAlignment = Alignment.Top
                            ) {
                                DisableSelection {
                                    Icon(
                                        imageVector = if (task.checked) {
                                            Icons.Outlined.CheckBox
                                        } else {
                                            Icons.Outlined.CheckBoxOutlineBlank
                                        },
                                        contentDescription = if (task.checked) "已完成" else "未完成",
                                        tint = if (task.checked) colors.success else colors.textFaint,
                                        modifier = Modifier
                                            .padding(top = 2.dp)
                                            .size(18.dp)
                                    )
                                }
                                Text(
                                    text = annotated,
                                    style = typography.bodyMedium,
                                    color = taskColor,
                                    modifier = Modifier.weight(1f)
                                )
                            }
                        }
                    }
                }

                MarkdownBlock.HorizontalRule -> {
                    HorizontalDivider(
                        thickness = 1.dp,
                        color = colors.border,
                        modifier = Modifier.padding(vertical = BiliScriptSpacing.detail)
                    )
                }

                is MarkdownBlock.CodeBlock -> {
                    CodeBlockView(
                        language = block.language,
                        code = block.code,
                        closed = block.closed || !isStreaming
                    )
                }

                is MarkdownBlock.Table -> {
                    MarkdownTableView(
                        table = block,
                        inlineStyle = inlineStyle,
                        onJumpToTime = onJumpToTime,
                        onOpenUrl = onOpenUrl
                    )
                }

                is MarkdownBlock.RichMedia -> {
                    DisableSelection {
                        RichMediaBlockCard(spec = block.spec)
                    }
                }

                is MarkdownBlock.NativeWidget -> {
                    DisableSelection {
                        val effectiveClosed = block.closed || !isStreaming
                        when (block.kind) {
                            NativeWidgetKind.CLIPS -> ClipsWidgetCard(
                                rawSource = block.rawSource,
                                closed = effectiveClosed,
                                onJumpToTime = onJumpToTime
                            )
                            NativeWidgetKind.QUIZ -> QuizWidgetCard(
                                rawSource = block.rawSource,
                                closed = effectiveClosed,
                                onJumpToTime = onJumpToTime
                            )
                            NativeWidgetKind.CARDS -> CardsWidgetCard(
                                rawSource = block.rawSource,
                                closed = effectiveClosed,
                                videoTitle = videoTitle,
                                onJumpToTime = onJumpToTime
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun CodeBlockView(
    language: String,
    code: String,
    closed: Boolean = true,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    val context = LocalContext.current
    val haptic = LocalHapticFeedback.current
    var copied by remember(code) { mutableStateOf(false) }

    LaunchedEffect(copied) {
        if (copied) {
            delay(1800L)
            copied = false
        }
    }

    val highlighted = if (closed) {
        remember(code, language, colors) { highlightCodeSyntax(code, language, colors) }
    } else {
        val latest by rememberUpdatedState(code)
        var prefix by remember(language, colors) { mutableStateOf(highlightCodeSyntax(code, language, colors)) }
        LaunchedEffect(language, colors) {
            snapshotFlow { latest }.collect { text ->
                if (text != prefix.text) prefix = highlightCodeSyntax(text, language, colors)
                delay(100)
            }
        }
        remember(code, prefix) {
            when {
                code == prefix.text -> prefix
                code.startsWith(prefix.text) -> prefix + AnnotatedString(code.substring(prefix.length))
                else -> AnnotatedString(code)
            }
        }
    }
    val languageBadge = remember(language) {
        language.trim().takeIf { it.isNotEmpty() }?.uppercase() ?: "CODE"
    }

    Surface(
        modifier = modifier
            .fillMaxWidth()
            .testTag(TAG_MARKDOWN_CODE_BLOCK),
        shape = RoundedCornerShape(BiliScriptRadius.md),
        color = colors.surface2,
        contentColor = colors.textPrimary,
        border = BorderStroke(1.dp, colors.border),
        tonalElevation = 0.dp,
        shadowElevation = 0.dp
    ) {
        Column(modifier = Modifier.fillMaxWidth()) {
            DisableSelection {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = BiliScriptTouchMin)
                        .padding(start = BiliScriptSpacing.item, end = BiliScriptSpacing.detail),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            text = languageBadge,
                            style = MaterialTheme.typography.labelSmall,
                            color = colors.textFaint,
                            maxLines = 1
                        )
                        if (!closed) {
                            BiliStatusDot(label = "生成中", tone = BiliStatusTone.NEUTRAL)
                        }
                    }

                    Row(verticalAlignment = Alignment.CenterVertically) {
                        if (copied) {
                            Text(
                                text = "已复制",
                                style = MaterialTheme.typography.labelSmall,
                                color = colors.success,
                                maxLines = 1
                            )
                            Spacer(modifier = Modifier.width(BiliScriptSpacing.detail))
                        }
                        BiliTouchIconButton(
                            onClick = {
                                haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                                clipboard?.setPrimaryClip(ClipData.newPlainText(languageBadge, code))
                                copied = true
                            },
                            contentDescription = if (copied) "已复制代码" else "复制代码",
                            tint = if (copied) colors.success else colors.textSecondary,
                            modifier = Modifier.testTag(TAG_MARKDOWN_CODE_COPY)
                        ) {
                            Icon(
                                imageVector = if (copied) Icons.Outlined.Check else Icons.Outlined.ContentCopy,
                                contentDescription = null,
                                modifier = Modifier.size(18.dp)
                            )
                        }
                    }
                }
            }

            HorizontalDivider(thickness = 1.dp, color = colors.border)

            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .biliHorizontalScroll()
                    .padding(BiliScriptSpacing.item)
            ) {
                Text(
                    text = highlighted,
                    style = codeTextStyle(MaterialTheme.typography.bodySmall),
                    softWrap = false
                )
            }
        }
    }
}

@Composable
private fun MarkdownTableView(
    table: MarkdownBlock.Table,
    inlineStyle: MarkdownInlineStyle,
    onJumpToTime: (Double) -> Unit,
    onOpenUrl: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    val typography = MaterialTheme.typography
    val colCount = table.headers.size.coerceAtLeast(1)

    Surface(
        modifier = modifier
            .fillMaxWidth()
            .testTag(TAG_MARKDOWN_TABLE),
        shape = RoundedCornerShape(BiliScriptRadius.sm),
        color = colors.card,
        contentColor = colors.textPrimary,
        border = BorderStroke(1.dp, colors.border),
        tonalElevation = 0.dp,
        shadowElevation = 0.dp
    ) {
        BoxWithConstraints(modifier = Modifier.fillMaxWidth()) {
            val intrinsicWidths = remember(table) {
                List(colCount) { col ->
                    val maxLen = maxOf(
                        table.headers.getOrElse(col) { "" }.length,
                        table.rows.maxOfOrNull { row -> row.getOrElse(col) { "" }.length } ?: 0
                    )
                    (maxLen * 9 + 28).coerceIn(84, 240).dp
                }
            }
            val totalIntrinsic = intrinsicWidths.fold(0.dp) { acc, w -> acc + w }
            val columnWidths = if (constraints.hasBoundedWidth && maxWidth > totalIntrinsic) {
                val extraPerCol = (maxWidth - totalIntrinsic) / colCount
                intrinsicWidths.map { it + extraPerCol }
            } else {
                intrinsicWidths
            }
            val totalTableWidth = columnWidths.fold(0.dp) { acc, w -> acc + w }

            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
            ) {
                Row(
                    modifier = Modifier
                        .width(totalTableWidth)
                        .background(colors.surface2)
                        .padding(vertical = BiliScriptSpacing.related)
                ) {
                    table.headers.forEachIndexed { colIndex, header ->
                        val align = table.alignments.getOrElse(colIndex) { TableAlignment.LEFT }.toTextAlign()
                        val annotated = remember(header, inlineStyle) {
                            parseMarkdownInline(
                                text = header,
                                style = inlineStyle,
                                onJumpToTime = onJumpToTime,
                                onOpenUrl = onOpenUrl
                            )
                        }
                        Text(
                            text = annotated,
                            style = typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
                            color = colors.textPrimary,
                            textAlign = align,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier
                                .width(columnWidths[colIndex])
                                .padding(horizontal = BiliScriptSpacing.related)
                        )
                    }
                }

                table.rows.forEachIndexed { rowIndex, rowCells ->
                    HorizontalDivider(
                        thickness = 1.dp,
                        color = colors.border,
                        modifier = Modifier.width(totalTableWidth)
                    )
                    val rowBg = if (rowIndex % 2 == 1) {
                        colors.surface2.copy(alpha = 0.45f)
                    } else {
                        colors.card
                    }
                    Row(
                        modifier = Modifier
                            .width(totalTableWidth)
                            .background(rowBg)
                            .padding(vertical = BiliScriptSpacing.related)
                    ) {
                        for (colIndex in 0 until colCount) {
                            val cellText = rowCells.getOrElse(colIndex) { "" }
                            val align = table.alignments.getOrElse(colIndex) { TableAlignment.LEFT }.toTextAlign()
                            val annotated = remember(cellText, inlineStyle) {
                                parseMarkdownInline(
                                    text = cellText,
                                    style = inlineStyle,
                                    onJumpToTime = onJumpToTime,
                                    onOpenUrl = onOpenUrl
                                )
                            }
                            Text(
                                text = annotated,
                                style = typography.bodySmall,
                                color = colors.textPrimary,
                                textAlign = align,
                                modifier = Modifier
                                    .width(columnWidths[colIndex])
                                    .padding(horizontal = BiliScriptSpacing.related)
                            )
                        }
                    }
                }
            }
        }
    }
}

private fun TableAlignment.toTextAlign(): TextAlign = when (this) {
    TableAlignment.LEFT -> TextAlign.Start
    TableAlignment.CENTER -> TextAlign.Center
    TableAlignment.RIGHT -> TextAlign.End
}
