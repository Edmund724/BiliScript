package com.biliscript.mobile.reader

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.indication
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.richmedia.INLINE_MATH_TAG
import com.biliscript.mobile.richmedia.MathText
import com.biliscript.mobile.richmedia.RichMediaBlockCard
import com.biliscript.mobile.richmedia.RichMediaSegment
import com.biliscript.mobile.richmedia.parseInlineMathToAnnotatedString
import com.biliscript.mobile.richmedia.splitRichMediaSegments
import com.biliscript.mobile.theme.BiliScriptRadius
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliScriptTouchMin
import com.biliscript.mobile.theme.BiliType
import com.biliscript.mobile.theme.LocalVisualPreferences
import com.biliscript.mobile.theme.ReaderIcons
import com.biliscript.mobile.theme.readingBody
import com.biliscript.mobile.theme.tabularNumberStyle
import com.biliscript.mobile.widgets.parseClockSeconds

@Composable
internal fun OverviewIntro(
    text: String,
    hasConclusion: Boolean,
    streaming: Boolean,
    action: (@Composable () -> Unit)? = null
) {
    val colors = BiliScriptTheme.colors
    val tag = if (streaming) "stream" else "summary"
    val modifier = Modifier.fillMaxWidth().testTag("reader_overview_summary_section")
    if (!hasConclusion) {
        Row(modifier, horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)) {
            OverviewText(
                text,
                tag,
                if (action != null) Modifier.weight(1f) else Modifier.fillMaxWidth(),
                streaming
            )
            action?.invoke()
        }
        return
    }

    val shape = RoundedCornerShape(BiliScriptRadius.md)
    val fade = streaming && !LocalVisualPreferences.current.reducedMotion
    var visible by remember { mutableStateOf(!fade) }
    LaunchedEffect(Unit) { visible = true }
    val alpha by animateFloatAsState(if (visible) 1f else 0f, tween(160), label = "conclusion")
    Box(
        modifier.background(colors.card.copy(alpha = alpha), shape)
            .border(1.dp, colors.border.copy(alpha = colors.border.alpha * alpha), shape)
    ) {
        Column(
            Modifier.padding(BiliScriptSpacing.item),
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
        ) {
            Row(
                modifier = Modifier.padding(end = BiliScriptTouchMin),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
            ) {
                Icon(ReaderIcons.lightbulb, null, tint = colors.accent, modifier = Modifier.size(19.dp))
                Text("核心结论", color = colors.textPrimary, style = BiliScriptTheme.typography.strongTitle)
            }
            OverviewText(text, tag, streaming = streaming)
        }
        if (action != null) {
            Box(Modifier.align(Alignment.TopEnd)) { action() }
        }
    }
}

@Composable
internal fun OverviewTime(seconds: Double, onJump: (Double) -> Unit, modifier: Modifier = Modifier) {
    val label = formatTimestampSeconds(seconds)
    val haptic = LocalHapticFeedback.current
    val color = BiliScriptTheme.colors.timeAccent
    val interaction = remember { MutableInteractionSource() }
    Box(
        modifier.sizeIn(minWidth = BiliScriptTouchMin, minHeight = BiliScriptTouchMin)
            .clickable(interactionSource = interaction, indication = null, role = Role.Button) {
                haptic.performHapticFeedback(HapticFeedbackType.SegmentTick)
                onJump(seconds)
            }
            .semantics { contentDescription = "跳转到 B 站 $label" },
        contentAlignment = Alignment.Center
    ) {
        Row(
            Modifier.clip(CircleShape).indication(interaction, LocalIndication.current)
                .padding(vertical = BiliScriptSpacing.detail).padding(end = BiliScriptSpacing.related),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(ReaderIcons.playArrow, null, tint = color, modifier = Modifier.size(19.dp))
            Text(label, style = tabularNumberStyle(BiliScriptTheme.typography.strongTitle), color = color, maxLines = 1)
        }
    }
}

@Composable
private fun OverviewQuoteCard(content: AnnotatedString, seconds: Double, onJump: (Double) -> Unit) {
    val colors = BiliScriptTheme.colors
    val quoted = buildAnnotatedString {
        append("“")
        append(content)
        append("”")
    }
    Row(
        Modifier.fillMaxWidth().testTag("reader_overview_quote").drawBehind {
            drawRoundRect(colors.border, size = Size(2.dp.toPx(), size.height), cornerRadius = CornerRadius(2.dp.toPx()))
        }.padding(start = BiliScriptSpacing.item),
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related),
        verticalAlignment = Alignment.CenterVertically
    ) {
        MathText(quoted, Modifier.weight(1f), color = colors.textSecondary, style = MaterialTheme.typography.bodyMedium)
        OverviewTime(seconds, onJump)
    }
}

@Composable
private fun OverviewBlockQuote(content: AnnotatedString) {
    val colors = BiliScriptTheme.colors
    Row(
        Modifier.fillMaxWidth().drawBehind {
            drawRoundRect(colors.border, size = Size(2.dp.toPx(), size.height), cornerRadius = CornerRadius(2.dp.toPx()))
        }.padding(start = BiliScriptSpacing.item)
    ) {
        MathText(content, color = colors.textSecondary, style = MaterialTheme.typography.bodyMedium)
    }
}

private val paragraphBreak = Regex("""\n(?:[ \t]*\n)+|\n(?=[-•] )""")
private val bullet = Regex("""^[-•] +""")
private val eventPattern = Regex("""^(\d{4}(?:-\d{2}(?:-\d{2})?)?)\s+([^：:\n]+)[：:]\s*(.+)$""")
private val emphasis = Regex("""\*\*([^*\n]+)\*\*""")
private val chapterBullet = Regex("""^(\s*)[-•]\s+(.+)$""")
private val chapterQuoteLine = Regex("""^>\s?(.*)$""")
private val chapterQuoteTimestamp = Regex("""^\[(\d{1,2}:\d{2}(?::\d{2})?)\]\s*([\s\S]*)$""")

private data class TimelineEntry(val date: String, val title: String, val text: String, val day: String)

private fun parseEvent(text: String): TimelineEntry? {
    val (date, title, detail) = eventPattern.matchEntire(text)?.destructured ?: return null
    if (title.isBlank() || detail.isBlank()) return null
    val day = (date + "-01-01").take(10)
    val year = day.substring(0, 4).toInt()
    val daysInMonth = when (day.substring(5, 7).toInt()) {
        2 -> if (year % 4 == 0 && (year % 100 != 0 || year % 400 == 0)) 29 else 28
        4, 6, 9, 11 -> 30
        in 1..12 -> 31
        else -> return null
    }
    if (day.substring(8).toInt() !in 1..daysInMonth) return null
    return TimelineEntry(date, title.trim(), detail.trim(), day)
}

private sealed interface ArticleBlock {
    data class Paragraph(
        val text: AnnotatedString,
        val listLevel: Int? = null
    ) : ArticleBlock
    data class Timeline(val entries: List<TimelineEntry>) : ArticleBlock
    data class Media(val block: RichMediaSegment.Block) : ArticleBlock
    data class QuoteCard(val content: AnnotatedString, val seconds: Double) : ArticleBlock
    data class BlockQuote(val content: AnnotatedString) : ArticleBlock
}

private data class InlineOptions(
    val style: TextStyle,
    val allowItalic: Boolean = false,
    val maxHighlights: Int? = null,
    val maxHighlightChars: Int? = null
)

private fun buildInline(text: String, options: InlineOptions): AnnotatedString {
    val source = parseInlineMathToAnnotatedString(text, options.style.fontSize)
    val protectedRanges = source.spanStyles.filter { it.item.fontFamily == BiliType.code } +
        source.getStringAnnotations(INLINE_MATH_TAG, 0, source.length)
    val content = source.text
    val pattern = if (options.allowItalic) {
        Regex("""\*\*([^*\n]+)\*\*|\*([^*\n]+)\*""")
    } else {
        emphasis
    }
    return buildAnnotatedString {
        var cursor = 0
        var highlights = 0
        for (match in pattern.findAll(content)) {
            val start = match.range.first
            val end = match.range.last + 1
            if (protectedRanges.any { it.start < end && it.end > start }) continue
            if (start < cursor) continue
            val bold = match.groups[1] != null
            append(source.subSequence(cursor, start))
            if (bold) {
                val inner = match.groupValues[1]
                val canHighlight = options.maxHighlights?.let { highlights < it } ?: true
                val withinChars = options.maxHighlightChars?.let { inner.length <= it } ?: true
                if (options.maxHighlights != null && (!canHighlight || !withinChars)) {
                    append(source.subSequence(start + 2, end - 2))
                } else {
                    val mark = length
                    withStyle(SpanStyle(fontWeight = BiliType.strong)) {
                        append(source.subSequence(start + 2, end - 2))
                    }
                    if (canHighlight) {
                        addStringAnnotation("highlight", "", mark, length)
                        highlights++
                    }
                }
            } else {
                withStyle(SpanStyle(fontStyle = FontStyle.Italic)) {
                    append(source.subSequence(start + 1, end - 1))
                }
            }
            cursor = end
        }
        if (cursor < content.length) {
            append(source.subSequence(cursor, content.length))
        }
    }
}

private fun summaryBlocks(
    text: String,
    streaming: Boolean,
    style: TextStyle
): List<ArticleBlock> {
    val blocks = mutableListOf<ArticleBlock>()
    fun paragraph(line: String, listItem: Boolean) {
        val annotated = buildInline(
            line,
            InlineOptions(
                style = style,
                allowItalic = false,
                maxHighlights = 2,
                maxHighlightChars = 32
            )
        )
        blocks.add(ArticleBlock.Paragraph(annotated, if (listItem) 0 else null))
    }
    for (segment in splitRichMediaSegments(text, isStreaming = streaming)) {
        if (segment is RichMediaSegment.Block) {
            blocks.add(ArticleBlock.Media(segment))
            continue
        }
        val events = mutableListOf<TimelineEntry>()
        fun finishEvents() {
            if (events.size >= 3 && events.zipWithNext().all { (a, b) -> a.day < b.day }) {
                blocks.add(ArticleBlock.Timeline(events.toList()))
            } else {
                events.forEach { paragraph("${it.date} ${it.title}：${it.text}", true) }
            }
            events.clear()
        }
        for (line in (segment as RichMediaSegment.Text).content.trim().split(paragraphBreak)) {
            if (line.isBlank()) continue
            val listItem = bullet.containsMatchIn(line)
            val body = line.replaceFirst(bullet, "")
            val event = if (listItem) parseEvent(body.replace("**", "")) else null
            if (event != null) {
                events.add(event)
            } else {
                finishEvents()
                paragraph(body, listItem)
            }
        }
        finishEvents()
    }
    return blocks
}

private fun chapterBlocks(
    text: String,
    streaming: Boolean,
    style: TextStyle,
    maxTimestampSeconds: Double
): List<ArticleBlock> {
    val blocks = mutableListOf<ArticleBlock>()
    fun inline(value: String) = buildInline(
        value,
        InlineOptions(style = style, allowItalic = true)
    )
    fun paragraph(value: String, level: Int? = null) {
        blocks.add(ArticleBlock.Paragraph(inline(value), level))
    }
    fun addListItems(items: List<Pair<Int, String>>) {
        var index = 0
        while (index < items.size) {
            val (level, rawText) = items[index]
            val firstEvent = if (level == 0) parseEvent(rawText.replace("**", "")) else null
            if (firstEvent != null) {
                val run = mutableListOf(firstEvent)
                var next = index + 1
                while (next < items.size && items[next].first == 0) {
                    val event = parseEvent(items[next].second.replace("**", "")) ?: break
                    run.add(event)
                    next += 1
                }
                if (run.size >= 3 && run.zipWithNext().all { (a, b) -> a.day < b.day }) {
                    blocks.add(ArticleBlock.Timeline(run.toList()))
                    index = next
                    continue
                }
            }
            paragraph(rawText, level)
            index += 1
        }
    }
    for (segment in splitRichMediaSegments(text, isStreaming = streaming)) {
        if (segment is RichMediaSegment.Block) {
            blocks.add(ArticleBlock.Media(segment))
            continue
        }
        val lines = (segment as RichMediaSegment.Text).content.replace("\r\n", "\n").split("\n")
        var index = 0
        while (index < lines.size) {
            val rawLine = lines[index]
            val line = rawLine.trim()
            if (line.isEmpty()) {
                index += 1
                continue
            }
            if (chapterQuoteLine.matches(line)) {
                val quoteLines = mutableListOf<String>()
                while (index < lines.size) {
                    val match = chapterQuoteLine.matchEntire(lines[index].trim()) ?: break
                    quoteLines.add(match.groupValues[1])
                    index += 1
                }
                val joined = quoteLines.joinToString("\n").trim()
                if (joined.isNotEmpty()) {
                    val timestamp = chapterQuoteTimestamp.matchEntire(joined)
                    val seconds = timestamp?.let { parseClockSeconds(it.groupValues[1]) }
                    val content = timestamp?.groupValues?.get(2)?.trim().orEmpty()
                    val inRange = maxTimestampSeconds <= 0.0 || (seconds != null && seconds <= maxTimestampSeconds)
                    if (seconds != null && content.isNotEmpty() && inRange) {
                        blocks.add(ArticleBlock.QuoteCard(inline(content), seconds))
                    } else {
                        blocks.add(ArticleBlock.BlockQuote(inline(joined)))
                    }
                }
                continue
            }
            val listMatch = chapterBullet.matchEntire(rawLine)
            if (listMatch != null) {
                val items = mutableListOf<Pair<Int, String>>()
                while (index < lines.size) {
                    val candidate = chapterBullet.matchEntire(lines[index]) ?: break
                    val indent = candidate.groupValues[1].replace("\t", "  ").length
                    items.add((indent / 2) to candidate.groupValues[2].trim())
                    index += 1
                }
                addListItems(items)
                continue
            }
            val paragraphLines = mutableListOf<String>()
            while (index < lines.size) {
                val candidateRaw = lines[index]
                val candidate = candidateRaw.trim()
                if (
                    candidate.isEmpty() ||
                    chapterQuoteLine.matches(candidate) ||
                    chapterBullet.matches(candidateRaw)
                ) {
                    break
                }
                paragraphLines.add(candidate)
                index += 1
            }
            if (paragraphLines.isNotEmpty()) {
                paragraph(paragraphLines.joinToString("\n"))
            }
        }
    }
    return blocks
}

private fun articleBlocks(
    text: String,
    streaming: Boolean,
    style: TextStyle,
    chapterMarkdown: Boolean,
    maxTimestampSeconds: Double
): List<ArticleBlock> {
    return if (chapterMarkdown) {
        chapterBlocks(text, streaming, style, maxTimestampSeconds)
    } else {
        summaryBlocks(text, streaming, style)
    }
}

@Composable
internal fun OverviewText(
    text: String,
    tag: String,
    modifier: Modifier = Modifier,
    streaming: Boolean = false,
    style: TextStyle = MaterialTheme.typography.bodyLarge,
    color: Color = BiliScriptTheme.colors.textPrimary,
    chapterMarkdown: Boolean = false,
    maxTimestampSeconds: Double = 0.0,
    onJumpToSeconds: ((Double) -> Unit)? = null
) {
    val blocks = remember(text, streaming, style, chapterMarkdown, maxTimestampSeconds) {
        articleBlocks(text, streaming, style, chapterMarkdown, maxTimestampSeconds)
    }
    Column(modifier, verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)) {
        blocks.forEachIndexed { index, block ->
            when (block) {
                is ArticleBlock.Paragraph -> Row(
                    Modifier.padding(start = ((block.listLevel ?: 0) * 14).dp)
                ) {
                    if (block.listLevel != null) {
                        Text(if (block.listLevel == 0) "•  " else "◦  ", style = style, color = color)
                    }
                    MarkedText(block.text.readingBody(), style, color, Modifier.testTag("reader_overview_${tag}_text_$index"))
                }
                is ArticleBlock.Media -> RichMediaBlockCard(
                    spec = block.block.spec,
                    modifier = Modifier.fillMaxWidth().testTag("reader_overview_${tag}_block_$index")
                )
                is ArticleBlock.Timeline -> Timeline(block.entries, style)
                is ArticleBlock.QuoteCard -> OverviewQuoteCard(
                    content = block.content,
                    seconds = block.seconds,
                    onJump = onJumpToSeconds ?: {}
                )
                is ArticleBlock.BlockQuote -> OverviewBlockQuote(block.content)
            }
        }
    }
}

@Composable
private fun MarkedText(text: AnnotatedString, style: TextStyle, color: Color, modifier: Modifier) {
    val marks = remember(text) { text.getStringAnnotations("highlight", 0, text.length) }
    if (marks.isEmpty()) {
        MathText(text, modifier, style = style, color = color)
        return
    }
    val fill = BiliScriptTheme.colors.accent.copy(alpha = 0.18f)
    var layout by remember(text) { mutableStateOf<TextLayoutResult?>(null) }
    MathText(
        text, style = style, color = color, onTextLayout = { layout = it },
        modifier = modifier.drawBehind {
            val result = layout ?: return@drawBehind
            for (mark in marks) {
                val first = result.getLineForOffset(mark.start)
                val last = result.getLineForOffset(mark.end - 1)
                for (line in first..last) {
                    val start = result.getBoundingBox(maxOf(mark.start, result.getLineStart(line)))
                    val end = result.getBoundingBox(minOf(mark.end, result.getLineEnd(line)) - 1)
                    val left = minOf(start.left, end.left)
                    val right = maxOf(start.right, end.right)
                    drawRoundRect(fill, Offset(left, start.center.y), Size(right - left, start.height * 0.42f), CornerRadius(2.dp.toPx()))
                }
            }
        }
    )
}

@Composable
private fun Timeline(entries: List<TimelineEntry>, style: TextStyle) {
    val colors = BiliScriptTheme.colors
    val dateStyle = tabularNumberStyle(MaterialTheme.typography.labelLarge)
    Column(Modifier.fillMaxWidth().testTag("reader_overview_timeline")) {
        entries.forEachIndexed { index, entry ->
            Column(
                Modifier.fillMaxWidth().drawBehind {
                    val x = 8.dp.toPx()
                    val y = dateStyle.lineHeight.toPx() / 2
                    val space = 8.dp.toPx()
                    val dash = PathEffect.dashPathEffect(floatArrayOf(3.dp.toPx(), 3.dp.toPx()))
                    fun connector(from: Float, to: Float) {
                        drawLine(colors.accent.copy(alpha = 0.55f), Offset(x, from), Offset(x, to), 1.dp.toPx(), pathEffect = dash)
                    }
                    if (index > 0) connector(0f, y - space)
                    if (index < entries.lastIndex) connector(y + space, size.height)
                    drawCircle(colors.accent, 4.5.dp.toPx(), Offset(x, y), style = Stroke(1.dp.toPx()))
                    drawCircle(colors.accent, 2.5.dp.toPx(), Offset(x, y))
                }.padding(start = BiliScriptSpacing.section, bottom = if (index < entries.lastIndex) BiliScriptSpacing.item else 0.dp),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
            ) {
                Text(entry.date, color = colors.textSecondary, style = dateStyle)
                MathText(
                    remember(entry.title) { parseInlineMathToAnnotatedString(entry.title) },
                    color = colors.textPrimary,
                    style = BiliScriptTheme.typography.strongTitle
                )
                MathText(
                    remember(entry.text) { parseInlineMathToAnnotatedString(entry.text) }.readingBody(),
                    color = colors.textPrimary,
                    style = style
                )
            }
        }
    }
}
