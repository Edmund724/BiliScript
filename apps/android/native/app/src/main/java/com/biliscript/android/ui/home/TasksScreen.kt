package com.biliscript.android.ui.home

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import com.biliscript.android.ReaderTaskEntry
import com.biliscript.android.model.GENERAL_CHAT_CONTEXT_KEY
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.navigation.LocalBottomOverlayPadding
import com.biliscript.mobile.theme.BiliEmptyStateText
import com.biliscript.mobile.theme.BiliLazyColumn
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliSectionHeader
import com.biliscript.mobile.theme.BiliSubpageScaffold
import kotlinx.coroutines.launch

@Composable
internal fun TasksScreen(store: ReaderStore, onBack: () -> Unit, open: (ReaderTaskEntry) -> Unit) {
    val tasks by store.host.tasks.collectAsState()
    val state = rememberLazyListState()
    val scope = rememberCoroutineScope()
    val colors = BiliScriptTheme.colors
    val firstFinished = tasks.firstOrNull { it.finished }
    BiliSubpageScaffold(
        title = "任务", onBack = onBack, isScrolled = state.canScrollBackward,
        modifier = Modifier.testTag("tasks_screen")
    ) { top ->
        BiliLazyColumn(
            Modifier.fillMaxSize(), state,
            contentPadding = PaddingValues(
                start = BiliScriptTheme.pageGutter, end = BiliScriptTheme.pageGutter,
                top = top, bottom = LocalBottomOverlayPadding.current + BiliScriptSpacing.section
            ),
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
        ) {
            if (tasks.isEmpty()) item { BiliEmptyStateText("暂无转写、翻译或生成任务") }
            if (tasks.firstOrNull()?.finished == false) item { BiliSectionHeader("进行中") }
            items(tasks, key = { it.clipKey + ":" + it.requestId }) { task ->
                var cancelling by remember { mutableStateOf(false) }
                var error by remember { mutableStateOf<String?>(null) }
                if (task == firstFinished) BiliSectionHeader("本次使用中已结束")
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        val title = task.title.takeUnless { it == task.label || it.isBlank() }
                        Text(
                            if (title == null) task.label else "${task.label} · $title",
                            color = colors.textPrimary, style = MaterialTheme.typography.titleSmall,
                            maxLines = 2, overflow = TextOverflow.Ellipsis
                        )
                        Text(
                            if (cancelling && !task.finished) "正在取消…" else task.progress,
                            color = colors.textSecondary, style = MaterialTheme.typography.bodyMedium
                        )
                        if (!task.finished) error?.let { Text(it, color = colors.danger) }
                    }
                    if (!task.finished) {
                        TextButton(
                            enabled = !cancelling,
                            modifier = Modifier.testTag("task_cancel_${task.requestId}"),
                            onClick = {
                                cancelling = true
                                error = null
                                scope.launch {
                                    store.cancelTask(task.clipKey, task.requestId).onFailure {
                                        error = "未能取消任务，请打开后重试。"
                                        cancelling = false
                                    }
                                }
                            }
                        ) { Text("取消") }
                    }
                    if (task.clipKey == GENERAL_CHAT_CONTEXT_KEY || task.input.isNotBlank()) {
                        TextButton(onClick = { open(task) }) { Text("打开") }
                    }
                }
            }
        }
    }
}
