package com.biliscript.mobile.chat


private const val TIMESTAMP_TOKEN = """\b\d{1,3}[:：]\d{2}(?:[:：]\d{2})?\b"""
private const val RANGE_CONNECTOR = """\s*(?:[-–—~～至到]|\.{2,3}|…)\s*"""
private const val TIME_ITEM = """(?:$TIMESTAMP_TOKEN(?:$RANGE_CONNECTOR$TIMESTAMP_TOKEN)?)"""
private const val TIMESTAMP_PREFIX = """(?:(?:详见|参见|参考|见|时间戳[:：]?|at|see)\s*)?"""

private val BRACKETED_TIMESTAMP_REGEX = Regex(
    """(?:[\[【(（])\s*$TIMESTAMP_PREFIX$TIME_ITEM\s*(?:[\]】)）])(?:\s*[:：\-–—~～]\s*|\s+)?""",
    RegexOption.IGNORE_CASE
)
private val BARE_TIMESTAMP_REGEX = Regex(
    """(?:^|(?<=[\s\p{P}\p{S}]))$TIME_ITEM(?:\s*[:：\-–—~～]\s*|\s+)?"""
)
private val CITATION_MARKER_REGEX = Regex("""\[\d+]""")
private val THINK_BLOCK_REGEX = Regex("""<think>[\s\S]*?</think>""", RegexOption.IGNORE_CASE)
private val FENCED_CODE_REGEX = Regex("""```[\s\S]*?(?:```|$)""")

internal fun speechTextFromMarkdown(markdown: String): String {
    if (markdown.isBlank()) return ""
    var text = markdown.replace("\r\n", "\n").replace("\r", "\n")
    text = THINK_BLOCK_REGEX.replace(text, "")
    text = FENCED_CODE_REGEX.replace(text, "\n代码块，已跳过。\n")
    text = stripMarkdownToPlainText(text)
    text = CITATION_MARKER_REGEX.replace(text, "")
    text = stripSpeechTimestamps(text)
    return text
        .replace(Regex("[ \\t]+"), " ")
        .replace(Regex(" *\\n *"), "\n")
        .replace(Regex("\\n{3,}"), "\n\n")
        .trim()
}

private fun stripSpeechTimestamps(text: String): String {
    return text
        .replace(BRACKETED_TIMESTAMP_REGEX, "")
        .replace(BARE_TIMESTAMP_REGEX, "")
        .replace(Regex(" +([，。！？；：,.!?;:])"), "$1")
        .replace(Regex("[\\u00a0\\t ]+"), " ")
        .replace(Regex(" *\\n *"), "\n")
        .replace(Regex("\\n{3,}"), "\n\n")
        .trim()
}
