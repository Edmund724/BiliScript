package com.biliscript.android.ui.richmedia

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.BaselineShift
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.em

private val FENCE_OPEN_REGEX = Regex("^ {0,3}(`{3,})([^\\n`]*)$")
private val CURRENCY_OR_NUMBER_REGEX = Regex("^[\\d,.]+(?:\\s*[a-zA-Z]+)?$")
private val INLINE_MATH_REGEX = Regex("(^|[^\\w$\\\\])\\$([^\\s$](?:[^$\\n]*?[^\\s$])?)\\$(?!\\w)")
private val COMPLEX_MATH_COMMAND_REGEX = Regex(
    "\\\\(?:begin|end|matrix|pmatrix|bmatrix|vmatrix|cases|aligned|array|stackrel|overset|underset)\\b"
)

private val MATH_FENCE_LANGS = setOf("math", "latex", "katex")

private val TEX_SYMBOLS = mapOf(
    "alpha" to "α",
    "beta" to "β",
    "gamma" to "γ",
    "delta" to "δ",
    "epsilon" to "ε",
    "varepsilon" to "ε",
    "zeta" to "ζ",
    "eta" to "η",
    "theta" to "θ",
    "vartheta" to "ϑ",
    "iota" to "ι",
    "kappa" to "κ",
    "lambda" to "λ",
    "mu" to "μ",
    "nu" to "ν",
    "xi" to "ξ",
    "pi" to "π",
    "varpi" to "ϖ",
    "rho" to "ρ",
    "varrho" to "ϱ",
    "sigma" to "σ",
    "varsigma" to "ς",
    "tau" to "τ",
    "upsilon" to "υ",
    "phi" to "φ",
    "varphi" to "φ",
    "chi" to "χ",
    "psi" to "ψ",
    "omega" to "ω",
    "Gamma" to "Γ",
    "Delta" to "Δ",
    "Theta" to "Θ",
    "Lambda" to "Λ",
    "Xi" to "Ξ",
    "Pi" to "Π",
    "Sigma" to "Σ",
    "Upsilon" to "Υ",
    "Phi" to "Φ",
    "Psi" to "Ψ",
    "Omega" to "Ω",
    "le" to "≤",
    "leq" to "≤",
    "ge" to "≥",
    "geq" to "≥",
    "ne" to "≠",
    "neq" to "≠",
    "approx" to "≈",
    "equiv" to "≡",
    "sim" to "∼",
    "simeq" to "≃",
    "cong" to "≅",
    "propto" to "∝",
    "pm" to "±",
    "mp" to "∓",
    "times" to "×",
    "cdot" to "·",
    "div" to "÷",
    "infty" to "∞",
    "to" to "→",
    "rightarrow" to "→",
    "leftarrow" to "←",
    "gets" to "←",
    "leftrightarrow" to "↔",
    "Rightarrow" to "⇒",
    "implies" to "⇒",
    "Leftarrow" to "⇐",
    "Leftrightarrow" to "⇔",
    "iff" to "⇔",
    "mapsto" to "↦",
    "in" to "∈",
    "notin" to "∉",
    "ni" to "∋",
    "subset" to "⊂",
    "subseteq" to "⊆",
    "supset" to "⊃",
    "supseteq" to "⊇",
    "cup" to "∪",
    "cap" to "∩",
    "emptyset" to "∅",
    "varnothing" to "∅",
    "sum" to "∑",
    "prod" to "∏",
    "int" to "∫",
    "iint" to "∬",
    "oint" to "∮",
    "partial" to "∂",
    "nabla" to "∇",
    "forall" to "∀",
    "exists" to "∃",
    "neg" to "¬",
    "lnot" to "¬",
    "land" to "∧",
    "wedge" to "∧",
    "lor" to "∨",
    "vee" to "∨",
    "oplus" to "⊕",
    "otimes" to "⊗",
    "perp" to "⊥",
    "parallel" to "∥",
    "angle" to "∠",
    "degree" to "°",
    "circ" to "∘",
    "dots" to "…",
    "ldots" to "…",
    "cdots" to "…",
    "vdots" to "⋮",
    "ddots" to "⋱",
    "ell" to "ℓ",
    "hbar" to "ℏ",
    "Re" to "ℜ",
    "Im" to "ℑ",
    "aleph" to "ℵ",
    "langle" to "⟨",
    "rangle" to "⟩",
    "lfloor" to "⌊",
    "rfloor" to "⌋",
    "lceil" to "⌈",
    "rceil" to "⌉",
    "quad" to " ",
    "qquad" to "  "
)

private val ACCENT_ARROWS = setOf("→", "←", "↔", "⇒", "⇐", "⇔", "↦")

private val UPRIGHT_FUNCTIONS = setOf(
    "sin", "cos", "tan", "cot", "sec", "csc",
    "arcsin", "arccos", "arctan", "sinh", "cosh", "tanh",
    "log", "ln", "exp", "lim", "max", "min", "arg", "det",
    "dim", "gcd", "sup", "inf", "mod", "Pr", "ker", "deg"
)

private val BLACKBOARD_BOLD = mapOf(
    'R' to "ℝ",
    'N' to "ℕ",
    'Z' to "ℤ",
    'Q' to "ℚ",
    'C' to "ℂ",
    'H' to "ℍ",
    'P' to "ℙ",
    'E' to "𝔼"
)

private val ACCENT_MARKS = mapOf(
    "hat" to "\u0302",
    "bar" to "\u0304",
    "overline" to "\u0304",
    "vec" to "\u20D7",
    "tilde" to "\u0303",
    "dot" to "\u0307"
)

fun hasComplexInlineMath(tex: String): Boolean {
    val trimmed = tex.trim()
    if (trimmed.isEmpty()) return false
    if (COMPLEX_MATH_COMMAND_REGEX.containsMatchIn(trimmed)) return true
    val firstFrac = trimmed.indexOf("\\frac")
    if (firstFrac >= 0 && trimmed.indexOf("\\frac", firstFrac + 5) >= 0) {
        return true
    }
    return false
}

internal data class ComplexInlineMathSpan(
    val start: Int,
    val end: Int,
    val tex: String
)

private fun Char.isMathAsciiWord(): Boolean =
    this in 'a'..'z' || this in 'A'..'Z' || this in '0'..'9' || this == '_'

internal fun findComplexInlineMathSpans(line: String): List<ComplexInlineMathSpan> {
    if (!line.contains('$')) return emptyList()
    val spans = mutableListOf<ComplexInlineMathSpan>()
    var i = 0
    while (i < line.length) {
        val ch = line[i]
        if (ch == '\\' && i + 1 < line.length) {
            i += 2
            continue
        }
        if (ch == '`') {
            var ticks = 1
            while (i + ticks < line.length && line[i + ticks] == '`') ticks += 1
            var j = i + ticks
            var closeTick = -1
            while (j < line.length) {
                if (line[j] == '`') {
                    var run = 1
                    while (j + run < line.length && line[j + run] == '`') run += 1
                    if (run == ticks) {
                        closeTick = j
                        break
                    }
                    j += run
                    continue
                }
                j += 1
            }
            i = if (closeTick >= 0) closeTick + ticks else i + ticks
            continue
        }
        if (ch == '$') {
            if (i + 1 < line.length && line[i + 1] == '$') {
                i += 2
                continue
            }
            val prevAllowed = i == 0 || (!line[i - 1].isMathAsciiWord() && line[i - 1] != '$' && line[i - 1] != '\\')
            if (prevAllowed && i + 1 < line.length && !line[i + 1].isWhitespace()) {
                var j = i + 1
                var closeDollar = -1
                while (j < line.length) {
                    val cj = line[j]
                    if (cj == '\\' && j + 1 < line.length) {
                        j += 2
                        continue
                    }
                    if (cj == '$') {
                        if (j + 1 < line.length && line[j + 1] == '$') {
                            break
                        }
                        val prevNotSpace = j > i + 1 && !line[j - 1].isWhitespace()
                        val nextNotWord = j + 1 >= line.length || (!line[j + 1].isMathAsciiWord() && line[j + 1] != '\\')
                        if (prevNotSpace && nextNotWord) {
                            closeDollar = j
                        }
                        break
                    }
                    j += 1
                }
                if (closeDollar > i + 1) {
                    val inner = line.substring(i + 1, closeDollar).trim()
                    if (inner.isNotEmpty() && !CURRENCY_OR_NUMBER_REGEX.matches(inner) && hasComplexInlineMath(inner)) {
                        spans.add(ComplexInlineMathSpan(start = i, end = closeDollar + 1, tex = inner))
                    }
                    i = closeDollar + 1
                    continue
                }
            }
        }
        i += 1
    }
    return spans
}

fun parseInlineMathToAnnotatedString(
    text: String,
    baseColor: Color,
    accentColor: Color,
    codeFontSize: TextUnit? = null
): AnnotatedString = buildAnnotatedString {
    if (text.isEmpty()) return@buildAnnotatedString

    val inlineCodes = mutableListOf<String>()
    val codePlaceholderPrefix = "\u0002ILC_"
    val codePlaceholderSuffix = "\u0002"
    val escapedDollarToken = "\u0003ESC_DOLLAR\u0003"

    val maskedCode = buildString {
        var i = 0
        while (i < text.length) {
            if (text[i] == '`') {
                val end = text.indexOf('`', i + 1)
                if (end > i) {
                    inlineCodes.add(text.substring(i, end + 1))
                    append(codePlaceholderPrefix)
                    append(inlineCodes.lastIndex)
                    append(codePlaceholderSuffix)
                    i = end + 1
                    continue
                }
            }
            append(text[i])
            i += 1
        }
    }

    val working = maskedCode.replace("\\$", escapedDollarToken)
    var cursor = 0

    for (match in INLINE_MATH_REGEX.findAll(working)) {
        val fullStart = match.range.first
        val prefix = match.groupValues[1]
        val rawInner = match.groupValues[2]
        val trimmedInner = rawInner.trim()

        if (CURRENCY_OR_NUMBER_REGEX.matches(trimmedInner)) {
            continue
        }

        val mathStart = fullStart + prefix.length
        if (mathStart > cursor) {
            appendPlainChunk(
                chunk = working.substring(cursor, mathStart),
                inlineCodes = inlineCodes,
                escapedDollarToken = escapedDollarToken,
                baseColor = baseColor,
                codeFontSize = codeFontSize
            )
        }

        val resolvedTex = restorePlaceholders(trimmedInner, inlineCodes, escapedDollarToken)
        appendInlineTex(
            tex = resolvedTex,
            baseColor = baseColor,
            accentColor = accentColor,
            codeFontSize = codeFontSize
        )
        cursor = match.range.last + 1
    }

    if (cursor < working.length) {
        appendPlainChunk(
            chunk = working.substring(cursor),
            inlineCodes = inlineCodes,
            escapedDollarToken = escapedDollarToken,
            baseColor = baseColor,
            codeFontSize = codeFontSize
        )
    }
}

private fun AnnotatedString.Builder.appendPlainChunk(
    chunk: String,
    inlineCodes: List<String>,
    escapedDollarToken: String,
    baseColor: Color,
    codeFontSize: TextUnit?
) {
    val unescaped = chunk.replace(escapedDollarToken, "$")
    val codeTokenRegex = Regex("\u0002ILC_(\\d+)\u0002")
    var cursor = 0
    for (match in codeTokenRegex.findAll(unescaped)) {
        if (match.range.first > cursor) {
            withStyle(SpanStyle(color = baseColor)) {
                append(unescaped.substring(cursor, match.range.first))
            }
        }
        val idx = match.groupValues[1].toIntOrNull()
        val rawCode = if (idx != null && idx in inlineCodes.indices) inlineCodes[idx] else match.value
        val codeBody = if (rawCode.length >= 2 && rawCode.startsWith("`") && rawCode.endsWith("`")) {
            rawCode.substring(1, rawCode.length - 1)
        } else {
            rawCode
        }
        val codeStyle = SpanStyle(
            color = baseColor,
            fontFamily = FontFamily.Monospace,
            fontSize = codeFontSize ?: TextUnit.Unspecified
        )
        withStyle(codeStyle) {
            append(codeBody)
        }
        cursor = match.range.last + 1
    }
    if (cursor < unescaped.length) {
        withStyle(SpanStyle(color = baseColor)) {
            append(unescaped.substring(cursor))
        }
    }
}

private fun restorePlaceholders(
    raw: String,
    inlineCodes: List<String>,
    escapedDollarToken: String
): String {
    val withCodes = Regex("\u0002ILC_(\\d+)\u0002").replace(raw) { match ->
        val idx = match.groupValues[1].toIntOrNull()
        if (idx != null && idx in inlineCodes.indices) inlineCodes[idx] else match.value
    }
    return withCodes.replace(escapedDollarToken, "\\$")
}

private fun AnnotatedString.Builder.appendInlineTex(
    tex: String,
    baseColor: Color,
    accentColor: Color,
    codeFontSize: TextUnit?,
    baselineShift: BaselineShift? = null,
    forceUpright: Boolean = false,
    forceBold: Boolean = false
) {
    val scriptSize = if (codeFontSize != null && codeFontSize != TextUnit.Unspecified) {
        codeFontSize * 0.78f
    } else {
        0.78.em
    }
    val activeSize = if (baselineShift != null) scriptSize else TextUnit.Unspecified

    fun styleFor(
        italic: Boolean = false,
        color: Color = baseColor,
        weight: FontWeight? = if (forceBold) FontWeight.SemiBold else null
    ): SpanStyle = SpanStyle(
        color = color,
        fontFamily = FontFamily.Serif,
        fontStyle = if (italic && !forceUpright) FontStyle.Italic else FontStyle.Normal,
        fontWeight = weight,
        fontSize = activeSize,
        baselineShift = baselineShift
    )

    var i = 0
    val n = tex.length
    while (i < n) {
        val ch = tex[i]
        if (ch == ' ' || ch == '\t') {
            append(" ")
            while (i < n && (tex[i] == ' ' || tex[i] == '\t')) i += 1
            continue
        }
        if (ch == '{') {
            val (group, nextIdx) = readBracedGroup(tex, i)
            appendInlineTex(
                tex = group,
                baseColor = baseColor,
                accentColor = accentColor,
                codeFontSize = codeFontSize,
                baselineShift = baselineShift,
                forceUpright = forceUpright,
                forceBold = forceBold
            )
            i = nextIdx
            continue
        }
        if (ch == '^' || ch == '_') {
            val shift = if (ch == '^') BaselineShift.Superscript else BaselineShift.Subscript
            val (arg, nextIdx) = readScriptArgument(tex, i + 1)
            appendInlineTex(
                tex = arg,
                baseColor = baseColor,
                accentColor = accentColor,
                codeFontSize = codeFontSize,
                baselineShift = shift,
                forceUpright = forceUpright,
                forceBold = forceBold
            )
            i = nextIdx
            continue
        }
        if (ch == '\\') {
            if (i + 1 >= n) {
                i += 1
                continue
            }
            val next = tex[i + 1]
            if (!next.isLetter()) {
                when (next) {
                    '{', '}', '%', '_', '$', '#', '&' -> withStyle(styleFor()) { append(next) }
                    ',', ';', ':', ' ' -> append(" ")
                    '!' -> Unit
                    '\\' -> append(" ")
                    else -> withStyle(styleFor()) { append(next) }
                }
                i += 2
                continue
            }
            var end = i + 1
            while (end < n && tex[end].isLetter()) end += 1
            val cmd = tex.substring(i + 1, end)
            i = end

            when (cmd) {
                "left", "right", "big", "Big", "bigg", "Bigg" -> {
                    continue
                }
                "frac", "dfrac", "tfrac" -> {
                    val (num, afterNum) = readCommandArgument(tex, i)
                    val (den, afterDen) = readCommandArgument(tex, afterNum)
                    val wrapNum = needsFractionParens(num)
                    val wrapDen = needsFractionParens(den)
                    if (wrapNum) withStyle(styleFor()) { append("(") }
                    appendInlineTex(num, baseColor, accentColor, codeFontSize, baselineShift, forceUpright, forceBold)
                    if (wrapNum) withStyle(styleFor()) { append(")") }
                    withStyle(styleFor()) { append("/") }
                    if (wrapDen) withStyle(styleFor()) { append("(") }
                    appendInlineTex(den, baseColor, accentColor, codeFontSize, baselineShift, forceUpright, forceBold)
                    if (wrapDen) withStyle(styleFor()) { append(")") }
                    i = afterDen
                    continue
                }
                "sqrt" -> {
                    var idx = skipSpaces(tex, i)
                    if (idx < n && tex[idx] == '[') {
                        val closeBracket = tex.indexOf(']', idx + 1)
                        if (closeBracket > idx) {
                            val rootOrder = tex.substring(idx + 1, closeBracket).trim()
                            appendInlineTex(
                                tex = rootOrder,
                                baseColor = baseColor,
                                accentColor = accentColor,
                                codeFontSize = codeFontSize,
                                baselineShift = BaselineShift.Superscript,
                                forceUpright = true
                            )
                            idx = closeBracket + 1
                        }
                    }
                    val (radicand, afterArg) = readCommandArgument(tex, idx)
                    val trimmedRad = radicand.trim()
                    val wrapRad = trimmedRad.length > 1 && !trimmedRad.startsWith("(")
                    withStyle(styleFor()) { append("√") }
                    if (wrapRad) withStyle(styleFor()) { append("(") }
                    appendInlineTex(trimmedRad, baseColor, accentColor, codeFontSize, baselineShift, forceUpright, forceBold)
                    if (wrapRad) withStyle(styleFor()) { append(")") }
                    i = afterArg
                    continue
                }
                "text", "mathrm", "operatorname", "rm", "sf" -> {
                    val (arg, afterArg) = readCommandArgument(tex, i)
                    appendInlineTex(arg, baseColor, accentColor, codeFontSize, baselineShift, forceUpright = true, forceBold = forceBold)
                    i = afterArg
                    continue
                }
                "mathbf", "textbf", "boldsymbol", "bm" -> {
                    val (arg, afterArg) = readCommandArgument(tex, i)
                    appendInlineTex(arg, baseColor, accentColor, codeFontSize, baselineShift, forceUpright = cmd == "mathbf" || cmd == "textbf", forceBold = true)
                    i = afterArg
                    continue
                }
                "mathit", "textit" -> {
                    val (arg, afterArg) = readCommandArgument(tex, i)
                    appendInlineTex(arg, baseColor, accentColor, codeFontSize, baselineShift, forceUpright = false, forceBold = forceBold)
                    i = afterArg
                    continue
                }
                "mathbb" -> {
                    val (arg, afterArg) = readCommandArgument(tex, i)
                    val mapped = arg.map { c -> BLACKBOARD_BOLD[c] ?: c.toString() }.joinToString("")
                    withStyle(styleFor(italic = false, weight = FontWeight.Medium)) {
                        append(mapped)
                    }
                    i = afterArg
                    continue
                }
                in ACCENT_MARKS -> {
                    val (arg, afterArg) = readCommandArgument(tex, i)
                    val mark = ACCENT_MARKS[cmd] ?: ""
                    val trimmed = arg.trim()
                    if (trimmed.length == 1) {
                        withStyle(styleFor(italic = trimmed[0].isLetter())) {
                            append(trimmed + mark)
                        }
                    } else {
                        appendInlineTex(trimmed, baseColor, accentColor, codeFontSize, baselineShift, forceUpright, forceBold)
                        withStyle(styleFor()) { append(mark) }
                    }
                    i = afterArg
                    continue
                }
                in UPRIGHT_FUNCTIONS -> {
                    withStyle(styleFor(italic = false)) { append(cmd) }
                    continue
                }
                else -> {
                    val sym = TEX_SYMBOLS[cmd]
                    if (sym != null) {
                        val color = if (sym in ACCENT_ARROWS && accentColor != Color.Unspecified) accentColor else baseColor
                        withStyle(styleFor(italic = false, color = color)) { append(sym) }
                    } else {
                        withStyle(styleFor(italic = false)) { append(cmd) }
                    }
                    continue
                }
            }
        }

        if (ch in 'a'..'z' || ch in 'A'..'Z') {
            var end = i + 1
            while (end < n && (tex[end] in 'a'..'z' || tex[end] in 'A'..'Z')) end += 1
            withStyle(styleFor(italic = true)) {
                append(tex.substring(i, end))
            }
            i = end
            continue
        }

        val displayChar = when (ch) {
            '-' -> "−"
            else -> ch.toString()
        }
        withStyle(styleFor(italic = false)) {
            append(displayChar)
        }
        i += 1
    }
}

private fun skipSpaces(tex: String, start: Int): Int {
    var i = start
    while (i < tex.length && (tex[i] == ' ' || tex[i] == '\t')) i += 1
    return i
}

private fun readBracedGroup(tex: String, openBraceIdx: Int): Pair<String, Int> {
    if (openBraceIdx >= tex.length || tex[openBraceIdx] != '{') {
        return "" to openBraceIdx
    }
    var depth = 0
    var i = openBraceIdx
    while (i < tex.length) {
        val ch = tex[i]
        if (ch == '\\' && i + 1 < tex.length) {
            i += 2
            continue
        }
        if (ch == '{') {
            depth += 1
        } else if (ch == '}') {
            depth -= 1
            if (depth == 0) {
                return tex.substring(openBraceIdx + 1, i) to (i + 1)
            }
        }
        i += 1
    }
    return tex.substring(openBraceIdx + 1) to tex.length
}

private fun readScriptArgument(tex: String, start: Int): Pair<String, Int> {
    val idx = skipSpaces(tex, start)
    if (idx >= tex.length) return "" to idx
    if (tex[idx] == '{') {
        return readBracedGroup(tex, idx)
    }
    if (tex[idx] == '\\') {
        var end = idx + 1
        if (end < tex.length && tex[end].isLetter()) {
            while (end < tex.length && tex[end].isLetter()) end += 1
        } else if (end < tex.length) {
            end += 1
        }
        return tex.substring(idx, end) to end
    }
    return tex[idx].toString() to (idx + 1)
}

private fun readCommandArgument(tex: String, start: Int): Pair<String, Int> =
    readScriptArgument(tex, start)

private fun needsFractionParens(expr: String): Boolean {
    val trimmed = expr.trim()
    if (trimmed.length <= 1) return false
    if (trimmed.startsWith("(") && trimmed.endsWith(")")) return false
    if (trimmed.all { it.isLetterOrDigit() || it == '.' }) return false
    if (trimmed.startsWith("\\") && trimmed.drop(1).all { it.isLetter() }) return false
    return trimmed.any { it == '+' || it == '-' || it == ' ' }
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

private fun fenceLangToKind(lang: String): RichMediaKind? = when {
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
            val richKind = fenceLangToKind(opening.lang)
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

        if (rawLine.contains('$') && splitComplexInlineMathLine(rawLine, textLines, ::flushText, segments)) {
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
            if (before.isNotBlank() && !splitComplexInlineMathLine(before, textLines, flushText, segments)) {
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
        if (tail.isNotBlank() && !splitComplexInlineMathLine(tail, textLines, flushText, segments)) {
            textLines.add(tail.trimStart())
        }
    }
    return true
}

private fun splitComplexInlineMathLine(
    line: String,
    textLines: MutableList<String>,
    flushText: () -> Unit,
    segments: MutableList<RichMediaSegment>
): Boolean {
    val spans = findComplexInlineMathSpans(line)
    if (spans.isEmpty()) return false
    var cursor = 0
    for (span in spans) {
        if (span.start > cursor) {
            val before = line.substring(cursor, span.start)
            if (before.isNotBlank()) {
                textLines.add(before.trimEnd())
            }
        }
        flushText()
        segments.add(
            RichMediaSegment.Block(
                RichMediaBlockSpec(kind = RichMediaKind.MATH, source = span.tex, closed = true)
            )
        )
        cursor = span.end
    }
    if (cursor < line.length) {
        val tail = line.substring(cursor)
        if (tail.isNotBlank()) {
            textLines.add(tail.trimStart())
        }
    }
    return true
}
