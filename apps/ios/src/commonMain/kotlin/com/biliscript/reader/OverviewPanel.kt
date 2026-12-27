package com.biliscript.reader

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import com.biliscript.mobile.reader.formatTimestampSeconds
import com.biliscript.mobile.theme.*

@Composable
internal fun ChatState.OverviewPanel(selected: Int, jump: (Int) -> Unit) {
    val colors = BiliScriptTheme.colors
    var expanded by remember(track) { mutableStateOf(turns.isEmpty()) }
    val current = overview
    if (!reader.configured && current == null) return
    BiliSurfaceCard(Modifier.testTag("reader_overview_panel")) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("视频概览", Modifier.weight(1f), style = BiliScriptTheme.typography.listTitle)
            when {
                summarizing -> TextButton(onClick = ::stop, modifier = Modifier.testTag("stop-summary")) { Text("停止") }
                current == null -> TextButton(onClick = { expanded = true; summarize() }, enabled = !generating,
                    modifier = Modifier.testTag("summarize")) { Text(if (summaryError == null) "生成概览" else "重试") }
                else -> TextButton(onClick = { expanded = !expanded }, modifier = Modifier.testTag("toggle-overview")) {
                    Text(if (expanded) "收起" else "展开")
                }
            }
        }
        summaryError?.let { Text(it, color = colors.warn) }
        if (summarizing) {
            val preview by frames.collectAsState()
            Text(preview?.partialText.orEmpty().ifBlank { "正在生成概览…" }, color = colors.textSecondary)
        } else if (expanded && current != null) {
            if (current.incomplete) Text("部分内容未生成，可重新生成。", color = colors.warn)
            SelectionContainer { Text(current.summary, Modifier.testTag("summary-text")) }
            SpeechButton("summary", current.summary)
            current.chapters.forEachIndexed { i, chapter ->
                TextButton(onClick = { jump(track.chapterIndex(chapter)) },
                    modifier = Modifier.testTag("chapter-$i")) {
                    Text("${formatTimestampSeconds(chapter.timeSec)}  ${chapter.title}")
                }
                if (chapter.summary.isNotBlank()) Text(chapter.summary,
                    style = MaterialTheme.typography.bodyMedium, color = colors.textSecondary)
            }
            if (!reader.configured) return@BiliSurfaceCard
            current.questions.forEachIndexed { i, suggestion ->
                BiliSecondaryButton(suggestion, { expanded = false; ask(suggestion, selected) },
                    Modifier.testTag("suggestion-$i"), enabled = !generating)
            }
            TextButton(onClick = ::summarize, enabled = !generating) { Text("重新生成") }
        }
    }
}
