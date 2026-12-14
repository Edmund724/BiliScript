package com.biliscript.android.ui.markdown

import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import com.biliscript.android.ui.theme.BiliScriptColors

internal enum class CodeSyntaxLanguage {
    KOTLIN,
    TS_JS,
    PYTHON,
    JSON,
    BASH,
    SQL,
    HTML,
    CSS,
    PLAIN;

    companion object {
        fun resolve(rawLanguage: String): CodeSyntaxLanguage = when (rawLanguage.trim().lowercase()) {
            "kt", "kotlin", "kts" -> KOTLIN
            "ts", "tsx", "typescript", "js", "jsx", "javascript", "mjs", "cjs" -> TS_JS
            "py", "python", "py3" -> PYTHON
            "json", "jsonc", "jsonl" -> JSON
            "sh", "bash", "zsh", "shell", "shellscript", "ps1", "pwsh", "powershell" -> BASH
            "sql", "sqlite", "postgres", "postgresql", "mysql" -> SQL
            "html", "htm", "xml", "xhtml", "svg" -> HTML
            "css", "scss", "less" -> CSS
            else -> PLAIN
        }
    }
}

private val KOTLIN_KEYWORDS = setOf(
    "package", "import", "class", "interface", "object", "data", "sealed", "enum", "annotation",
    "fun", "val", "var", "const", "lateinit", "private", "internal", "protected", "public",
    "override", "open", "abstract", "final", "companion", "suspend", "inline", "reified",
    "crossinline", "noinline", "operator", "infix", "tailrec", "if", "else", "when", "for",
    "while", "do", "return", "break", "continue", "try", "catch", "finally", "throw", "is",
    "as", "in", "out", "by", "where", "this", "super", "null", "true", "false", "it",
    "typealias", "init", "constructor", "expect", "actual", "value"
)

private val TS_JS_KEYWORDS = setOf(
    "import", "export", "from", "default", "const", "let", "var", "function", "async", "await",
    "return", "if", "else", "switch", "case", "break", "continue", "for", "while", "do", "of",
    "in", "try", "catch", "finally", "throw", "new", "class", "extends", "implements",
    "interface", "type", "enum", "namespace", "readonly", "public", "private", "protected",
    "static", "abstract", "override", "typeof", "keyof", "infer", "as", "is", "instanceof",
    "void", "null", "undefined", "true", "false", "this", "super", "yield", "delete", "satisfies"
)

private val PYTHON_KEYWORDS = setOf(
    "def", "class", "return", "yield", "import", "from", "as", "if", "elif", "else", "for",
    "while", "break", "continue", "pass", "try", "except", "finally", "raise", "with", "lambda",
    "async", "await", "in", "is", "not", "and", "or", "None", "True", "False", "self", "global",
    "nonlocal", "del", "assert", "match", "case"
)

private val BASH_KEYWORDS = setOf(
    "if", "then", "else", "elif", "fi", "for", "in", "do", "done", "while", "until", "case",
    "esac", "function", "return", "local", "export", "readonly", "unset", "set", "exit", "echo",
    "printf", "cd", "pwd", "ls", "cat", "grep", "sed", "awk", "true", "false", "source"
)

private val SQL_KEYWORDS = setOf(
    "SELECT", "FROM", "WHERE", "JOIN", "LEFT", "RIGHT", "INNER", "OUTER", "FULL", "CROSS", "ON",
    "GROUP", "BY", "ORDER", "ASC", "DESC", "LIMIT", "OFFSET", "INSERT", "INTO", "VALUES",
    "UPDATE", "SET", "DELETE", "CREATE", "TABLE", "INDEX", "VIEW", "DROP", "ALTER", "ADD",
    "COLUMN", "AS", "AND", "OR", "NOT", "IN", "IS", "NULL", "TRUE", "FALSE", "DISTINCT",
    "HAVING", "UNION", "ALL", "CASE", "WHEN", "THEN", "ELSE", "END", "PRIMARY", "KEY",
    "FOREIGN", "REFERENCES", "DEFAULT", "UNIQUE", "CHECK", "EXISTS", "BETWEEN", "LIKE",
    "COUNT", "SUM", "AVG", "MIN", "MAX", "WITH", "RECURSIVE"
)

private val JSON_KEYWORDS = setOf("true", "false", "null")

internal fun highlightCodeSyntax(
    code: String,
    language: String,
    colors: BiliScriptColors
): AnnotatedString = buildAnnotatedString {
    if (code.isEmpty()) return@buildAnnotatedString

    val lang = CodeSyntaxLanguage.resolve(language)
    val defaultStyle = SpanStyle(color = colors.textPrimary, fontFamily = FontFamily.Monospace)
    val keywordStyle = SpanStyle(
        color = colors.accent,
        fontFamily = FontFamily.Monospace,
        fontWeight = FontWeight.Medium
    )
    val stringStyle = SpanStyle(color = colors.success, fontFamily = FontFamily.Monospace)
    val commentStyle = SpanStyle(
        color = colors.textFaint,
        fontFamily = FontFamily.Monospace,
        fontStyle = FontStyle.Italic
    )
    val numberStyle = SpanStyle(color = colors.warn, fontFamily = FontFamily.Monospace)
    val symbolStyle = SpanStyle(color = colors.timeAccent, fontFamily = FontFamily.Monospace)

    val n = code.length
    var i = 0
    var plainStart = 0

    fun flushPlain(until: Int) {
        if (until > plainStart) {
            withStyle(defaultStyle) {
                append(code.substring(plainStart, until))
            }
        }
    }

    while (i < n) {
        val ch = code[i]

        // Line and block comments by language family
        if (lang == CodeSyntaxLanguage.HTML && code.startsWith("<!--", i)) {
            flushPlain(i)
            val end = code.indexOf("-->", i + 4).let { if (it >= 0) it + 3 else n }
            withStyle(commentStyle) { append(code.substring(i, end)) }
            i = end
            plainStart = i
            continue
        }
        if ((lang == CodeSyntaxLanguage.KOTLIN || lang == CodeSyntaxLanguage.TS_JS ||
                lang == CodeSyntaxLanguage.CSS || lang == CodeSyntaxLanguage.JSON ||
                lang == CodeSyntaxLanguage.PLAIN) &&
            ch == '/' && i + 1 < n && code[i + 1] == '/'
        ) {
            flushPlain(i)
            val end = code.indexOf('\n', i + 2).let { if (it >= 0) it else n }
            withStyle(commentStyle) { append(code.substring(i, end)) }
            i = end
            plainStart = i
            continue
        }
        if ((lang == CodeSyntaxLanguage.KOTLIN || lang == CodeSyntaxLanguage.TS_JS ||
                lang == CodeSyntaxLanguage.CSS || lang == CodeSyntaxLanguage.SQL ||
                lang == CodeSyntaxLanguage.JSON) &&
            ch == '/' && i + 1 < n && code[i + 1] == '*'
        ) {
            flushPlain(i)
            val end = code.indexOf("*/", i + 2).let { if (it >= 0) it + 2 else n }
            withStyle(commentStyle) { append(code.substring(i, end)) }
            i = end
            plainStart = i
            continue
        }
        if ((lang == CodeSyntaxLanguage.PYTHON || lang == CodeSyntaxLanguage.BASH) && ch == '#') {
            flushPlain(i)
            val end = code.indexOf('\n', i + 1).let { if (it >= 0) it else n }
            withStyle(commentStyle) { append(code.substring(i, end)) }
            i = end
            plainStart = i
            continue
        }
        if (lang == CodeSyntaxLanguage.SQL && ch == '-' && i + 1 < n && code[i + 1] == '-') {
            flushPlain(i)
            val end = code.indexOf('\n', i + 2).let { if (it >= 0) it else n }
            withStyle(commentStyle) { append(code.substring(i, end)) }
            i = end
            plainStart = i
            continue
        }

        // Triple-quoted strings for Kotlin and Python
        if ((lang == CodeSyntaxLanguage.KOTLIN || lang == CodeSyntaxLanguage.PYTHON) &&
            (code.startsWith("\"\"\"", i) || (lang == CodeSyntaxLanguage.PYTHON && code.startsWith("'''", i)))
        ) {
            flushPlain(i)
            val quote = code.substring(i, i + 3)
            val end = code.indexOf(quote, i + 3).let { if (it >= 0) it + 3 else n }
            withStyle(stringStyle) { append(code.substring(i, end)) }
            i = end
            plainStart = i
            continue
        }

        // Quoted strings
        if (ch == '"' || (ch == '\'' && lang != CodeSyntaxLanguage.JSON) ||
            (ch == '`' && (lang == CodeSyntaxLanguage.TS_JS || lang == CodeSyntaxLanguage.BASH))
        ) {
            flushPlain(i)
            var end = i + 1
            while (end < n) {
                val cur = code[end]
                if (cur == '\\' && end + 1 < n) {
                    end += 2
                    continue
                }
                if (cur == ch) {
                    end += 1
                    break
                }
                if (cur == '\n' && ch != '`') {
                    break
                }
                end += 1
            }
            val tokenStyle = if (lang == CodeSyntaxLanguage.JSON && ch == '"' && isFollowedByColon(code, end)) {
                symbolStyle
            } else {
                stringStyle
            }
            withStyle(tokenStyle) { append(code.substring(i, end)) }
            i = end
            plainStart = i
            continue
        }

        // HTML tags and attribute names
        if (lang == CodeSyntaxLanguage.HTML && ch == '<') {
            var j = i + 1
            if (j < n && (code[j] == '/' || code[j] == '!')) j += 1
            val nameStart = j
            while (j < n && (code[j].isLetterOrDigit() || code[j] == '-' || code[j] == ':')) j += 1
            if (j > nameStart) {
                flushPlain(nameStart)
                withStyle(keywordStyle) { append(code.substring(nameStart, j)) }
                i = j
                plainStart = i
                continue
            }
        }

        // CSS at-rules and property names
        if (lang == CodeSyntaxLanguage.CSS && ch == '@') {
            var end = i + 1
            while (end < n && (code[end].isLetterOrDigit() || code[end] == '-')) end += 1
            if (end > i + 1) {
                flushPlain(i)
                withStyle(keywordStyle) { append(code.substring(i, end)) }
                i = end
                plainStart = i
                continue
            }
        }
        if (lang == CodeSyntaxLanguage.CSS && ch == '#' && i + 1 < n && isHexDigit(code[i + 1])) {
            var end = i + 1
            while (end < n && isHexDigit(code[end])) end += 1
            flushPlain(i)
            withStyle(numberStyle) { append(code.substring(i, end)) }
            i = end
            plainStart = i
            continue
        }

        // Annotations / decorators & shell variables
        if ((lang == CodeSyntaxLanguage.KOTLIN || lang == CodeSyntaxLanguage.PYTHON) &&
            ch == '@' && i + 1 < n && (code[i + 1].isLetter() || code[i + 1] == '_')
        ) {
            var end = i + 2
            while (end < n && (code[end].isLetterOrDigit() || code[end] == '_')) end += 1
            flushPlain(i)
            withStyle(symbolStyle) { append(code.substring(i, end)) }
            i = end
            plainStart = i
            continue
        }
        if (lang == CodeSyntaxLanguage.BASH && ch == '$') {
            var end = i + 1
            if (end < n && code[end] == '{') {
                val close = code.indexOf('}', end + 1)
                end = if (close > end) close + 1 else end + 1
            } else {
                while (end < n && (code[end].isLetterOrDigit() || code[end] == '_')) end += 1
            }
            if (end > i + 1) {
                flushPlain(i)
                withStyle(symbolStyle) { append(code.substring(i, end)) }
                i = end
                plainStart = i
                continue
            }
        }

        // Numeric literals
        val prevIsIdent = i > 0 && (code[i - 1].isLetterOrDigit() || code[i - 1] == '_')
        if (!prevIsIdent && ch.isDigit()) {
            var end = i + 1
            if (ch == '0' && end < n && (code[end] == 'x' || code[end] == 'X')) {
                end += 1
                while (end < n && (isHexDigit(code[end]) || code[end] == '_')) end += 1
            } else {
                while (end < n && (code[end].isDigit() || code[end] == '_')) end += 1
                if (end < n && code[end] == '.' && end + 1 < n && code[end + 1].isDigit()) {
                    end += 1
                    while (end < n && (code[end].isDigit() || code[end] == '_')) end += 1
                }
                if (end < n && (code[end] == 'e' || code[end] == 'E')) {
                    var expEnd = end + 1
                    if (expEnd < n && (code[expEnd] == '+' || code[expEnd] == '-')) expEnd += 1
                    if (expEnd < n && code[expEnd].isDigit()) {
                        while (expEnd < n && code[expEnd].isDigit()) expEnd += 1
                        end = expEnd
                    }
                }
                if (lang == CodeSyntaxLanguage.CSS) {
                    val unitStart = end
                    while (end < n && (code[end].isLetter() || code[end] == '%')) end += 1
                    if (end - unitStart > 4) end = unitStart
                } else if (end < n && (code[end] == 'L' || code[end] == 'f' || code[end] == 'F')) {
                    end += 1
                }
            }
            flushPlain(i)
            withStyle(numberStyle) { append(code.substring(i, end)) }
            i = end
            plainStart = i
            continue
        }

        // Identifiers, keywords, HTML attributes, and CSS properties
        if (ch.isLetter() || ch == '_' || (lang == CodeSyntaxLanguage.CSS && ch == '-' && i + 1 < n && code[i + 1].isLetter())) {
            var end = i + 1
            while (end < n && (
                    code[end].isLetterOrDigit() ||
                        code[end] == '_' ||
                        ((lang == CodeSyntaxLanguage.CSS || lang == CodeSyntaxLanguage.HTML) && code[end] == '-')
                    )
            ) {
                end += 1
            }
            val word = code.substring(i, end)
            val matchedStyle = when (lang) {
                CodeSyntaxLanguage.KOTLIN -> if (word in KOTLIN_KEYWORDS) keywordStyle else null
                CodeSyntaxLanguage.TS_JS -> if (word in TS_JS_KEYWORDS) keywordStyle else null
                CodeSyntaxLanguage.PYTHON -> if (word in PYTHON_KEYWORDS) keywordStyle else null
                CodeSyntaxLanguage.BASH -> if (word in BASH_KEYWORDS) keywordStyle else null
                CodeSyntaxLanguage.SQL -> if (word.uppercase() in SQL_KEYWORDS) keywordStyle else null
                CodeSyntaxLanguage.JSON -> if (word in JSON_KEYWORDS) keywordStyle else null
                CodeSyntaxLanguage.HTML -> if (end < n && code[end] == '=') symbolStyle else null
                CodeSyntaxLanguage.CSS -> if (isFollowedByColon(code, end)) symbolStyle else null
                CodeSyntaxLanguage.PLAIN -> null
            }
            if (matchedStyle != null) {
                flushPlain(i)
                withStyle(matchedStyle) { append(word) }
                plainStart = end
            }
            i = end
            continue
        }

        i += 1
    }

    flushPlain(n)
}

private fun isFollowedByColon(code: String, startIndex: Int): Boolean {
    var idx = startIndex
    while (idx < code.length && (code[idx] == ' ' || code[idx] == '\t')) idx += 1
    return idx < code.length && code[idx] == ':' && (idx + 1 >= code.length || code[idx + 1] != ':')
}

private fun isHexDigit(ch: Char): Boolean =
    ch in '0'..'9' || ch in 'a'..'f' || ch in 'A'..'F'
