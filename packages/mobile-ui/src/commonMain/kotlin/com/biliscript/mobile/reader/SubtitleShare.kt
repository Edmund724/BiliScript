package com.biliscript.mobile.reader

import com.biliscript.mobile.widgets.formatPlayerClock

private const val SUMMARY_PROMPT = """请根据以上视频字幕，用中文总结视频内容。

1. 用一句话概括视频的核心内容。
2. 提炼主要观点及其关键论据，标注对应时间戳。
3. 保留重要的数据、方法、步骤与结论。

仅依据字幕，不编造信息。
根据视频内容灵活组织结构，避免重复和空泛表述。"""

internal fun summaryText(
    title: String,
    author: String,
    url: String,
    cues: List<ReaderCue>,
    part: String? = null
): String {
    val hours = cues.any { it.from >= 3600 }
    if (cues.none { it.content.isNotBlank() }) return ""
    return buildString {
        if (title.isNotBlank()) appendLine("视频标题：$title")
        if (!part.isNullOrBlank()) appendLine("分 P：${part.trimEnd()}")
        if (author.isNotBlank()) appendLine("UP 主：$author")
        if (url.isNotBlank()) appendLine("视频链接：$url")
        appendLine()
        appendLine("字幕：")
        for (cue in cues) {
            if (cue.content.isBlank()) continue
            val time = formatPlayerClock(cue.from, hours).padStart(if (hours) 8 else 5, '0')
            appendLine("[$time] ${cue.content.trim()}")
        }
        appendLine()
        append(SUMMARY_PROMPT)
    }
}
