package com.biliscript.android.ui.markdown

import androidx.compose.runtime.Immutable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.BaselineShift
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.TextUnit
import com.biliscript.android.ui.richmedia.RichMediaBlockSpec
import com.biliscript.android.ui.richmedia.RichMediaKind
import com.biliscript.android.ui.richmedia.findComplexInlineMathSpans
import com.biliscript.android.ui.richmedia.parseInlineMathToAnnotatedString
import com.biliscript.android.ui.widgets.NativeWidgetKind
import com.biliscript.android.ui.widgets.parseClockSeconds

internal const val MARKDOWN_TIMESTAMP_TAG_PREFIX = "timestamp:"

internal enum class TableAlignment {
    LEFT,
    CENTER,
    RIGHT
}

@Immutable
internal data class TaskListItem(
    val checked: Boolean,
    val text: String
)

@Immutable
internal sealed interface MarkdownBlock {
    @Immutable
    data class Heading(val level: Int, val text: String) : MarkdownBlock

    @Immutable
    data class Paragraph(val text: String) : MarkdownBlock

    @Immutable
    data class BlockQuote(val blocks: List<MarkdownBlock>) : MarkdownBlock

    @Immutable
    data class BulletList(val items: List<String>) : MarkdownBlock

    @Immutable
    data class OrderedList(val start: Int, val items: List<String>) : MarkdownBlock

    @Immutable
    data class TaskList(val items: List<TaskListItem>) : MarkdownBlock

    @Immutable
    data object HorizontalRule : MarkdownBlock

    @Immutable
    data class CodeBlock(val language: String, val code: String, val closed: Boolean) : MarkdownBlock

    @Immutable
    data class Table(
        val headers: List<String>,
        val alignments: List<TableAlignment>,
        val rows: List<List<String>>
    ) : MarkdownBlock

    @Immutable
    data class RichMedia(val spec: RichMediaBlockSpec) : MarkdownBlock

    @Immutable
    data class NativeWidget(
        val kind: NativeWidgetKind,
        val rawSource: String,
        val closed: Boolean
    ) : MarkdownBlock
}

@Immutable
internal data class MarkdownInlineStyle(
    val textColor: Color,
    val accentColor: Color,
    val timeAccentColor: Color,
    val codeTextColor: Color,
    val codeBackground: Color,
    val codeFontSize: TextUnit = TextUnit.Unspecified,
    val timestampsEnabled: Boolean = true,
    val citationUrls: List<String> = emptyList(),
    val streamingTail: Boolean = false
)

private val FENCE_OPEN_REGEX = Regex("^ {0,3}(`{3,}|~{3,})([^\\n]*)$")
private val HEADING_REGEX = Regex("^ {0,3}(#{1,6})(?:[ \\t]+(.*?))?[ \\t]*$")
private val CLOSING_HASHES_REGEX = Regex("[ \\t]+#+$")
private val HORIZONTAL_RULE_REGEX = Regex("^ {0,3}(?:(\\*[ \\t]*){3,}|(-[ \\t]*){3,}|(_[ \\t]*){3,})$")
private val BLOCKQUOTE_LINE_REGEX = Regex("^ {0,3}> ?(.*)$")
private val TASK_LIST_REGEX = Regex("^ {0,3}[-*+][ \\t]+\\[([ xX])\\][ \\t]+(.*)$")
private val BULLET_LIST_REGEX = Regex("^ {0,3}[-*+][ \\t]+(.*)$")
private val ORDERED_LIST_REGEX = Regex("^ {0,3}(\\d{1,9})[.)][ \\t]+(.*)$")
private val TABLE_DELIMITER_CELL_REGEX = Regex("^:?-{1,}:?$")
private val CURRENCY_OR_NUMBER_REGEX = Regex("^[\\d,.]+(?:\\s*[a-zA-Z]+)?$")
private val CLOCK_EXACT_REGEX = Regex("\\d{1,3}:\\d{2}(?::\\d{2})?")
private val INLINE_CLOCK = Regex("""(?<![a-zA-Z0-9_:])\d{1,3}:\d{2}(?::\d{2})?(?![a-zA-Z0-9_:])""")
private val CITATION_NUMBER = Regex("[1-9][0-9]?")
private val MATH_FENCE_LANGS = setOf("math", "latex", "katex")
private const val MAX_BLOCKQUOTE_DEPTH = 8

private data class FenceOpening(
    val fenceChar: Char,
    val markerLength: Int,
    val language: String
)

private fun parseFenceOpening(line: String): FenceOpening? {
    val match = FENCE_OPEN_REGEX.matchEntire(line) ?: return null
    val marker = match.groupValues[1]
    val info = match.groupValues[2]
    if (marker[0] == '`' && info.contains('`')) return null
    val lang = info.trim().split(Regex("\\s+")).firstOrNull()?.lowercase().orEmpty()
    return FenceOpening(fenceChar = marker[0], markerLength = marker.length, language = lang)
}

private fun isFenceClosing(line: String, opening: FenceOpening): Boolean {
    val trimmed = line.trimStart()
    val leadingSpaces = line.length - trimmed.length
    if (leadingSpaces > 3) return false
    var count = 0
    while (count < trimmed.length && trimmed[count] == opening.fenceChar) {
        count += 1
    }
    if (count < opening.markerLength) return false
    return trimmed.substring(count).isBlank()
}

private fun fenceLangToRichMediaKind(lang: String): RichMediaKind? = when {
    lang == "mermaid" -> RichMediaKind.MERMAID
    lang == "svg" -> RichMediaKind.SVG
    lang in MATH_FENCE_LANGS -> RichMediaKind.MATH
    else -> null
}

private fun splitTableCells(line: String): List<String> {
    var trimmed = line.trim()
    if (trimmed.startsWith("|")) trimmed = trimmed.substring(1)
    if (trimmed.endsWith("|") && !trimmed.endsWith("\\|")) {
        trimmed = trimmed.substring(0, trimmed.length - 1)
    }
    val cells = mutableListOf<String>()
    val current = StringBuilder()
    var i = 0
    while (i < trimmed.length) {
        val ch = trimmed[i]
        if (ch == '\\' && i + 1 < trimmed.length && trimmed[i + 1] == '|') {
            current.append('|')
            i += 2
            continue
        }
        if (ch == '|') {
            cells.add(current.toString().trim())
            current.setLength(0)
            i += 1
            continue
        }
        current.append(ch)
        i += 1
    }
    cells.add(current.toString().trim())
    return cells
}

private fun parseTableHeaderAndAlignments(
    headerLine: String,
    delimiterLine: String
): Pair<List<String>, List<TableAlignment>>? {
    if (!headerLine.contains('|') || !delimiterLine.contains('-')) return null
    if (!delimiterLine.contains('|') && headerLine.trim().count { it == '|' } == 0) return null
    val headers = splitTableCells(headerLine)
    val delimiters = splitTableCells(delimiterLine)
    if (headers.isEmpty() || headers.size != delimiters.size) return null
    val alignments = ArrayList<TableAlignment>(delimiters.size)
    for (cell in delimiters) {
        val clean = cell.trim()
        if (!TABLE_DELIMITER_CELL_REGEX.matches(clean)) return null
        val left = clean.startsWith(":")
        val right = clean.endsWith(":")
        alignments.add(
            when {
                left && right -> TableAlignment.CENTER
                right -> TableAlignment.RIGHT
                else -> TableAlignment.LEFT
            }
        )
    }
    return headers to alignments
}

private fun isTableBoundaryLine(line: String): Boolean {
    if (line.isBlank()) return true
    if (parseFenceOpening(line) != null) return true
    if (HEADING_REGEX.matches(line)) return true
    if (HORIZONTAL_RULE_REGEX.matches(line)) return true
    if (BLOCKQUOTE_LINE_REGEX.matches(line)) return true
    return !line.contains('|')
}

private fun isBlockStarter(lines: List<String>, index: Int): Boolean {
    val line = lines[index]
    if (line.isBlank()) return true
    if (parseFenceOpening(line) != null) return true
    if (line.trim().startsWith("$$")) return true
    if (HEADING_REGEX.matches(line)) return true
    if (HORIZONTAL_RULE_REGEX.matches(line)) return true
    if (BLOCKQUOTE_LINE_REGEX.matches(line)) return true
    if (TASK_LIST_REGEX.matches(line)) return true
    if (BULLET_LIST_REGEX.matches(line)) return true
    if (ORDERED_LIST_REGEX.matches(line)) return true
    if (index + 1 < lines.size && parseTableHeaderAndAlignments(line, lines[index + 1]) != null) {
        return true
    }
    return false
}

private fun splitInlineDoubleDollarBlocks(
    line: String,
    isStreaming: Boolean
): List<MarkdownBlock>? {
    var inCode = false
    var i = 0
    val matches = mutableListOf<Triple<Int, Int, Boolean>>()
    while (i < line.length) {
        val ch = line[i]
        if (ch == '\\' && i + 1 < line.length) {
            i += 2
            continue
        }
        if (ch == '`') {
            inCode = !inCode
            i += 1
            continue
        }
        if (!inCode && ch == '$' && i + 1 < line.length && line[i + 1] == '$') {
            var closeIdx = -1
            var j = i + 2
            var innerCode = false
            while (j < line.length) {
                val cj = line[j]
                if (cj == '\\' && j + 1 < line.length) {
                    j += 2
                    continue
                }
                if (cj == '`') {
                    innerCode = !innerCode
                    j += 1
                    continue
                }
                if (!innerCode && cj == '$' && j + 1 < line.length && line[j + 1] == '$') {
                    closeIdx = j
                    break
                }
                j += 1
            }
            if (closeIdx > i + 2) {
                matches.add(Triple(i, closeIdx + 2, true))
                i = closeIdx + 2
                continue
            }
            if (isStreaming) {
                matches.add(Triple(i, line.length, false))
                break
            }
            i += 2
            continue
        }
        i += 1
    }
    if (matches.isEmpty()) return null

    val out = mutableListOf<MarkdownBlock>()
    var cursor = 0
    for ((start, end, closed) in matches) {
        if (start > cursor) {
            val before = line.substring(cursor, start).trim()
            if (before.isNotEmpty()) {
                val complex = splitComplexInlineMathBlocks(before)
                if (complex != null) out.addAll(complex) else out.add(MarkdownBlock.Paragraph(before))
            }
        }
        val inner = if (closed) {
            line.substring(start + 2, end - 2).trim()
        } else {
            line.substring(start + 2).trim()
        }
        if (inner.isNotEmpty() || !closed) {
            out.add(
                MarkdownBlock.RichMedia(
                    RichMediaBlockSpec(kind = RichMediaKind.MATH, source = inner, closed = closed)
                )
            )
        }
        cursor = end
    }
    if (cursor < line.length) {
        val tail = line.substring(cursor).trim()
        if (tail.isNotEmpty()) {
            val complex = splitComplexInlineMathBlocks(tail)
            if (complex != null) out.addAll(complex) else out.add(MarkdownBlock.Paragraph(tail))
        }
    }
    return out
}

private fun splitComplexInlineMathBlocks(line: String): List<MarkdownBlock>? {
    val spans = findComplexInlineMathSpans(line)
    if (spans.isEmpty()) return null
    val out = mutableListOf<MarkdownBlock>()
    var cursor = 0
    for (span in spans) {
        if (span.start > cursor) {
            val before = line.substring(cursor, span.start).trim()
            if (before.isNotEmpty()) out.add(MarkdownBlock.Paragraph(before))
        }
        out.add(
            MarkdownBlock.RichMedia(
                RichMediaBlockSpec(kind = RichMediaKind.MATH, source = span.tex, closed = true)
            )
        )
        cursor = span.end
    }
    if (cursor < line.length) {
        val tail = line.substring(cursor).trim()
        if (tail.isNotEmpty()) out.add(MarkdownBlock.Paragraph(tail))
    }
    return out
}

internal fun parseMarkdownBlocks(
    markdown: String,
    isStreaming: Boolean = false
): List<MarkdownBlock> = parseMarkdownBlocksInternal(markdown.lines(), isStreaming, depth = 0)

internal class StreamingMarkdownParser {
    private var previous = ""
    private var tailStart = 0
    private val stable = mutableListOf<MarkdownBlock>()

    fun parse(markdown: String): List<MarkdownBlock> {
        if (!markdown.startsWith(previous)) {
            tailStart = 0
            stable.clear()
        }
        previous = markdown
        val lines = markdown.substring(tailStart).lines()
        var boundary = 0
        var count = 0
        val tail = parseMarkdownBlocksInternal(lines, isStreaming = true, depth = 0) { index, size ->
            // 表格分隔行会改变前一行的块类型，必须等边界行和它的下一行都已结束。
            if (index + 2 < lines.size) {
                boundary = index
                count = size
            }
        }
        val blocks = stable + tail
        stable.addAll(tail.subList(0, count))
        for (i in 0 until boundary) {
            tailStart += lines[i].length
            tailStart += if (markdown.startsWith("\r\n", tailStart)) 2 else 1
        }
        return blocks
    }
}

private fun parseMarkdownBlocksInternal(
    lines: List<String>,
    isStreaming: Boolean,
    depth: Int,
    onBoundary: ((Int, Int) -> Unit)? = null
): List<MarkdownBlock> {
    val blocks = mutableListOf<MarkdownBlock>()

    var index = 0
    while (index < lines.size) {
        onBoundary?.invoke(index, blocks.size)
        val line = lines[index]
        if (line.isBlank()) {
            index += 1
            continue
        }

        // 1. Fenced blocks (code, rich media, native interactive widgets)
        val opening = parseFenceOpening(line)
        if (opening != null) {
            var closing = -1
            for (candidate in (index + 1) until lines.size) {
                if (isFenceClosing(lines[candidate], opening)) {
                    closing = candidate
                    break
                }
            }
            val bodyEnd = if (closing >= 0) closing else lines.size
            val body = if (index + 1 < bodyEnd) {
                lines.subList(index + 1, bodyEnd).joinToString("\n")
            } else {
                ""
            }
            val closed = closing >= 0

            val widgetKind = NativeWidgetKind.fromFenceLanguage(opening.language)
            val richKind = fenceLangToRichMediaKind(opening.language)

            when {
                widgetKind != null -> {
                    blocks.add(
                        MarkdownBlock.NativeWidget(
                            kind = widgetKind,
                            rawSource = body.trim(),
                            closed = closed
                        )
                    )
                }
                richKind != null && (closed || isStreaming) -> {
                    blocks.add(
                        MarkdownBlock.RichMedia(
                            RichMediaBlockSpec(
                                kind = richKind,
                                source = body.trim(),
                                closed = closed
                            )
                        )
                    )
                }
                else -> {
                    blocks.add(
                        MarkdownBlock.CodeBlock(
                            language = opening.language,
                            code = body,
                            closed = closed
                        )
                    )
                }
            }
            index = if (closed) closing + 1 else lines.size
            continue
        }

        // 2. Display math $$...$$
        val trimmed = line.trim()
        if (trimmed.startsWith("$$")) {
            if (trimmed.length >= 4 && trimmed.endsWith("$$")) {
                val inner = trimmed.substring(2, trimmed.length - 2).trim()
                if (inner.isNotEmpty()) {
                    blocks.add(
                        MarkdownBlock.RichMedia(
                            RichMediaBlockSpec(kind = RichMediaKind.MATH, source = inner, closed = true)
                        )
                    )
                    index += 1
                    continue
                }
            }
            var closing = -1
            for (candidate in (index + 1) until lines.size) {
                if (lines[candidate].trim().endsWith("$$")) {
                    closing = candidate
                    break
                }
            }
            if (closing > index) {
                val collected = mutableListOf<String>()
                collected.add(trimmed.removePrefix("$$"))
                for (k in (index + 1) until closing) {
                    collected.add(lines[k])
                }
                collected.add(lines[closing].trim().removeSuffix("$$"))
                val inner = collected.joinToString("\n").trim()
                blocks.add(
                    MarkdownBlock.RichMedia(
                        RichMediaBlockSpec(kind = RichMediaKind.MATH, source = inner, closed = true)
                    )
                )
                index = closing + 1
                continue
            }
            if (isStreaming) {
                val collected = mutableListOf<String>()
                collected.add(trimmed.removePrefix("$$"))
                for (k in (index + 1) until lines.size) {
                    collected.add(lines[k])
                }
                val inner = collected.joinToString("\n").trim()
                blocks.add(
                    MarkdownBlock.RichMedia(
                        RichMediaBlockSpec(kind = RichMediaKind.MATH, source = inner, closed = false)
                    )
                )
                break
            }
        }

        if (line.contains("$$")) {
            val splitBlocks = splitInlineDoubleDollarBlocks(line, isStreaming)
            if (splitBlocks != null) {
                blocks.addAll(splitBlocks)
                index += 1
                continue
            }
        }

        // 3. ATX Heading
        val headingMatch = HEADING_REGEX.matchEntire(line)
        if (headingMatch != null) {
            val level = headingMatch.groupValues[1].length.coerceIn(1, 6)
            val rawText = headingMatch.groupValues[2].trim()
            val cleaned = if (rawText.all { it == '#' }) {
                ""
            } else {
                rawText.replace(CLOSING_HASHES_REGEX, "").trim()
            }
            blocks.add(MarkdownBlock.Heading(level = level, text = cleaned))
            index += 1
            continue
        }

        // 4. Horizontal Rule (must precede bullet list)
        if (HORIZONTAL_RULE_REGEX.matches(line)) {
            blocks.add(MarkdownBlock.HorizontalRule)
            index += 1
            continue
        }

        // 5. BlockQuote
        if (BLOCKQUOTE_LINE_REGEX.matches(line)) {
            val quoteLines = mutableListOf<String>()
            while (index < lines.size) {
                val qMatch = BLOCKQUOTE_LINE_REGEX.matchEntire(lines[index]) ?: break
                quoteLines.add(qMatch.groupValues[1])
                index += 1
            }
            val innerBlocks = if (depth < MAX_BLOCKQUOTE_DEPTH) {
                parseMarkdownBlocksInternal(quoteLines, isStreaming, depth + 1)
            } else {
                listOf(MarkdownBlock.Paragraph(quoteLines.joinToString("\n")))
            }
            blocks.add(MarkdownBlock.BlockQuote(innerBlocks))
            continue
        }

        // 6. GFM Table
        if (index + 1 < lines.size) {
            val tableHeader = parseTableHeaderAndAlignments(line, lines[index + 1])
            if (tableHeader != null) {
                val (headers, alignments) = tableHeader
                val colCount = headers.size
                val rows = mutableListOf<List<String>>()
                index += 2
                while (index < lines.size && !isTableBoundaryLine(lines[index])) {
                    val rawCells = splitTableCells(lines[index])
                    val normalizedRow = List(colCount) { col -> rawCells.getOrElse(col) { "" } }
                    rows.add(normalizedRow)
                    index += 1
                }
                blocks.add(MarkdownBlock.Table(headers = headers, alignments = alignments, rows = rows))
                continue
            }
        }

        // 7. Task List (must precede bullet list)
        if (TASK_LIST_REGEX.matches(line)) {
            val items = mutableListOf<TaskListItem>()
            while (index < lines.size) {
                val taskMatch = TASK_LIST_REGEX.matchEntire(lines[index]) ?: break
                val checked = taskMatch.groupValues[1].equals("x", ignoreCase = true)
                val itemText = StringBuilder(taskMatch.groupValues[2].trim())
                index += 1
                while (index < lines.size && isIndentedContinuation(lines, index)) {
                    itemText.append('\n').append(lines[index].trim())
                    index += 1
                }
                items.add(TaskListItem(checked = checked, text = itemText.toString()))
            }
            blocks.add(MarkdownBlock.TaskList(items))
            continue
        }

        // 8. Bullet List
        if (BULLET_LIST_REGEX.matches(line)) {
            val items = mutableListOf<String>()
            while (index < lines.size) {
                val cur = lines[index]
                if (HORIZONTAL_RULE_REGEX.matches(cur) || TASK_LIST_REGEX.matches(cur)) break
                val bulletMatch = BULLET_LIST_REGEX.matchEntire(cur) ?: break
                val itemText = StringBuilder(bulletMatch.groupValues[1].trim())
                index += 1
                while (index < lines.size && isIndentedContinuation(lines, index)) {
                    itemText.append('\n').append(lines[index].trim())
                    index += 1
                }
                items.add(itemText.toString())
            }
            blocks.add(MarkdownBlock.BulletList(items))
            continue
        }

        // 9. Ordered List
        val firstOrdered = ORDERED_LIST_REGEX.matchEntire(line)
        if (firstOrdered != null) {
            val startNum = firstOrdered.groupValues[1].toIntOrNull() ?: 1
            val items = mutableListOf<String>()
            while (index < lines.size) {
                val ordMatch = ORDERED_LIST_REGEX.matchEntire(lines[index]) ?: break
                val itemText = StringBuilder(ordMatch.groupValues[2].trim())
                index += 1
                while (index < lines.size && isIndentedContinuation(lines, index)) {
                    itemText.append('\n').append(lines[index].trim())
                    index += 1
                }
                items.add(itemText.toString())
            }
            blocks.add(MarkdownBlock.OrderedList(start = startNum, items = items))
            continue
        }

        // 10. Paragraph (or promoted complex inline math)
        if (line.contains('$')) {
            val complexBlocks = splitComplexInlineMathBlocks(line)
            if (complexBlocks != null) {
                blocks.addAll(complexBlocks)
                index += 1
                continue
            }
        }
        val paragraphLines = mutableListOf<String>()
        paragraphLines.add(line)
        index += 1
        while (index < lines.size && !isBlockStarter(lines, index)) {
            if (lines[index].contains("$$") && splitInlineDoubleDollarBlocks(lines[index], isStreaming) != null) {
                break
            }
            if (lines[index].contains('$') && findComplexInlineMathSpans(lines[index]).isNotEmpty()) {
                break
            }
            paragraphLines.add(lines[index])
            index += 1
        }
        blocks.add(MarkdownBlock.Paragraph(paragraphLines.joinToString("\n").trim()))
    }

    return blocks
}

private fun isIndentedContinuation(lines: List<String>, index: Int): Boolean {
    val line = lines[index]
    if (line.isBlank()) return false
    val indented = line.startsWith("  ") || line.startsWith("\t")
    if (!indented) return false
    return !isBlockStarter(lines, index)
}

internal fun parseMarkdownInline(
    text: String,
    style: MarkdownInlineStyle,
    onJumpToTime: (Double) -> Unit = {},
    onOpenUrl: (String) -> Unit = {}
): AnnotatedString = buildAnnotatedString {
    if (text.isEmpty()) return@buildAnnotatedString
    appendMarkdownInlineRange(
        text = text,
        start = 0,
        end = text.length,
        style = style,
        onJumpToTime = onJumpToTime,
        onOpenUrl = onOpenUrl,
        depth = 0
    )
}

private const val MAX_INLINE_DEPTH = 10
private val ESCAPABLE_PUNCTUATION = setOf('\\', '*', '_', '~', '`', '[', ']', '(', ')', '$', '#', '-', '|', '>', '!')

private fun AnnotatedString.Builder.appendMarkdownInlineRange(
    text: String,
    start: Int,
    end: Int,
    style: MarkdownInlineStyle,
    onJumpToTime: (Double) -> Unit,
    onOpenUrl: (String) -> Unit,
    depth: Int
) {
    val timestampSpanStyle = SpanStyle(
        color = style.timeAccentColor,
        fontWeight = FontWeight.Medium,
        fontFeatureSettings = "tnum"
    )
    val linkSpanStyle = SpanStyle(
        color = style.accentColor,
        textDecoration = TextDecoration.Underline
    )
    val inlineCodeSpanStyle = SpanStyle(
        color = style.codeTextColor,
        background = style.codeBackground,
        fontFamily = FontFamily.Monospace,
        fontSize = style.codeFontSize
    )

    var i = start
    var plainStart = start
    val openTail = style.streamingTail && end == text.length

    fun appendTimestamp(label: String, seconds: Double) {
        withLink(
            LinkAnnotation.Clickable(
                tag = "$MARKDOWN_TIMESTAMP_TAG_PREFIX$seconds",
                styles = TextLinkStyles(style = timestampSpanStyle),
                linkInteractionListener = { onJumpToTime(seconds) }
            )
        ) { append(label) }
    }

    fun flushPlain(until: Int) {
        if (until <= plainStart) return
        val plain = text.substring(plainStart, until)
        if (!style.timestampsEnabled || ':' !in plain) {
            append(plain)
            return
        }
        var cursor = 0
        for (clock in INLINE_CLOCK.findAll(plain)) {
            val seconds = parseClockSeconds(clock.value) ?: continue
            append(plain.substring(cursor, clock.range.first))
            appendTimestamp(clock.value, seconds)
            cursor = clock.range.last + 1
        }
        append(plain.substring(cursor))
    }

    while (i < end) {
        val ch = text[i]

        // 1. Backslash escape (notably \$ prevents math parsing)
        if (ch == '\\' && i + 1 < end && text[i + 1] in ESCAPABLE_PUNCTUATION) {
            flushPlain(i)
            append(text[i + 1])
            i += 2
            plainStart = i
            continue
        }

        // 2. Inline code or backtick timestamp (`MM:SS` / `HH:MM:SS`)
        if (ch == '`') {
            var tickCount = 1
            while (i + tickCount < end && text[i + tickCount] == '`') tickCount += 1
            val closeIdx = findClosingBackticks(text, i + tickCount, end, tickCount)
            if (closeIdx >= 0) {
                flushPlain(i)
                val rawInner = text.substring(i + tickCount, closeIdx)
                val codeBody = if (
                    rawInner.length >= 2 &&
                    rawInner.startsWith(' ') &&
                    rawInner.endsWith(' ') &&
                    rawInner.any { it != ' ' }
                ) {
                    rawInner.substring(1, rawInner.length - 1)
                } else {
                    rawInner
                }
                val trimmedBody = codeBody.trim()
                val timestampSec = if (style.timestampsEnabled && tickCount == 1 && CLOCK_EXACT_REGEX.matches(trimmedBody)) {
                    parseClockSeconds(trimmedBody)
                } else {
                    null
                }
                if (timestampSec != null) {
                    appendTimestamp(trimmedBody, timestampSec)
                } else {
                    withStyle(inlineCodeSpanStyle) {
                        append(codeBody)
                    }
                }
                i = closeIdx + tickCount
                plainStart = i
                continue
            }
            if (openTail && tickCount == 1) {
                flushPlain(i)
                withStyle(inlineCodeSpanStyle) { append(text.substring(i + 1, end)) }
                return
            }
        }

        // 3. Inline math $...$ (delegated to ui/richmedia/InlineMathText.kt)
        if (ch == '$' && (i + 1 >= end || text[i + 1] != '$')) {
            val prevAllowed = i == start || (!text[i - 1].isAsciiWord() && text[i - 1] != '$' && text[i - 1] != '\\')
            if (prevAllowed && i + 1 < end && !text[i + 1].isWhitespace()) {
                val closeDollar = findInlineMathClosingDollar(text, i + 1, end)
                if (closeDollar > i + 1) {
                    val rawInner = text.substring(i + 1, closeDollar)
                    val trimmedInner = rawInner.trim()
                    if (trimmedInner.isNotEmpty() && !CURRENCY_OR_NUMBER_REGEX.matches(trimmedInner)) {
                        flushPlain(i)
                        val mathAnnotated = parseInlineMathToAnnotatedString(
                            text = "\$$rawInner\$",
                            baseColor = style.textColor,
                            accentColor = style.accentColor,
                            codeFontSize = style.codeFontSize
                        )
                        append(mathAnnotated)
                        i = closeDollar + 1
                        plainStart = i
                        continue
                    }
                }
            }
        }

        // 4. Markdown links [label](url) and clickable bracket timestamps [MM:SS] / [HH:MM:SS]
        if (ch == '[') {
            val linkParsed = parseMarkdownLink(text, i, end)
            if (linkParsed != null) {
                val (labelStart, labelEnd, url, afterClose) = linkParsed
                if (isSafeMarkdownUrl(url)) {
                    flushPlain(i)
                    withLink(
                        LinkAnnotation.Url(
                            url = url,
                            styles = TextLinkStyles(style = linkSpanStyle),
                            linkInteractionListener = { onOpenUrl(url) }
                        )
                    ) {
                        if (depth < MAX_INLINE_DEPTH) {
                            appendMarkdownInlineRange(
                                text = text,
                                start = labelStart,
                                end = labelEnd,
                                style = style.copy(textColor = style.accentColor, timestampsEnabled = false, citationUrls = emptyList()),
                                onJumpToTime = onJumpToTime,
                                onOpenUrl = onOpenUrl,
                                depth = depth + 1
                            )
                        } else {
                            append(text.substring(labelStart, labelEnd))
                        }
                    }
                    i = afterClose
                    plainStart = i
                    continue
                }
            }

            val closeBracket = text.indexOf(']', i + 1)
            if (openTail && linkParsed == null && closeBracket > i + 1 && text.getOrNull(closeBracket + 1) == '(' &&
                text.indexOf(')', closeBracket + 2) < 0 && text.indexOf('\n', closeBracket) < 0
            ) {
                flushPlain(i)
                append(text.substring(i + 1, closeBracket))
                return
            }
            if (closeBracket > i + 1 && closeBracket < end && closeBracket - i <= 10) {
                val inner = text.substring(i + 1, closeBracket)
                if (style.timestampsEnabled && CLOCK_EXACT_REGEX.matches(inner)) {
                    val sec = parseClockSeconds(inner)
                    if (sec != null) {
                        flushPlain(i)
                        appendTimestamp("[$inner]", sec)
                        i = closeBracket + 1
                        plainStart = i
                        continue
                    }
                }
                if (text.getOrNull(closeBracket + 1) != '(' && CITATION_NUMBER.matches(inner)) {
                    val url = style.citationUrls.getOrNull(inner.toInt() - 1)
                    if (url != null && (url.startsWith("https://", true) || url.startsWith("http://", true))) {
                        flushPlain(i)
                        val citation = SpanStyle(
                            color = style.accentColor,
                            fontSize = style.codeFontSize,
                            fontWeight = FontWeight.Medium,
                            baselineShift = BaselineShift(0.24f)
                        )
                        withLink(
                            LinkAnnotation.Url(
                                url = url,
                                styles = TextLinkStyles(style = citation),
                                linkInteractionListener = { onOpenUrl(url) }
                            )
                        ) { append("[$inner]") }
                        i = closeBracket + 1
                        plainStart = i
                        continue
                    }
                }
            }
        }

        // 5. Emphasis & strikethrough
        if (depth < MAX_INLINE_DEPTH) {
            if ((ch == '*' || ch == '_') && i + 2 < end && text[i + 1] == ch && text[i + 2] == ch) {
                val delim = "$ch$ch$ch"
                val closeIdx = findClosingDelimiter(text, i + 3, end, delim, requireWordBoundary = ch == '_')
                if (closeIdx > i + 3) {
                    flushPlain(i)
                    withStyle(SpanStyle(fontWeight = FontWeight.SemiBold, fontStyle = FontStyle.Italic)) {
                        appendMarkdownInlineRange(text, i + 3, closeIdx, style, onJumpToTime, onOpenUrl, depth + 1)
                    }
                    i = closeIdx + 3
                    plainStart = i
                    continue
                }
            }
            if ((ch == '*' || ch == '_') && i + 1 < end && text[i + 1] == ch) {
                val wordBoundaryOk = ch == '*' || i == start || !text[i - 1].isAsciiWord()
                if (wordBoundaryOk) {
                    val delim = "$ch$ch"
                    val closeIdx = findClosingDelimiter(text, i + 2, end, delim, requireWordBoundary = ch == '_')
                    val partial = openTail && closeIdx < 0 && (i + 2 == end || !text[i + 2].isWhitespace())
                    if (closeIdx > i + 2 || partial) {
                        flushPlain(i)
                        val contentEnd = when {
                            !partial -> closeIdx
                            i + 2 < end && text.last() == ch -> end - 1
                            else -> end
                        }
                        withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) {
                            appendMarkdownInlineRange(text, i + 2, contentEnd, style, onJumpToTime, onOpenUrl, depth + 1)
                        }
                        i = if (partial) end else closeIdx + 2
                        plainStart = i
                        continue
                    }
                }
            }
            if (ch == '~' && i + 1 < end && text[i + 1] == '~') {
                val closeIdx = findClosingDelimiter(text, i + 2, end, "~~", requireWordBoundary = false)
                if (closeIdx > i + 2) {
                    flushPlain(i)
                    withStyle(SpanStyle(textDecoration = TextDecoration.LineThrough)) {
                        appendMarkdownInlineRange(text, i + 2, closeIdx, style, onJumpToTime, onOpenUrl, depth + 1)
                    }
                    i = closeIdx + 2
                    plainStart = i
                    continue
                }
            }
            if (ch == '*' || ch == '_') {
                val wordBoundaryOk = ch == '*' || i == start || !text[i - 1].isAsciiWord()
                if (wordBoundaryOk && i + 1 < end && !text[i + 1].isWhitespace() && text[i + 1] != ch) {
                    val closeIdx = findClosingSingleEmphasis(text, i + 1, end, ch)
                    if (closeIdx > i + 1) {
                        flushPlain(i)
                        withStyle(SpanStyle(fontStyle = FontStyle.Italic)) {
                            appendMarkdownInlineRange(text, i + 1, closeIdx, style, onJumpToTime, onOpenUrl, depth + 1)
                        }
                        i = closeIdx + 1
                        plainStart = i
                        continue
                    }
                }
            }
        }

        // 6. Bare http(s) auto-link
        if (ch == 'h' && (text.startsWith("https://", i) || text.startsWith("http://", i))) {
            val prevOk = i == start || !text[i - 1].isAsciiWord()
            if (prevOk) {
                var urlEnd = i
                while (urlEnd < end && !text[urlEnd].isWhitespace() && text[urlEnd] != '<' && text[urlEnd] != '>') {
                    urlEnd += 1
                }
                while (urlEnd > i && text[urlEnd - 1] in setOf('.', ',', ';', ':', '!', '?', ')', ']', '。', '，', '；', '：', '！', '？')) {
                    urlEnd -= 1
                }
                val url = text.substring(i, urlEnd)
                if (url.length > 8 && isSafeMarkdownUrl(url)) {
                    flushPlain(i)
                    withLink(
                        LinkAnnotation.Url(
                            url = url,
                            styles = TextLinkStyles(style = linkSpanStyle),
                            linkInteractionListener = { onOpenUrl(url) }
                        )
                    ) {
                        append(url)
                    }
                    i = urlEnd
                    plainStart = i
                    continue
                }
            }
        }

        i += 1
    }

    flushPlain(end)
}

private fun Char.isAsciiWord(): Boolean =
    this in 'a'..'z' || this in 'A'..'Z' || this in '0'..'9' || this == '_'

private fun findClosingBackticks(text: String, start: Int, end: Int, count: Int): Int {
    var i = start
    while (i < end) {
        if (text[i] == '`') {
            var run = 1
            while (i + run < end && text[i + run] == '`') run += 1
            if (run == count) return i
            i += run
            continue
        }
        i += 1
    }
    return -1
}

private fun findInlineMathClosingDollar(text: String, start: Int, end: Int): Int {
    var i = start
    while (i < end) {
        val ch = text[i]
        if (ch == '\n') return -1
        if (ch == '\\' && i + 1 < end) {
            i += 2
            continue
        }
        if (ch == '$') {
            val prevNotSpace = i > start && !text[i - 1].isWhitespace()
            val nextNotWord = i + 1 >= end || (!text[i + 1].isAsciiWord() && text[i + 1] != '\\')
            if (prevNotSpace && nextNotWord) {
                return i
            }
            return -1
        }
        i += 1
    }
    return -1
}

private data class ParsedLink(
    val labelStart: Int,
    val labelEnd: Int,
    val url: String,
    val afterClose: Int
)

private fun parseMarkdownLink(text: String, openBracket: Int, end: Int): ParsedLink? {
    var i = openBracket + 1
    var bracketDepth = 0
    var closeBracket = -1
    while (i < end) {
        val ch = text[i]
        if (ch == '\\' && i + 1 < end) {
            i += 2
            continue
        }
        if (ch == '`') {
            val closeTick = text.indexOf('`', i + 1)
            if (closeTick in (i + 1) until end) {
                i = closeTick + 1
                continue
            }
        }
        if (ch == '[') {
            bracketDepth += 1
        } else if (ch == ']') {
            if (bracketDepth == 0) {
                closeBracket = i
                break
            }
            bracketDepth -= 1
        }
        i += 1
    }
    if (closeBracket <= openBracket + 1 || closeBracket + 1 >= end || text[closeBracket + 1] != '(') {
        return null
    }
    var j = closeBracket + 2
    var parenDepth = 0
    var closeParen = -1
    while (j < end) {
        val ch = text[j]
        if (ch == '\\' && j + 1 < end) {
            j += 2
            continue
        }
        if (ch == '\n') return null
        if (ch == '(') {
            parenDepth += 1
        } else if (ch == ')') {
            if (parenDepth == 0) {
                closeParen = j
                break
            }
            parenDepth -= 1
        }
        j += 1
    }
    if (closeParen <= closeBracket + 2) return null
    val rawDest = text.substring(closeBracket + 2, closeParen).trim()
    val url = rawDest
        .removePrefix("<")
        .substringBefore(">")
        .substringBefore(" \"")
        .substringBefore(" '")
        .trim()
    if (url.isEmpty()) return null
    return ParsedLink(
        labelStart = openBracket + 1,
        labelEnd = closeBracket,
        url = url,
        afterClose = closeParen + 1
    )
}

internal fun isSafeMarkdownUrl(url: String): Boolean {
    val lower = url.trim().lowercase()
    return lower.startsWith("https://") ||
        lower.startsWith("http://") ||
        lower.startsWith("mailto:") ||
        lower.startsWith("bilibili://")
}

private fun findClosingDelimiter(
    text: String,
    start: Int,
    end: Int,
    delimiter: String,
    requireWordBoundary: Boolean
): Int {
    if (start >= end || text[start].isWhitespace()) return -1
    var i = start
    while (i + delimiter.length <= end) {
        val ch = text[i]
        if (ch == '\\' && i + 1 < end) {
            i += 2
            continue
        }
        if (ch == '`') {
            val closeTick = text.indexOf('`', i + 1)
            if (closeTick in (i + 1) until end) {
                i = closeTick + 1
                continue
            }
        }
        if (text.startsWith(delimiter, i) && i > start && !text[i - 1].isWhitespace()) {
            val after = i + delimiter.length
            val boundaryOk = !requireWordBoundary || after >= end || !text[after].isAsciiWord()
            if (boundaryOk) return i
        }
        i += 1
    }
    return -1
}

private fun findClosingSingleEmphasis(
    text: String,
    start: Int,
    end: Int,
    marker: Char
): Int {
    var i = start
    while (i < end) {
        val ch = text[i]
        if (ch == '\\' && i + 1 < end) {
            i += 2
            continue
        }
        if (ch == '`') {
            val closeTick = text.indexOf('`', i + 1)
            if (closeTick in (i + 1) until end) {
                i = closeTick + 1
                continue
            }
        }
        if (ch == marker) {
            val prevNotMarker = i > start && text[i - 1] != marker && !text[i - 1].isWhitespace()
            val nextNotMarker = i + 1 >= end || text[i + 1] != marker
            val boundaryOk = marker == '*' || i + 1 >= end || !text[i + 1].isAsciiWord()
            if (prevNotMarker && nextNotMarker && boundaryOk) return i
        }
        i += 1
    }
    return -1
}
