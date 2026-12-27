package com.biliscript.mobile.chat

private val THINK_BLOCK_REGEX = Regex("<think>[\\s\\S]*?</think>", RegexOption.IGNORE_CASE)
private val FENCE_HEADER_REGEX = Regex("^```[a-zA-Z0-9_-]*\\s*$", RegexOption.MULTILINE)
private val IMAGE_MD_REGEX = Regex("!\\[([^\\]]*)]\\([^)]+\\)")
private val LINK_MD_REGEX = Regex("\\[([^\\]]+)]\\([^)]+\\)")
private val HEADING_PREFIX_REGEX = Regex("^#{1,6}\\s+", RegexOption.MULTILINE)
private val BLOCKQUOTE_PREFIX_REGEX = Regex("^>\\s?", RegexOption.MULTILINE)
private val HORIZONTAL_RULE_REGEX = Regex("^\\s*(?:[-*_]\\s*){3,}$", RegexOption.MULTILINE)
private val TABLE_DIVIDER_REGEX = Regex("^\\s*\\|?(?:\\s*:?-{3,}:?\\s*\\|)+\\s*:?-{3,}:?\\s*\\|?\\s*$", RegexOption.MULTILINE)
private val BOLD_STAR_REGEX = Regex("\\*\\*(.+?)\\*\\*")
private val BOLD_UNDER_REGEX = Regex("__(.+?)__")
private val STRIKE_REGEX = Regex("~~(.+?)~~")
private val ITALIC_STAR_REGEX = Regex("(?<!\\*)\\*([^*\\n]+)\\*(?!\\*)")
private val INLINE_CODE_REGEX = Regex("`([^`\\n]+)`")
private val MULTI_BLANK_LINES_REGEX = Regex("\n{3,}")

internal fun stripMarkdownToPlainText(markdown: String): String {
    if (markdown.isBlank()) return ""
    var text = markdown
        .replace("\r\n", "\n")
        .replace("\r", "\n")
        .replace(THINK_BLOCK_REGEX, "")
    text = text.replace(FENCE_HEADER_REGEX, "")
    text = text.replace(IMAGE_MD_REGEX, "$1")
    text = text.replace(LINK_MD_REGEX, "$1")
    text = text.replace(HEADING_PREFIX_REGEX, "")
    text = text.replace(BLOCKQUOTE_PREFIX_REGEX, "")
    text = text.replace(HORIZONTAL_RULE_REGEX, "")
    text = text.replace(TABLE_DIVIDER_REGEX, "")
    text = text.lines().joinToString("\n") { line ->
        val trimmed = line.trim()
        if (trimmed.startsWith("|") && trimmed.endsWith("|") && trimmed.length > 2) {
            trimmed.trim('|').split('|').joinToString("  ") { it.trim() }
        } else {
            line
        }
    }
    text = text.replace(BOLD_STAR_REGEX, "$1")
    text = text.replace(BOLD_UNDER_REGEX, "$1")
    text = text.replace(STRIKE_REGEX, "$1")
    text = text.replace(ITALIC_STAR_REGEX, "$1")
    text = text.replace(INLINE_CODE_REGEX, "$1")
    text = text.replace(MULTI_BLANK_LINES_REGEX, "\n\n")
    return text.trim()
}
