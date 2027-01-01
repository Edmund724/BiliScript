package com.biliscript.mobile.chat

import kotlin.time.Clock
import kotlin.time.Duration.Companion.days
import kotlin.time.Instant

internal data class GeneralSegmentMessage(
    val segmentId: String,
    val role: String,
    val text: String,
    val createdAtMs: Long
)

private val CODE_FENCE_RE = Regex("```[\\s\\S]*?```")
private val INLINE_CODE_RE = Regex("`([^`]+)`")
private val MD_IMAGE_RE = Regex("!\\[[^\\]]*]\\([^)]*\\)")
private val MD_LINK_RE = Regex("\\[([^\\]]+)]\\([^)]*\\)")
private val MD_PREFIX_RE = Regex("(?m)^\\s{0,3}(?:#{1,6}\\s+|[-*+]\\s+|\\d+\\.\\s+|>\\s+)")
private val MD_EMPH_RE = Regex("[*_~]+")
private val MULTI_SPACE_RE = Regex("\\s+")
private val SENTENCE_END_RE = Regex("[。！？]|[.?!](?=\\s|$)")

private fun cleanCardSnippet(raw: String): String =
    raw.replace(CODE_FENCE_RE, " ")
        .replace(INLINE_CODE_RE, "$1")
        .replace(MD_IMAGE_RE, " ")
        .replace(MD_LINK_RE, "$1")
        .replace(MD_PREFIX_RE, "")
        .replace(MD_EMPH_RE, "")
        .replace(MULTI_SPACE_RE, " ")
        .trim()

// 宿主按系统时区返回 yyyy-MM-dd，避免以 UTC 午夜拆分本地同一天的聊天。
internal fun generalSegmentEntries(
    messages: List<GeneralSegmentMessage>,
    localDate: (Long) -> String
): List<ConversationEntry> {
    if (messages.isEmpty()) return emptyList()
    val now = Clock.System.now().toEpochMilliseconds()
    val today = localDate(now)
    val yesterday = (Instant.parse("${today}T00:00:00Z") - 1.days).toString().substringBefore('T')
    return messages.groupBy { it.segmentId }.mapNotNull { (id, segment) ->
        val visible = segment.filter { it.role == "user" || it.role == "assistant" }
        if (visible.isEmpty()) return@mapNotNull null
        val first = visible.firstOrNull { it.role == "user" }?.text.orEmpty().trim().lineSequence().first()
        val line = cleanCardSnippet(first)
        val title = SENTENCE_END_RE.find(line)?.let { line.take(it.range.last + 1) } ?: line
        val summary = visible.asSequence().filter { it.role == "assistant" }
            .map { cleanCardSnippet(it.text) }.firstOrNull { it.isNotBlank() }.orEmpty()
        val created = segment.asSequence().map { it.createdAtMs }.filter { it > 0L }.minOrNull() ?: now
        val updated = segment.maxOf { it.createdAtMs }.coerceAtLeast(created)
        val label = when (val date = localDate(updated)) {
            today -> "今天"
            yesterday -> "昨天"
            else -> {
                val (year, month, day) = date.split('-')
                val prefix = if (year == today.substringBefore('-')) "" else "${year}年"
                "$prefix${month.trimStart('0')}月${day.trimStart('0')}日"
            }
        }
        ConversationEntry(
            id = id,
            title = title.take(48).ifBlank { "通用对话" },
            excerpt = summary.take(96),
            messageCount = visible.size,
            createdAtMs = created,
            updatedAtMs = updated,
            dateLabel = label,
            searchText = visible.joinToString("\n") { it.text }.lowercase()
        )
    }
}

internal fun ConversationEntry.matchesSegment(terms: List<String>): Boolean = terms.all {
    it in searchText || title.contains(it, ignoreCase = true) || excerpt.contains(it, ignoreCase = true)
}

internal fun segmentSearchTerms(query: String): List<String> = query.lowercase().split(MULTI_SPACE_RE)
