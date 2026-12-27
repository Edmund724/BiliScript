package com.biliscript.android.ui.markdown

import com.biliscript.mobile.markdown.MarkdownBlock
import com.biliscript.mobile.markdown.MarkdownInlineStyle
import com.biliscript.mobile.markdown.parseMarkdownInline
import com.biliscript.mobile.markdown.TableAlignment
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.biliscript.android.ui.richmedia.MathText
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.biliHorizontalScroll

private const val LONG_FIELD_CHARS = 40
private const val STACKED_VALUE_CHARS = 16

@Immutable
private data class TableRow(val cells: List<AnnotatedString>) {
    val longField = cells.any { it.length >= LONG_FIELD_CHARS }
}

@Composable
internal fun MarkdownTableView(
    table: MarkdownBlock.Table,
    inlineStyle: MarkdownInlineStyle,
    onJumpToTime: (Double) -> Unit,
    onOpenUrl: (String) -> Unit,
    isStreaming: Boolean,
    modifier: Modifier = Modifier
) {
    val parseRow = remember(inlineStyle, onJumpToTime, onOpenUrl) {
        { row: List<String> ->
            TableRow(row.map { cell -> parseMarkdownInline(cell, inlineStyle, onJumpToTime, onOpenUrl) })
        }
    }
    val header = remember(table.headers, parseRow) { parseRow(table.headers) }
    val rows = table.rows.map { row -> remember(row, parseRow) { parseRow(row) } }

    BoxWithConstraints(modifier.fillMaxWidth().testTag(TAG_MARKDOWN_TABLE)) {
        if (maxWidth < 640.dp && header.cells.size in 2..4 && rows.any { it.longField }) {
            Column {
                rows.forEachIndexed { index, row ->
                    if (index > 0) TableDivider()
                    TableFields(header, row, this@BoxWithConstraints.maxWidth)
                }
            }
        } else {
            TableGrid(maxWidth, header, rows, table.alignments, isStreaming)
        }
    }
}

@Composable
private fun TableDivider() {
    HorizontalDivider(thickness = 1.dp, color = BiliScriptTheme.colors.divider)
}

@Composable
private fun TableFields(header: TableRow, row: TableRow, available: Dp) {
    val colors = BiliScriptTheme.colors
    val typography = MaterialTheme.typography
    val labelWidth = with(LocalDensity.current) { typography.labelMedium.fontSize.toDp() * 6 }
    Column(
        Modifier.fillMaxWidth().padding(vertical = BiliScriptSpacing.related),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
    ) {
        row.cells.forEachIndexed { index, cell ->
            val label = header.cells[index].takeIf { it.isNotBlank() } ?: AnnotatedString("第 ${index + 1} 列")
            val stacked = cell.length >= STACKED_VALUE_CHARS || label.length >= 6 || labelWidth * 2 >= available
            val field: @Composable () -> Unit = {
                MathText(
                    text = label,
                    style = typography.labelMedium,
                    color = colors.textSecondary,
                    modifier = if (stacked) Modifier else Modifier.width(labelWidth)
                )
                MathText(cell, style = typography.bodyMedium, color = colors.textPrimary)
            }
            if (stacked) {
                Column(verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)) { field() }
            } else {
                Row(horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)) { field() }
            }
        }
    }
}

@Immutable
private data class TableColumns(val widths: List<Dp>, val alignment: List<TableAlignment>) {
    val totalWidth = widths.reduce { acc, width -> acc + width } + BiliScriptSpacing.item * (widths.size - 1)
}

private fun Density.fitColumns(
    available: Dp,
    header: TableRow,
    rows: List<TableRow>,
    measurer: TextMeasurer,
    style: TextStyle,
    headingStyle: TextStyle
): List<Dp> {
    val em = style.fontSize.toDp()
    val cap = minOf(em * 22, available)
    val bounds = Constraints(maxWidth = cap.roundToPx())
    fun width(text: AnnotatedString, textStyle: TextStyle): Dp =
        measurer.measure(text, style = textStyle, constraints = bounds, maxLines = 1).size.width.toDp()
    val widths = header.cells.map { minOf(cap, maxOf(em * 3, width(it, headingStyle))) }.toMutableList()
    rows.forEach { row ->
        row.cells.forEachIndexed { index, cell ->
            if (widths[index] < cap) widths[index] = minOf(cap, maxOf(widths[index], width(cell, style)))
        }
    }

    // 先保留短列的自然宽度，长列平分余宽。继续压缩会导致频繁折行时改为横向滚动。
    var remaining = available - BiliScriptSpacing.item * (widths.size - 1)
    widths.indices.sortedBy { widths[it] }.forEachIndexed { offset, index ->
        val share = remaining / (widths.size - offset)
        widths[index] = minOf(widths[index], maxOf(em * 6, share))
        remaining -= widths[index]
    }
    if (remaining <= 0.dp) return widths
    return widths.map { it + remaining / widths.size }
}

@Composable
private fun TableGrid(
    available: Dp,
    header: TableRow,
    rows: List<TableRow>,
    alignments: List<TableAlignment>,
    isStreaming: Boolean
) {
    val density = LocalDensity.current
    val measurer = rememberTextMeasurer()
    val typography = BiliScriptTheme.typography
    // 生成时只用表头分配列宽，避免每次新增字符都重排已读行。
    val measuredRows = if (isStreaming) emptyList() else rows
    val columns = remember(available, header, measuredRows, alignments, measurer, typography, density) {
        val widths = density.fitColumns(
            available, header, measuredRows, measurer, typography.tableCell, typography.tableHeader
        )
        TableColumns(widths, alignments)
    }
    val modifier = Modifier.fillMaxWidth().biliHorizontalScroll().width(columns.totalWidth)
    Column(modifier) {
        GridRow(header, columns, typography.tableHeader, isHeader = true)
        rows.forEach { GridRow(it, columns, typography.tableCell, isHeader = false) }
    }
}

@Composable
private fun GridRow(row: TableRow, columns: TableColumns, style: TextStyle, isHeader: Boolean) {
    if (!isHeader) TableDivider()
    Row(
        Modifier.fillMaxWidth().padding(vertical = BiliScriptSpacing.related),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
    ) {
        row.cells.forEachIndexed { index, cell ->
            MathText(
                text = cell,
                style = style,
                color = BiliScriptTheme.colors.textPrimary,
                textAlign = when (columns.alignment[index]) {
                    TableAlignment.LEFT -> TextAlign.Start
                    TableAlignment.CENTER -> TextAlign.Center
                    TableAlignment.RIGHT -> TextAlign.End
                },
                modifier = Modifier.width(columns.widths[index]).then(
                    if (isHeader) Modifier.semantics { heading() } else Modifier
                )
            )
        }
    }
}
