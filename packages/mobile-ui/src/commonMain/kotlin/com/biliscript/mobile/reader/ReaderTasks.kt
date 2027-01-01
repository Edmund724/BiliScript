package com.biliscript.mobile.reader

import androidx.compose.runtime.Immutable
import com.biliscript.mobile.chat.ChatProgress
import com.biliscript.mobile.chat.ChatToolStep

internal enum class SubtitleTaskKind(val wire: String) {
    ASR("asr")
}

@Immutable
internal data class ActiveTaskItem(
    val requestId: String,
    val kind: String,
    val progress: String = "",
    override val partialText: String = "",
    val partialChapters: List<OverviewChapter> = emptyList(),
    val hasConclusion: Boolean = false,
    override val partialThinking: String = "",
    val conversationId: String? = null,
    override val partialToolSteps: List<ChatToolStep> = emptyList(),
    val chatNotice: String? = null,
    val processStartedAtMs: Long? = null,
    val processElapsedMs: Long? = null,
    val fraction: Double? = null,
    val segmentId: String? = null,
    val offset: Long = 0
) : ChatProgress {
    val subtitleKind: SubtitleTaskKind?
        get() = SubtitleTaskKind.entries.firstOrNull { it.wire == kind }
}

@Immutable
internal data class OverviewChapter(
    val title: String,
    val timeSec: Double,
    val summary: String = "",
    val toSec: Double? = null,
    val source: String? = null
)

@Immutable
internal data class OfficialSummary(val summary: String, val chapters: List<OverviewChapter>)

internal interface OverviewContent {
    val summary: String
    val chapters: List<OverviewChapter>
    val communitySupplement: List<String>
    val hasConclusion: Boolean
    val questions: List<String>
}
