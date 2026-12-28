package com.biliscript.mobile.reader

private const val MAX_FILE_NAME_LENGTH: Int = 120
private const val MAX_FILE_NAME_UTF8_BYTES: Int = 240
private val INVALID_FILE_NAME_CHARS = Regex("""[\\/:*?"<>|\u0000-\u001F]""")
private val PATH_SEPARATOR_RUN = Regex("""[\\/]+""")
private val CONSECUTIVE_DOTS = Regex("""\.{2,}""")
private val WHITESPACE_RUN = Regex("""\s+""")
private val SUBTITLE_COMPOUND_EXT = Regex(
    """(?:\.[A-Za-z][A-Za-z0-9_+-]{0,23})?\.(?:srt|vtt|txt)$""",
    RegexOption.IGNORE_CASE
)
private val GENERAL_FILE_EXT = Regex("""\.[A-Za-z0-9]{1,10}$""")

internal fun sanitizeExportFileName(raw: String, fallback: String): String {
    val cleaned = normalizeFileNameSegment(raw)
    if (cleaned.isNotEmpty()) return cleaned
    val cleanedFallback = normalizeFileNameSegment(fallback)
    return cleanedFallback.ifEmpty { "biliscript-export" }
}

private fun normalizeFileNameSegment(value: String): String {
    val noSeparators = PATH_SEPARATOR_RUN.replace(value, "_")
    val replaced = INVALID_FILE_NAME_CHARS.replace(noSeparators, "_")
    val noTraversal = CONSECUTIVE_DOTS.replace(replaced, ".")
    val collapsed = WHITESPACE_RUN.replace(noTraversal, " ").trim().trim('.')
    if (collapsed.isEmpty() || collapsed == "." || collapsed == "..") return ""
    val utf8Bytes = collapsed.encodeToByteArray().size
    if (collapsed.length <= MAX_FILE_NAME_LENGTH && utf8Bytes <= MAX_FILE_NAME_UTF8_BYTES) {
        return collapsed.trim().trimEnd('.')
    }
    val suffix = SUBTITLE_COMPOUND_EXT.find(collapsed)?.value
        ?: GENERAL_FILE_EXT.find(collapsed)?.value
        ?: ""
    val suffixBytes = suffix.encodeToByteArray().size
    if (suffix.isNotEmpty() &&
        suffix.length < MAX_FILE_NAME_LENGTH - 1 &&
        suffixBytes < MAX_FILE_NAME_UTF8_BYTES - 4
    ) {
        val rawStem = collapsed.substring(0, collapsed.length - suffix.length)
        val maxStemChars = MAX_FILE_NAME_LENGTH - suffix.length
        val maxStemBytes = MAX_FILE_NAME_UTF8_BYTES - suffixBytes
        val trimmedStem = trimToLimits(rawStem, maxStemChars, maxStemBytes).trim().trimEnd('.')
        if (trimmedStem.isNotEmpty()) {
            return trimmedStem + suffix
        }
    }
    return trimToLimits(collapsed, MAX_FILE_NAME_LENGTH, MAX_FILE_NAME_UTF8_BYTES).trim().trimEnd('.')
}

private fun trimToLimits(text: String, maxChars: Int, maxBytes: Int): String {
    if (maxChars <= 0 || maxBytes <= 0 || text.isEmpty()) return ""
    val out = StringBuilder(minOf(text.length, maxChars))
    var byteCount = 0
    var index = 0
    while (index < text.length) {
        val char = text[index]
        val charLen = if (char.isHighSurrogate() && text.getOrNull(index + 1)?.isLowSurrogate() == true) 2 else 1
        if (out.length + charLen > maxChars) break
        val cpBytes = when {
            charLen == 2 -> 4
            char.code <= 0x7F -> 1
            char.code <= 0x7FF -> 2
            else -> 3
        }
        if (byteCount + cpBytes > maxBytes) break
        out.appendRange(text, index, index + charLen)
        byteCount += cpBytes
        index += charLen
    }
    return out.toString()
}
