package com.biliscript.reader

import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import com.biliscript.mobile.reader.DanmakuOriginals
import kotlinx.serialization.json.JsonObject
import com.biliscript.mobile.reader.ActiveTaskItem
import com.biliscript.mobile.reader.OfficialSummary
import com.biliscript.mobile.reader.OverviewChapter
import com.biliscript.mobile.reader.OverviewPanel
import com.biliscript.mobile.theme.BiliScriptSpacing

@Composable
internal fun ChatState.ChatOverview(
    duration: Double, sourceChapters: List<OverviewChapter>, officialSummary: OfficialSummary?, onModels: (() -> Unit)?,
    jumpToTime: (Double) -> Unit, overviewRequest: Long, jumpToChapter: ((OverviewChapter) -> Unit)?
) {
    val current = overview
    var expanded by key(overviewRequest) {
        rememberSaveable(track.code, turns.isEmpty()) { mutableStateOf(turns.isEmpty() || overviewRequest != 0L) }
    }
    val speech = LocalSpeech.current
    val active = if (summarizing) remember { ActiveTaskItem("overview", "overview") } else null
    val canGenerate = reader.configured && !busy && !translation.running
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)) {
        if (current != null && turns.isNotEmpty() && active == null && reader.configured) {
            TextButton(onClick = { expanded = !expanded }, modifier = Modifier.testTag("toggle-overview")) {
                Text(if (expanded) "收起概览" else "查看概览")
            }
            if (!expanded) return@Column
        }
        OverviewPanel(
            overview = current,
            activeOverviewTask = active,
            overviewStream = overviewFrames,
            errorMessage = summaryError ?: if (current?.incomplete == true) "部分内容未生成，可重新生成。" else null,
            onGenerateOverview = { expanded = true; summarize() },
            onDeepGenerate = { expanded = true; summarize(deep = true) },
            onCancelTask = { stop() },
            onJumpToBilibili = jumpToTime,
            onJumpToChapter = jumpToChapter,
            sourceChapters = sourceChapters,
            officialSummary = officialSummary,
            aiProviderConfigured = reader.configured || onModels == null,
            onOpenAiSettings = { onModels?.invoke() },
            videoDurationSec = duration,
            waitingForChat = busy || !reader.configured && onModels == null,
            hasSubtitles = canGenerate,
            summaryIncludeComments = reader.chatSettings.summaryIncludeComments,
            summaryIncludeDanmaku = reader.chatSettings.summaryIncludeDanmaku,
            activeSpeechId = speech?.active,
            onRead = speech?.let { it::toggle }
        )
        if (reader.chatSettings.summaryIncludeDanmaku) {
            val digest = reader.danmaku(track) ?: turns.context.danmakuDigest
                ?: current?.analysis?.get("danmakuDigest") as? JsonObject
            if (digest != null) DanmakuOriginals(digest, jumpToTime)
        }
    }
}
