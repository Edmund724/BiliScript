package com.biliscript.android.ui.reader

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
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Lightbulb
import androidx.compose.material.icons.outlined.PlayArrow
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
import androidx.compose.ui.unit.dp
import com.biliscript.android.ui.navigation.formatTimestampSeconds
import com.biliscript.android.ui.richmedia.RichMediaBlockCard
import com.biliscript.android.ui.richmedia.RichMediaSegment
import com.biliscript.android.ui.richmedia.parseInlineMathToAnnotatedString
import com.biliscript.android.ui.richmedia.splitRichMediaSegments
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.BiliType
import com.biliscript.android.ui.theme.rememberBiliReducedMotionEnabled
import com.biliscript.android.ui.theme.tabularNumberStyle
import java.time.LocalDate

@Composable
internal fun OverviewIntro(
    text: String,
    hasConclusion: Boolean,
    streaming: Boolean,
    onCancel: (() -> Unit)? = null
) {
    val colors = BiliScriptTheme.colors
    val tag = if (streaming) "stream" else "summary"
    val modifier = Modifier.fillMaxWidth().testTag("reader_overview_summary_section")
    if (!hasConclusion) {
        Row(modifier, horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)) {
            OverviewText(text, tag, Modifier.weight(1f), streaming)
            if (onCancel != null) OverviewStop(false, onCancel)
        }
        return
    }

    val shape = RoundedCornerShape(BiliScriptRadius.md)
    val fade = streaming && !rememberBiliReducedMotionEnabled()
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
                Icon(Icons.Outlined.Lightbulb, null, tint = colors.accent, modifier = Modifier.size(19.dp))
                Text("核心结论", color = colors.textPrimary, style = BiliScriptTheme.typography.strongTitle)
            }
            OverviewText(text, tag, streaming = streaming)
        }
        if (onCancel != null) {
            Box(Modifier.align(Alignment.TopEnd)) { OverviewStop(false, onCancel) }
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
                haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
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
            Icon(Icons.Outlined.PlayArrow, null, tint = color, modifier = Modifier.size(19.dp))
            Text(label, style = tabularNumberStyle(BiliScriptTheme.typography.strongTitle), color = color, maxLines = 1)
        }
    }
}

@Composable
internal fun OverviewExcerpt(content: String, seconds: Double, onJump: (Double) -> Unit) {
    val colors = BiliScriptTheme.colors
    Row(
        Modifier.fillMaxWidth().testTag("reader_overview_quote").drawBehind {
            drawRoundRect(colors.border, size = Size(2.dp.toPx(), size.height), cornerRadius = CornerRadius(2.dp.toPx()))
        }.padding(start = BiliScriptSpacing.item),
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text("“$content”", Modifier.weight(1f), color = colors.textSecondary, style = MaterialTheme.typography.bodyMedium)
        OverviewTime(seconds, onJump)
    }
}

private val paragraphBreak = Regex("""\n(?:[ \t]*\n)+|\n(?=[-•] )""")
private val bullet = Regex("""^[-•] +""")
private val eventPattern = Regex("""^(\d{4}(?:-\d{2}(?:-\d{2})?)?)\s+([^：:\n]+)[：:]\s*(.+)$""")
private val emphasis = Regex("""\*\*([^*\n]+)\*\*""")

private data class TimelineEntry(val date: String, val title: String, val text: String, val day: LocalDate)

private fun parseEvent(text: String): TimelineEntry? {
    val (date, title, detail) = eventPattern.matchEntire(text)?.destructured ?: return null
    if (title.isBlank() || detail.isBlank()) return null
    val day = runCatching { LocalDate.parse((date + "-01-01").take(10)) }.getOrNull() ?: return null
    return TimelineEntry(date, title.trim(), detail.trim(), day)
}

private sealed interface ArticleBlock {
    data class Paragraph(val text: AnnotatedString, val listItem: Boolean) : ArticleBlock
    data class Timeline(val entries: List<TimelineEntry>) : ArticleBlock
    data class Media(val block: RichMediaSegment.Block) : ArticleBlock
}

private fun articleBlocks(text: String, streaming: Boolean, style: TextStyle, color: Color, accent: Color) = buildList<ArticleBlock> {
    var remainingMarks = 2
    fun paragraph(line: String, listItem: Boolean) {
        val source = parseInlineMathToAnnotatedString(line, color, accent, style.fontSize)
        val annotated = buildAnnotatedString {
            var cursor = 0
            for (match in emphasis.findAll(source.text)) {
                val start = match.range.first
                val end = match.range.last + 1
                if (source.spanStyles.any { it.item.fontFamily == BiliType.code && it.start < end && it.end > start }) continue
                append(source.subSequence(cursor, start))
                val mark = length
                append(source.subSequence(start + 2, end - 2))
                if (remainingMarks > 0 && length - mark <= 32) {
                    addStyle(SpanStyle(fontWeight = BiliType.strong), mark, length)
                    addStringAnnotation("highlight", "", mark, length)
                    remainingMarks--
                }
                cursor = end
            }
            append(source.subSequence(cursor, source.length))
        }
        add(ArticleBlock.Paragraph(annotated, listItem))
    }
    for (segment in splitRichMediaSegments(text, isStreaming = streaming)) {
        if (segment is RichMediaSegment.Block) {
            add(ArticleBlock.Media(segment))
            continue
        }
        val events = mutableListOf<TimelineEntry>()
        fun finishEvents() {
            if (events.size >= 3 && events.zipWithNext().all { (a, b) -> a.day < b.day }) {
                add(ArticleBlock.Timeline(events.toList()))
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
}

@Composable
internal fun OverviewText(
    text: String,
    tag: String,
    modifier: Modifier = Modifier,
    streaming: Boolean = false,
    style: TextStyle = MaterialTheme.typography.bodyLarge,
    color: Color = BiliScriptTheme.colors.textPrimary
) {
    val accent = BiliScriptTheme.colors.accent
    val blocks = remember(text, streaming, style, color, accent) { articleBlocks(text, streaming, style, color, accent) }
    Column(modifier, verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)) {
        blocks.forEachIndexed { index, block ->
            when (block) {
                is ArticleBlock.Paragraph -> Row {
                    if (block.listItem) Text("•  ", style = style, color = color)
                    MarkedText(block.text, style, color, Modifier.testTag("reader_overview_${tag}_text_$index"))
                }
                is ArticleBlock.Media -> RichMediaBlockCard(
                    spec = block.block.spec,
                    modifier = Modifier.fillMaxWidth().testTag("reader_overview_${tag}_block_$index")
                )
                is ArticleBlock.Timeline -> Timeline(block.entries, style)
            }
        }
    }
}

@Composable
private fun MarkedText(text: AnnotatedString, style: TextStyle, color: Color, modifier: Modifier) {
    val marks = remember(text) { text.getStringAnnotations("highlight", 0, text.length) }
    if (marks.isEmpty()) {
        Text(text, modifier, style = style, color = color)
        return
    }
    val fill = BiliScriptTheme.colors.accent.copy(alpha = 0.18f)
    var layout by remember(text) { mutableStateOf<TextLayoutResult?>(null) }
    Text(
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
                Text(entry.title, color = colors.textPrimary, style = BiliScriptTheme.typography.strongTitle)
                Text(entry.text, color = colors.textPrimary, style = style)
            }
        }
    }
}
