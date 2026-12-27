package com.biliscript.reader

// 与 Android VideoShare 的默认总结提示词和时间戳格式一致。
private const val SUMMARY_PROMPT = """请根据以上视频字幕，用中文总结视频内容。

1. 用一句话概括视频的核心内容。
2. 提炼主要观点及其关键论据，标注对应时间戳。
3. 保留重要的数据、方法、步骤与结论。

仅依据字幕，不编造信息。
根据视频内容灵活组织结构，避免重复和空泛表述。"""

internal fun Video.summaryText(track: Transcript): String = buildString {
    if (title.isNotBlank()) appendLine("视频标题：$title")
    if (author.isNotBlank()) appendLine("UP 主：$author")
    if (url.isNotBlank()) appendLine("视频链接：$url")
    appendLine()
    appendLine("字幕：")
    val withHours = track.cues.any { it.start >= 3600 }
    for (cue in track.cues) {
        if (cue.text.isBlank()) continue
        val seconds = cue.start.coerceAtLeast(0.0)
        val time = if (withHours) {
            val hours = (seconds.toInt() / 3600).toString().padStart(2, '0')
            hours + ":" + clock(seconds % 3600).padStart(5, '0')
        } else {
            clock(seconds).padStart(5, '0')
        }
        appendLine("[$time] ${cue.text.trim()}")
    }
    appendLine()
    append(SUMMARY_PROMPT)
}

internal data class SubtitleQuote(val start: Double, val end: Double, val text: String) {
    fun draft(): String {
        val from = clock(start)
        val to = clock(end)
        val range = if (end > start + 0.5 && to != from) "$from - $to" else from
        return "[$range] $text"
    }

    fun share(video: Video): String {
        val link = video.url.substringBefore('#')
        val page = link.substringAfter('?', "").split('&').firstOrNull { it.matches(Regex("p=[1-9][0-9]*")) }
        val params = listOfNotNull(page, "t=" + start.toLong()).joinToString("&")
        return video.title + "\n" + draft() + "\n" + link.substringBefore('?') + "?" + params
    }
}

internal fun Transcript.quote(indices: Set<Int>): SubtitleQuote? {
    val lines = indices.sorted().mapNotNull { cues.getOrNull(it) }.filter { it.text.isNotBlank() }
    if (lines.isEmpty()) return null
    return SubtitleQuote(lines.minOf { it.start }.coerceAtLeast(0.0),
        lines.maxOf { maxOf(it.start, it.end) }, lines.joinToString("\n") { it.text.trim() })
}
