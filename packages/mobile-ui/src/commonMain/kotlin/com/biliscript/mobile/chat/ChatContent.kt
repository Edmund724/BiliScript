package com.biliscript.mobile.chat

import androidx.compose.runtime.Immutable
import com.biliscript.mobile.reader.SubtitleQuoteDraft
import com.biliscript.mobile.reader.formatTimestampSeconds

internal interface ChatReply {
    val content: String
    val thinking: String?
    val toolSteps: List<ChatToolStep>
    val stopped: Boolean
    val processElapsedMs: Long?
}

internal interface ChatProgress {
    val partialText: String
    val partialThinking: String
    val partialToolSteps: List<ChatToolStep>
}

@Immutable
internal data class ChatComposerDraft(
    val text: String = "",
    val quote: ChatQuoteAttachment? = null,
    val images: List<ChatImageAttachment> = emptyList(),
    val attachments: List<ChatTextAttachment> = emptyList(),
    val overrideProviderId: String? = null,
    val overrideModel: String? = null
) {
    fun cleared() = copy(text = "", quote = null, images = emptyList(), attachments = emptyList())

    val hasPayload: Boolean
        get() = text.isNotBlank() ||
            quote != null ||
            images.isNotEmpty() ||
            attachments.isNotEmpty()
}

internal fun ChatComposerDraft.isGeneralNewChatCommand(): Boolean =
    quote == null && images.isEmpty() && attachments.isEmpty() && text.trim().equals("/new", ignoreCase = true)

internal fun chatQuestion(text: String, quote: ChatQuoteAttachment?, video: Boolean): String =
    text.trim().ifEmpty {
        when {
            quote != null -> if (video) "请结合视频内容解析这段引用内容。" else "请解析这段引用内容。"
            video -> "请结合视频内容分析我附加的文件或图片。"
            else -> "请分析我附加的文件或图片。"
        }
    }

@Immutable
internal data class ChatQuoteAttachment(
    val text: String,
    val secondaryText: String? = null,
    val startSec: Double? = null,
    val endSec: Double? = null,
    val sourceLabel: String = "",
    val sourceRole: String? = null
) {
    val resolvedSourceLabel: String
        get() {
            if (sourceLabel.isNotBlank()) return sourceLabel
            if (startSec != null) {
                val start = formatTimestampSeconds(startSec)
                val end = endSec?.let(::formatTimestampSeconds)
                val range = if (endSec != null && endSec > startSec + 0.5 && end != null && end != start) {
                    "$start - $end"
                } else {
                    start
                }
                return "引用字幕 · $range"
            }
            return when (sourceRole) {
                "user" -> "引用用户消息"
                else -> "引用 AI 回复"
            }
        }

    fun toPromptPrefix(): String {
        val cleanText = text.replace("\r\n", "\n").replace("\r", "\n").trim()
        if (cleanText.isEmpty()) return ""
        if (startSec != null) {
            val start = formatTimestampSeconds(startSec)
            val end = endSec?.let(::formatTimestampSeconds)
            val range = if (endSec != null && endSec > startSec + 0.5 && end != null && end != start) {
                "$start - $end"
            } else {
                start
            }
            val lines = buildList {
                val primaryLines = cleanText.lines().filter { it.isNotBlank() }
                if (primaryLines.isNotEmpty()) {
                    add("> [$range] ${primaryLines.first()}")
                    primaryLines.drop(1).forEach { add("> $it") }
                }
                secondaryText?.trim()?.lines()?.filter { it.isNotBlank() }?.forEach { add("> $it") }
            }
            return if (lines.isEmpty()) "" else "${lines.joinToString("\n")}\n\n"
        }
        val roleLabel = if (sourceRole == "user") "用户历史消息" else "AI 回复"
        val quotedLines = cleanText.lines().joinToString("\n") { "> $it" }
        return "<quoted_message source=\"$roleLabel\">\n$quotedLines\n</quoted_message>\n\n"
    }

    companion object {
        fun fromSubtitleQuote(draft: SubtitleQuoteDraft): ChatQuoteAttachment = ChatQuoteAttachment(
            text = draft.text,
            startSec = draft.startSec,
            endSec = draft.endSec,
            sourceLabel = "引用字幕 · ${draft.timeRangeLabel}",
            sourceRole = null
        )
    }
}

@Immutable
internal data class ChatSearchSourceItem(
    val title: String,
    val url: String,
    val snippet: String,
    val paid: Boolean,
    val displayDomain: String
)

@Immutable
internal data class ChatToolStep(
    val id: String,
    val name: String,
    val query: String? = null,
    val status: String = "done",
    val sources: List<ChatSearchSourceItem> = emptyList()
) {
    val displayName: String
        get() = when (name) {
            "web_search" -> "联网搜索"
            "read_subtitles" -> "检索字幕"
            "read_transcript_range" -> "读取字幕片段"
            "read_external_url" -> "读取网页"
            "capture_video_frame_at_time", "capture_current_video_frame" -> "采样视频画面"
            "manage_video_notes" -> "管理笔记"
            "get_bilibili_video_info" -> "查询 B 站视频信息"
            "get_bilibili_subtitles" -> "获取 B 站字幕"
            "get_bilibili_hot_comments" -> "读取 B 站评论"
            "get_bilibili_danmaku_summary" -> "读取 B 站弹幕"
            "query_bilibili_personal_library" -> "查询 B 站片单与历史"
            else -> name.ifBlank { "工具调用" }
        }
}
