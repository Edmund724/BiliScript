package com.biliscript.android.ui.richmedia

import androidx.compose.foundation.text.appendInlineContent
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.TextUnit
import com.biliscript.android.ui.theme.BiliType

internal const val INLINE_MATH_TAG = "biliscript-math"
private val FENCE_OPEN_REGEX = Regex("^ {0,3}(`{3,})([^\\n`]*)$")
private val MATH_FENCE_LANGS = setOf("math", "latex", "katex")
private val CURRENCY_OR_NUMBER_REGEX = Regex("^[\\d,.]+(?:\\s*[a-zA-Z]+)?$")

private fun Char.isMathWord(): Boolean =
    this in 'a'..'z' || this in 'A'..'Z' || this in '0'..'9' || this == '_'

internal fun inlineMathEnd(text: String, open: Int, start: Int, end: Int): Int {
    if (open > start && (text[open - 1].isMathWord() || text[open - 1] in "$\\")) return -1
    if (open + 1 >= end || text[open + 1].isWhitespace() || text[open + 1] == '$') return -1
    var i = open + 1
    while (i < end) {
        when (text[i]) {
            '\n', '\r' -> return -1
            '\\' -> {
                if (i + 1 < end && text[i + 1] in "\r\n") return -1
                i += 2
            }
            '$' -> {
                if (text[i - 1].isWhitespace()) return -1
                if (i + 1 < end && (text[i + 1].isMathWord() || text[i + 1] in "$\\")) return -1
                return if (CURRENCY_OR_NUMBER_REGEX.matches(text.substring(open + 1, i))) -1 else i
            }
            else -> i++
        }
    }
    return -1
}

internal fun AnnotatedString.Builder.appendFormula(tex: String) {
    val start = length
    appendInlineContent(tex, "\$$tex\$")
    addStringAnnotation(INLINE_MATH_TAG, tex, start, length)
}

internal fun parseInlineMathToAnnotatedString(
    text: String,
    codeFontSize: TextUnit = TextUnit.Unspecified
): AnnotatedString = buildAnnotatedString {
    var i = 0
    while (i < text.length) {
        when (text[i]) {
            '\\' -> if (text.getOrNull(i + 1) == '$') {
                append('$')
                i += 2
                continue
            }
            '`' -> {
                var body = i + 1
                while (text.getOrNull(body) == '`') body++
                val close = text.indexOf(text.substring(i, body), body)
                if (close >= body) {
                    withStyle(SpanStyle(fontFamily = BiliType.code, fontSize = codeFontSize)) {
                        append(text.substring(body, close))
                    }
                    i = close + body - i
                    continue
                }
            }
            '$' -> {
                val close = inlineMathEnd(text, i, 0, text.length)
                if (close != -1) {
                    appendFormula(text.substring(i + 1, close))
                    i = close + 1
                    continue
                }
            }
        }
        append(text[i++])
    }
}

private data class FenceOpening(
    val markerLength: Int,
    val lang: String
)

private fun parseFenceOpening(line: String): FenceOpening? {
    val match = FENCE_OPEN_REGEX.matchEntire(line) ?: return null
    val marker = match.groupValues[1]
    val info = match.groupValues[2].trim()
    val lang = info.split(Regex("\\s+")).firstOrNull()?.lowercase().orEmpty()
    return FenceOpening(markerLength = marker.length, lang = lang)
}

private fun isFenceClosing(line: String, markerLength: Int): Boolean {
    val match = FENCE_OPEN_REGEX.matchEntire(line) ?: return false
    return match.groupValues[1].length >= markerLength && match.groupValues[2].trim().isEmpty()
}

internal fun fenceLangToRichMediaKind(lang: String): RichMediaKind? = when {
    lang == "mermaid" -> RichMediaKind.MERMAID
    lang == "svg" -> RichMediaKind.SVG
    lang in MATH_FENCE_LANGS -> RichMediaKind.MATH
    else -> null
}

fun splitRichMediaSegments(
    markdown: String,
    isStreaming: Boolean = false
): List<RichMediaSegment> {
    if (markdown.isEmpty()) return emptyList()

    val normalized = markdown.replace("\r\n", "\n").replace("\r", "\n")
    val lines = normalized.split("\n")
    val segments = mutableListOf<RichMediaSegment>()
    val textLines = mutableListOf<String>()

    fun flushText() {
        if (textLines.isEmpty()) return
        val content = textLines.joinToString("\n")
        textLines.clear()
        if (content.isNotBlank()) {
            val prev = segments.lastOrNull()
            if (prev is RichMediaSegment.Text) {
                segments[segments.lastIndex] = RichMediaSegment.Text("${prev.content}\n$content")
            } else {
                segments.add(RichMediaSegment.Text(content))
            }
        }
    }

    var index = 0
    while (index < lines.size) {
        val rawLine = lines[index]
        val opening = parseFenceOpening(rawLine)
        if (opening != null) {
            var closing = -1
            for (candidate in (index + 1) until lines.size) {
                if (isFenceClosing(lines[candidate], opening.markerLength)) {
                    closing = candidate
                    break
                }
            }
            val richKind = fenceLangToRichMediaKind(opening.lang)
            if (richKind == null) {
                val endIndex = if (closing >= 0) closing else lines.lastIndex
                for (k in index..endIndex) {
                    textLines.add(lines[k])
                }
                index = endIndex + 1
                continue
            }
            if (closing >= 0) {
                val body = lines.subList(index + 1, closing).joinToString("\n").trim()
                flushText()
                segments.add(
                    RichMediaSegment.Block(
                        RichMediaBlockSpec(kind = richKind, source = body, closed = true)
                    )
                )
                index = closing + 1
                continue
            }
            if (isStreaming) {
                val body = lines.subList(index + 1, lines.size).joinToString("\n").trim()
                flushText()
                segments.add(
                    RichMediaSegment.Block(
                        RichMediaBlockSpec(kind = richKind, source = body, closed = false)
                    )
                )
                break
            }
            for (k in index until lines.size) {
                textLines.add(lines[k])
            }
            break
        }

        val trimmed = rawLine.trim()
        if (trimmed.startsWith("$$")) {
            if (trimmed.length >= 4 && trimmed.endsWith("$$")) {
                val inner = trimmed.substring(2, trimmed.length - 2).trim()
                if (inner.isNotEmpty()) {
                    flushText()
                    segments.add(
                        RichMediaSegment.Block(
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
                flushText()
                segments.add(
                    RichMediaSegment.Block(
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
                flushText()
                segments.add(
                    RichMediaSegment.Block(
                        RichMediaBlockSpec(kind = RichMediaKind.MATH, source = inner, closed = false)
                    )
                )
                break
            }
        }

        if (rawLine.contains("$$") && splitInlineDoubleDollarLine(rawLine, isStreaming, textLines, ::flushText, segments)) {
            index += 1
            continue
        }

        textLines.add(rawLine)
        index += 1
    }

    flushText()
    return segments
}

private fun splitInlineDoubleDollarLine(
    line: String,
    isStreaming: Boolean,
    textLines: MutableList<String>,
    flushText: () -> Unit,
    segments: MutableList<RichMediaSegment>
): Boolean {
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
    if (matches.isEmpty()) return false

    var cursor = 0
    for ((start, end, closed) in matches) {
        if (start > cursor) {
            val before = line.substring(cursor, start)
            if (before.isNotBlank()) {
                textLines.add(before.trimEnd())
            }
        }
        val inner = if (closed) {
            line.substring(start + 2, end - 2).trim()
        } else {
            line.substring(start + 2).trim()
        }
        flushText()
        segments.add(
            RichMediaSegment.Block(
                RichMediaBlockSpec(kind = RichMediaKind.MATH, source = inner, closed = closed)
            )
        )
        cursor = end
    }
    if (cursor < line.length) {
        val tail = line.substring(cursor)
        if (tail.isNotBlank()) {
            textLines.add(tail.trimStart())
        }
    }
    return true
}
