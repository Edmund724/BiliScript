package com.biliscript.reader

import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import com.biliscript.mobile.chat.ChatQuickPromptsColumn
import com.biliscript.mobile.reader.ActiveTaskItem
import com.biliscript.mobile.reader.OverviewPanel
import com.biliscript.mobile.theme.BiliScriptSpacing

@Composable
internal fun ChatState.ChatOverview(selected: Int, duration: Double, jump: (Int) -> Unit) {
    val current = overview
    if (!reader.configured && current == null) return
    var expanded by rememberSaveable(track.code) { mutableStateOf(turns.isEmpty()) }
    val speech = LocalSpeech.current
    val active = if (summarizing) remember { ActiveTaskItem("overview", "overview") } else null
    val canGenerate = reader.configured && !busy && !translation.running
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)) {
        if (current != null && turns.isNotEmpty() && active == null) {
            TextButton(onClick = { expanded = !expanded }, modifier = Modifier.testTag("toggle-overview")) {
                Text(if (expanded) "收起概览" else "查看概览")
            }
            if (!expanded) return@Column
        }
        OverviewPanel(
            overview = current,
            activeOverviewTask = active,
            overviewStream = frames,
            errorMessage = summaryError ?: if (current?.incomplete == true) "部分内容未生成，可重新生成。" else null,
            onGenerateOverview = { expanded = true; summarize() },
            onCancelTask = { stop() },
            onJumpToBilibili = { jump(track.indexAt(it)) },
            onJumpToChapter = { jump(track.chapterIndex(it)) },
            videoDurationSec = duration,
            waitingForChat = busy,
            hasSubtitles = canGenerate,
            activeSpeechId = speech?.active,
            onRead = speech?.let { it::toggle }
        )
        if (current != null && current.questions.isNotEmpty() && canGenerate && !summarizing) {
            ChatQuickPromptsColumn(current.questions) {
                expanded = false
                ask(it, selected)
            }
        }
    }
}
