package com.biliscript.mobile.widgets

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.pow

internal const val UI_EXPR_FALLBACK: String = "--"
private const val MAX_UI_EXPR_LEN = 240
private const val MAX_UI_EXPR_AST_NODES = 64
private const val MAX_UI_EXPR_DEPTH = 16
private const val MAX_UI_TEXT_LEN = 240

internal sealed interface UiValue {
    data class Num(val value: Double) : UiValue
    data class Bool(val value: Boolean) : UiValue
    data class Str(val value: String) : UiValue
    data class Checklist(val value: List<String>) : UiValue
}

internal sealed interface UiEvalResult {
    data class Ok(val value: UiValue, val display: String) : UiEvalResult
    data object Invalid : UiEvalResult {
        val display: String = UI_EXPR_FALLBACK
    }
}

private val RESERVED_IDENTIFIERS = setOf(
    "true", "false", "null", "undefined", "NaN", "Infinity",
    "__proto__", "constructor", "prototype", "toString", "valueOf", "hasOwnProperty"
)

private val ALLOWED_FUNCTIONS = setOf("min", "max", "round", "clamp", "sum", "avg", "abs")
private val IDENT_REGEX = Regex("^[A-Za-z_][A-Za-z0-9_]{0,31}$")
private val TEMPLATE_REGEX = Regex("""\{\{([^{}]{1,240})\}\}""")

private sealed interface UiToken {
    data class Num(val value: Double) : UiToken
    data class Str(val value: String) : UiToken
    data class Ident(val value: String) : UiToken
    data class Op(val value: String) : UiToken
    data class Punct(val value: Char) : UiToken
}

private sealed interface UiExprAst {
    data class Literal(val value: UiValue) : UiExprAst
    data class Var(val name: String) : UiExprAst
    data class Unary(val op: String, val arg: UiExprAst) : UiExprAst
    data class Binary(val op: String, val left: UiExprAst, val right: UiExprAst) : UiExprAst
    data class Ternary(val cond: UiExprAst, val thenBranch: UiExprAst, val elseBranch: UiExprAst) : UiExprAst
    data class Call(val name: String, val args: List<UiExprAst>) : UiExprAst
}

private fun jsRound(value: Double): Double = floor(value + 0.5)

private fun normalizePrecision(value: Double): Double {
    if (!value.isFinite()) return Double.NaN
    if (value == 0.0) return 0.0
    val rounded = jsRound(value * 1e10) / 1e10
    return if (rounded == 0.0) 0.0 else rounded
}

private fun formatCleanDouble(value: Double): String {
    val clean = normalizePrecision(value)
    if (!clean.isFinite()) return UI_EXPR_FALLBACK
    val asLong = clean.toLong()
    if (clean == asLong.toDouble() && abs(clean) < 1e15) {
        return asLong.toString()
    }
    return clean.toString()
}

private fun formatFixed(value: Double, decimals: Int): String {
    val factor = 10.0.pow(decimals)
    val scaled = jsRound(value * factor)
    if (!scaled.isFinite()) return UI_EXPR_FALLBACK
    val negative = scaled < 0.0
    val absScaled = abs(scaled).toLong()
    if (decimals == 0) {
        return (if (negative && absScaled != 0L) "-" else "") + absScaled.toString()
    }
    val divisor = factor.toLong().coerceAtLeast(1L)
    val whole = absScaled / divisor
    val frac = (absScaled % divisor).toString().padStart(decimals, '0')
    val prefix = if (negative && (whole != 0L || absScaled != 0L)) "-" else ""
    return "$prefix$whole.$frac"
}

private fun insertCommas(intPart: String): String {
    val negative = intPart.startsWith("-")
    val digits = if (negative) intPart.substring(1) else intPart
    if (digits.length <= 3) return intPart
    val sb = StringBuilder(digits.length + digits.length / 3 + 1)
    if (negative) sb.append('-')
    for (i in digits.indices) {
        if (i > 0 && (digits.length - i) % 3 == 0) sb.append(',')
        sb.append(digits[i])
    }
    return sb.toString()
}

internal fun formatUiNumber(
    value: Double,
    format: String? = null,
    decimals: Int? = null,
    unit: String? = null
): String {
    if (!value.isFinite()) return UI_EXPR_FALLBACK
    val normalized = normalizePrecision(value)
    val validDecimals = decimals?.takeIf { it in 0..6 }
    val safeUnit = unit.orEmpty()

    if (format == "percent") {
        val body = if (validDecimals != null) formatFixed(normalized, validDecimals) else formatCleanDouble(normalized)
        return if (safeUnit.isNotEmpty()) "$body$safeUnit" else "$body%"
    }
    if (format == "compact") {
        val absVal = abs(normalized)
        if (absVal >= 1e8) {
            val scaled = normalized / 1e8
            val body = if (validDecimals != null) formatFixed(scaled, validDecimals) else formatFixed(scaled, 1).removeSuffix(".0")
            return "${body}亿$safeUnit"
        }
        if (absVal >= 1e4) {
            val scaled = normalized / 1e4
            val body = if (validDecimals != null) formatFixed(scaled, validDecimals) else formatFixed(scaled, 1).removeSuffix(".0")
            return "${body}万$safeUnit"
        }
    }
    val rawBody = when {
        validDecimals != null -> formatFixed(normalized, validDecimals)
        format == "currency" -> {
            val rounded = jsRound(normalized * 100.0) / 100.0
            val text = formatCleanDouble(rounded)
            val dot = text.indexOf('.')
            if (dot >= 0) "${insertCommas(text.substring(0, dot))}${text.substring(dot)}" else insertCommas(text)
        }
        else -> formatCleanDouble(normalized)
    }
    if (safeUnit.isEmpty()) return rawBody
    if (format == "currency" && (safeUnit == "¥" || safeUnit == "$" || safeUnit == "€" || safeUnit == "£")) {
        return "$safeUnit$rawBody"
    }
    return "$rawBody $safeUnit"
}

private fun tokenize(source: String): List<UiToken>? {
    if (source.isEmpty() || source.length > MAX_UI_EXPR_LEN) return null
    val tokens = mutableListOf<UiToken>()
    var i = 0
    while (i < source.length) {
        val ch = source[i]
        if (ch == ' ' || ch == '\t' || ch == '\n' || ch == '\r') {
            i++
            continue
        }
        if ((ch in '0'..'9') || (ch == '.' && i + 1 < source.length && source[i + 1] in '0'..'9')) {
            var end = i
            var sawDot = false
            while (end < source.length) {
                val c = source[end]
                if (c in '0'..'9') {
                    end++
                } else if (c == '.' && !sawDot) {
                    sawDot = true
                    end++
                } else {
                    break
                }
            }
            if (end < source.length) {
                val next = source[end]
                if (next == '.' || next in 'A'..'Z' || next in 'a'..'z' || next == '_') return null
            }
            val num = source.substring(i, end).toDoubleOrNull() ?: return null
            if (!num.isFinite()) return null
            tokens.add(UiToken.Num(num))
            i = end
            continue
        }
        if (ch == '"' || ch == '\'') {
            val quote = ch
            val sb = StringBuilder()
            i++
            var closed = false
            while (i < source.length) {
                val c = source[i]
                if (c == '\\') {
                    if (i + 1 >= source.length) return null
                    when (val esc = source[i + 1]) {
                        'n' -> sb.append('\n')
                        't' -> sb.append('\t')
                        '\\', '\'', '"' -> sb.append(esc)
                        else -> return null
                    }
                    i += 2
                    continue
                }
                if (c == quote) {
                    closed = true
                    i++
                    break
                }
                sb.append(c)
                if (sb.length > MAX_UI_TEXT_LEN) return null
                i++
            }
            if (!closed) return null
            tokens.add(UiToken.Str(sb.toString()))
            continue
        }
        if (ch in 'A'..'Z' || ch in 'a'..'z' || ch == '_') {
            var end = i + 1
            while (end < source.length) {
                val c = source[end]
                if (c in 'A'..'Z' || c in 'a'..'z' || c in '0'..'9' || c == '_') end++ else break
            }
            val ident = source.substring(i, end)
            if (ident.length > 32) return null
            tokens.add(UiToken.Ident(ident))
            i = end
            continue
        }
        if (i + 1 < source.length) {
            val two = source.substring(i, i + 2)
            if (two == "||" || two == "&&" || two == "==" || two == "!=" || two == "<=" || two == ">=") {
                tokens.add(UiToken.Op(two))
                i += 2
                continue
            }
        }
        if (ch == '+' || ch == '-' || ch == '*' || ch == '/' || ch == '%' ||
            ch == '<' || ch == '>' || ch == '!' || ch == '?' || ch == ':'
        ) {
            tokens.add(UiToken.Op(ch.toString()))
            i++
            continue
        }
        if (ch == '(' || ch == ')' || ch == ',') {
            tokens.add(UiToken.Punct(ch))
            i++
            continue
        }
        return null
    }
    return tokens
}

private class UiExprParser(private val tokens: List<UiToken>) {
    private var pos = 0
    private var nodeCount = 0

    private fun <T : UiExprAst> alloc(node: T): T? {
        nodeCount++
        return if (nodeCount > MAX_UI_EXPR_AST_NODES) null else node
    }

    private fun peek(): UiToken? = tokens.getOrNull(pos)

    private fun matchOp(op: String): Boolean {
        val tok = peek()
        if (tok is UiToken.Op && tok.value == op) {
            pos++
            return true
        }
        return false
    }

    private fun matchPunct(p: Char): Boolean {
        val tok = peek()
        if (tok is UiToken.Punct && tok.value == p) {
            pos++
            return true
        }
        return false
    }

    fun parse(): UiExprAst? {
        val ast = parseTernary(0) ?: return null
        return if (pos == tokens.size) ast else null
    }

    private fun parseTernary(depth: Int): UiExprAst? {
        if (depth > MAX_UI_EXPR_DEPTH) return null
        val cond = parseOr(depth) ?: return null
        if (!matchOp("?")) return cond
        val thenBranch = parseTernary(depth + 1) ?: return null
        if (!matchOp(":")) return null
        val elseBranch = parseTernary(depth + 1) ?: return null
        return alloc(UiExprAst.Ternary(cond, thenBranch, elseBranch))
    }

    private fun parseOr(depth: Int): UiExprAst? {
        if (depth > MAX_UI_EXPR_DEPTH) return null
        var left = parseAnd(depth) ?: return null
        while (matchOp("||")) {
            val right = parseAnd(depth) ?: return null
            left = alloc(UiExprAst.Binary("||", left, right)) ?: return null
        }
        return left
    }

    private fun parseAnd(depth: Int): UiExprAst? {
        if (depth > MAX_UI_EXPR_DEPTH) return null
        var left = parseEquality(depth) ?: return null
        while (matchOp("&&")) {
            val right = parseEquality(depth) ?: return null
            left = alloc(UiExprAst.Binary("&&", left, right)) ?: return null
        }
        return left
    }

    private fun parseEquality(depth: Int): UiExprAst? {
        if (depth > MAX_UI_EXPR_DEPTH) return null
        var left = parseRelational(depth) ?: return null
        while (true) {
            val op = when {
                matchOp("==") -> "=="
                matchOp("!=") -> "!="
                else -> break
            }
            val right = parseRelational(depth) ?: return null
            left = alloc(UiExprAst.Binary(op, left, right)) ?: return null
        }
        return left
    }

    private fun parseRelational(depth: Int): UiExprAst? {
        if (depth > MAX_UI_EXPR_DEPTH) return null
        var left = parseAdditive(depth) ?: return null
        while (true) {
            val op = when {
                matchOp("<") -> "<"
                matchOp("<=") -> "<="
                matchOp(">") -> ">"
                matchOp(">=") -> ">="
                else -> break
            }
            val right = parseAdditive(depth) ?: return null
            left = alloc(UiExprAst.Binary(op, left, right)) ?: return null
        }
        return left
    }

    private fun parseAdditive(depth: Int): UiExprAst? {
        if (depth > MAX_UI_EXPR_DEPTH) return null
        var left = parseMultiplicative(depth) ?: return null
        while (true) {
            val op = when {
                matchOp("+") -> "+"
                matchOp("-") -> "-"
                else -> break
            }
            val right = parseMultiplicative(depth) ?: return null
            left = alloc(UiExprAst.Binary(op, left, right)) ?: return null
        }
        return left
    }

    private fun parseMultiplicative(depth: Int): UiExprAst? {
        if (depth > MAX_UI_EXPR_DEPTH) return null
        var left = parseUnary(depth) ?: return null
        while (true) {
            val op = when {
                matchOp("*") -> "*"
                matchOp("/") -> "/"
                matchOp("%") -> "%"
                else -> break
            }
            val right = parseUnary(depth) ?: return null
            left = alloc(UiExprAst.Binary(op, left, right)) ?: return null
        }
        return left
    }

    private fun parseUnary(depth: Int): UiExprAst? {
        if (depth > MAX_UI_EXPR_DEPTH) return null
        if (matchOp("!")) return parseUnary(depth + 1)?.let { alloc(UiExprAst.Unary("!", it)) }
        if (matchOp("-")) return parseUnary(depth + 1)?.let { alloc(UiExprAst.Unary("-", it)) }
        if (matchOp("+")) return parseUnary(depth + 1)?.let { alloc(UiExprAst.Unary("+", it)) }
        return parsePrimary(depth)
    }

    private fun parsePrimary(depth: Int): UiExprAst? {
        if (depth > MAX_UI_EXPR_DEPTH) return null
        val tok = peek() ?: return null
        if (tok is UiToken.Num) {
            pos++
            return alloc(UiExprAst.Literal(UiValue.Num(tok.value)))
        }
        if (tok is UiToken.Str) {
            pos++
            return alloc(UiExprAst.Literal(UiValue.Str(tok.value)))
        }
        if (tok is UiToken.Ident) {
            pos++
            if (tok.value == "true") return alloc(UiExprAst.Literal(UiValue.Bool(true)))
            if (tok.value == "false") return alloc(UiExprAst.Literal(UiValue.Bool(false)))
            if (matchPunct('(')) {
                if (tok.value !in ALLOWED_FUNCTIONS) return null
                val args = mutableListOf<UiExprAst>()
                if (!matchPunct(')')) {
                    while (true) {
                        if (args.size >= 32) return null
                        val arg = parseTernary(depth + 1) ?: return null
                        args.add(arg)
                        if (matchPunct(')')) break
                        if (!matchPunct(',')) return null
                    }
                }
                return alloc(UiExprAst.Call(tok.value, args))
            }
            if (!IDENT_REGEX.matches(tok.value) || tok.value in RESERVED_IDENTIFIERS) return null
            return alloc(UiExprAst.Var(tok.value))
        }
        if (matchPunct('(')) {
            val inner = parseTernary(depth + 1) ?: return null
            if (!matchPunct(')')) return null
            return inner
        }
        return null
    }
}

private fun toNumber(value: UiValue): Double? = when (value) {
    is UiValue.Num -> if (value.value.isFinite()) value.value else null
    is UiValue.Bool -> if (value.value) 1.0 else 0.0
    is UiValue.Checklist -> value.value.size.toDouble()
    is UiValue.Str -> null
}

private fun toBoolean(value: UiValue): Boolean = when (value) {
    is UiValue.Bool -> value.value
    is UiValue.Num -> value.value.isFinite() && value.value != 0.0
    is UiValue.Str -> value.value.isNotEmpty()
    is UiValue.Checklist -> value.value.isNotEmpty()
}

private fun toDisplayString(value: UiValue): String = when (value) {
    is UiValue.Str -> value.value.take(MAX_UI_TEXT_LEN)
    is UiValue.Num -> formatCleanDouble(value.value)
    is UiValue.Bool -> if (value.value) "true" else "false"
    is UiValue.Checklist -> value.value.size.toString()
}

private fun evalAst(node: UiExprAst, env: Map<String, UiValue>, depth: Int): UiValue? {
    if (depth > MAX_UI_EXPR_DEPTH) return null
    return when (node) {
        is UiExprAst.Literal -> node.value
        is UiExprAst.Var -> {
            val v = env[node.name] ?: return null
            if (v is UiValue.Num && !v.value.isFinite()) null else v
        }
        is UiExprAst.Unary -> {
            val inner = evalAst(node.arg, env, depth + 1) ?: return null
            if (node.op == "!") return UiValue.Bool(!toBoolean(inner))
            val num = toNumber(inner) ?: return null
            val res = if (node.op == "-") -num else num
            if (res.isFinite()) UiValue.Num(normalizePrecision(res)) else null
        }
        is UiExprAst.Ternary -> {
            val cond = evalAst(node.cond, env, depth + 1) ?: return null
            if (toBoolean(cond)) evalAst(node.thenBranch, env, depth + 1)
            else evalAst(node.elseBranch, env, depth + 1)
        }
        is UiExprAst.Binary -> {
            if (node.op == "||") {
                val left = evalAst(node.left, env, depth + 1) ?: return null
                return if (toBoolean(left)) left else evalAst(node.right, env, depth + 1)
            }
            if (node.op == "&&") {
                val left = evalAst(node.left, env, depth + 1) ?: return null
                return if (toBoolean(left)) evalAst(node.right, env, depth + 1) else left
            }
            val left = evalAst(node.left, env, depth + 1) ?: return null
            val right = evalAst(node.right, env, depth + 1) ?: return null
            if (node.op == "==" || node.op == "!=") {
                val eq = when {
                    left is UiValue.Str && right is UiValue.Str -> left.value == right.value
                    left is UiValue.Bool && right is UiValue.Bool -> left.value == right.value
                    else -> {
                        val ln = toNumber(left)
                        val rn = toNumber(right)
                        ln != null && rn != null && ln == rn
                    }
                }
                return UiValue.Bool(if (node.op == "==") eq else !eq)
            }
            if (node.op == "+" && (left is UiValue.Str || right is UiValue.Str)) {
                return UiValue.Str((toDisplayString(left) + toDisplayString(right)).take(MAX_UI_TEXT_LEN))
            }
            val ln = toNumber(left) ?: return null
            val rn = toNumber(right) ?: return null
            when (node.op) {
                "<" -> UiValue.Bool(ln < rn)
                "<=" -> UiValue.Bool(ln <= rn)
                ">" -> UiValue.Bool(ln > rn)
                ">=" -> UiValue.Bool(ln >= rn)
                "+" -> (ln + rn).takeIf { it.isFinite() }?.let { UiValue.Num(normalizePrecision(it)) }
                "-" -> (ln - rn).takeIf { it.isFinite() }?.let { UiValue.Num(normalizePrecision(it)) }
                "*" -> (ln * rn).takeIf { it.isFinite() }?.let { UiValue.Num(normalizePrecision(it)) }
                "/" -> if (rn == 0.0) null else (ln / rn).takeIf { it.isFinite() }?.let { UiValue.Num(normalizePrecision(it)) }
                "%" -> if (rn == 0.0) null else (ln % rn).takeIf { it.isFinite() }?.let { UiValue.Num(normalizePrecision(it)) }
                else -> null
            }
        }
        is UiExprAst.Call -> {
            val nums = node.args.map { arg ->
                val v = evalAst(arg, env, depth + 1) ?: return null
                toNumber(v) ?: return null
            }
            when (node.name) {
                "abs" -> if (nums.size != 1) null else UiValue.Num(normalizePrecision(abs(nums[0])))
                "round" -> when (nums.size) {
                    1 -> UiValue.Num(normalizePrecision(jsRound(nums[0])))
                    2 -> {
                        val d = nums[1]
                        val di = d.toInt()
                        if (d != di.toDouble() || di !in 0..6) null
                        else {
                            val factor = 10.0.pow(di)
                            val r = jsRound(nums[0] * factor) / factor
                            if (r.isFinite()) UiValue.Num(normalizePrecision(r)) else null
                        }
                    }
                    else -> null
                }
                "clamp" -> if (nums.size != 3 || nums[1] > nums[2]) null
                else UiValue.Num(normalizePrecision(nums[0].coerceIn(nums[1], nums[2])))
                "min" -> if (nums.isEmpty()) null else UiValue.Num(normalizePrecision(nums.min()))
                "max" -> if (nums.isEmpty()) null else UiValue.Num(normalizePrecision(nums.max()))
                "sum" -> if (nums.isEmpty()) null else nums.sum().takeIf { it.isFinite() }?.let { UiValue.Num(normalizePrecision(it)) }
                "avg" -> if (nums.isEmpty()) null else (nums.sum() / nums.size).takeIf { it.isFinite() }?.let { UiValue.Num(normalizePrecision(it)) }
                else -> null
            }
        }
    }
}

internal fun evaluateUiExpression(expr: String, env: Map<String, UiValue>): UiEvalResult {
    val trimmed = expr.trim()
    if (trimmed.isEmpty() || trimmed.length > MAX_UI_EXPR_LEN) return UiEvalResult.Invalid
    val tokens = tokenize(trimmed) ?: return UiEvalResult.Invalid
    if (tokens.isEmpty()) return UiEvalResult.Invalid
    val ast = UiExprParser(tokens).parse() ?: return UiEvalResult.Invalid
    val value = evalAst(ast, env, 0) ?: return UiEvalResult.Invalid
    return UiEvalResult.Ok(value, toDisplayString(value))
}

internal fun interpolateUiTemplate(template: String, env: Map<String, UiValue>): String {
    if (!template.contains("{{")) return template
    return TEMPLATE_REGEX.replace(template) { match ->
        val rawExpr = match.groupValues.getOrElse(1) { "" }
        when (val res = evaluateUiExpression(rawExpr, env)) {
            is UiEvalResult.Ok -> res.display
            UiEvalResult.Invalid -> UI_EXPR_FALLBACK
        }
    }
}

internal fun createInitialUiState(data: NativeUiData): Map<String, UiValue> =
    data.state.mapValues { (_, decl) -> initialValueForDecl(decl) }

private fun initialValueForDecl(decl: NativeUiStateDecl): UiValue = when (decl.type) {
    "number" -> {
        val raw = (decl.value as? JsonPrimitive)?.doubleOrNull ?: decl.min ?: 0.0
        val clamped = raw.let { v ->
            val lo = decl.min
            val hi = decl.max
            var out = v
            if (lo != null && out < lo) out = lo
            if (hi != null && out > hi) out = hi
            out
        }
        UiValue.Num(normalizePrecision(clamped))
    }
    "boolean" -> UiValue.Bool((decl.value as? JsonPrimitive)?.booleanOrNull == true)
    "checklist" -> {
        val items = (decl.value as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.content }.orEmpty()
        UiValue.Checklist(items)
    }
    else -> {
        val raw = (decl.value as? JsonPrimitive)?.content.orEmpty()
        val valid = if (decl.options.isNotEmpty() && raw !in decl.options) decl.options.first() else raw
        UiValue.Str(valid)
    }
}
