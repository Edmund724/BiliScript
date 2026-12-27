package com.biliscript.reader

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.key.*
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.reader.formatTimestampSeconds
import com.biliscript.mobile.theme.*
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel

internal class ChatState(
    private val reader: Reader,
    private val scope: CoroutineScope,
    val track: Transcript,
    private val notes: TrackNotes?
) {
    val sample = reader.sample
    val turns = mutableStateListOf<Turn>().apply { notes?.let { addAll(it.history) } }
    var draft by mutableStateOf("")
    val scroll = ScrollState(0)
    var error by mutableStateOf<String?>(null)
        private set
    var busy by mutableStateOf(false)
        private set

    fun stop() = reader.stop()

    fun ask(raw: String, at: Int) {
        val question = raw.trim()
        if (busy || question.isEmpty()) return
        val row = turns.size
        val previous = turns.toList()
        turns.add(Turn(question, track.cues[at].from))
        busy = true
        error = null
        draft = ""
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            val events = Channel<String>(Channel.UNLIMITED)
            val stream = launch {
                for (delta in events) {
                    val old = turns[row]
                    turns[row] = old.copy(answer = old.answer + delta)
                }
            }
            try {
                val done = reader.ask(question,track, at,previous) { events.trySend(it) }
                events.close()
                stream.join()
                turns[row] = turns[row].copy(stopped = !done)
            } catch (e: CancellationException) {
                turns[row] = turns[row].copy(stopped = true)
                throw e
            } catch (_: Exception) {
                error = "读取回答失败，请检查网络和模型设置。"
                turns[row] = turns[row].copy(stopped = true)
            } finally {
                events.close()
                notes?.save(turns)
                busy = false
            }
        }
    }
}

@Composable
internal fun ChatState.Chat(selected: Int) {
    val colors = BiliScriptTheme.colors
    val gutter = BiliScriptTheme.pageGutter
    val time = formatTimestampSeconds(track.cues[selected].from)
    LaunchedEffect(scroll.maxValue, track) { scroll.scrollTo(scroll.maxValue) }
    Column(Modifier.fillMaxSize().padding(horizontal = gutter)) {
        Row(
            Modifier.heightIn(min = BiliScriptTouchMin).fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                track.label,
                Modifier.weight(1f),
                style = BiliScriptTheme.typography.listTitle,
                color = colors.textPrimary
            )
            BiliStatusDot(
                when {
                    busy -> "接收中…"
                    sample -> "离线样本"
                    else -> "${turns.size} 轮"
                },
                tone = if (busy) BiliStatusTone.ACCENT else BiliStatusTone.NEUTRAL,
                modifier = Modifier.testTag("state")
            )
        }
        Column(
            Modifier.weight(1f).fillMaxWidth().verticalScroll(scroll),
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.group)
        ) {
            if (turns.isEmpty() && sample) {
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related),
                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                ) {
                    BiliSecondaryButton("查找 AI", { ask("查找 AI", selected) }, Modifier.testTag("example"))
                    val example = if (track.code == "zh") "幻觉" else "hallucination"
                    BiliSecondaryButton("查找 $example", { ask(example, selected) }, Modifier.testTag("topic"))
                }
            }
            turns.forEachIndexed { i, turn ->
                Text(
                    turn.question,
                    Modifier.align(Alignment.End).background(colors.accentSoft, MaterialTheme.shapes.large)
                        .padding(horizontal = BiliScriptSpacing.group, vertical = BiliScriptSpacing.item),
                    style = MaterialTheme.typography.bodyLarge,
                    color = colors.textPrimary
                )
                if (turn.answer.isNotEmpty()) {
                    SelectionContainer {
                        Text(
                            turn.answer, Modifier.testTag("answer-$i").fillMaxWidth(),
                            style = MaterialTheme.typography.bodyLarge,
                            color = colors.textPrimary
                        )
                    }
                }
                if (turn.stopped) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
                    ) {
                        Text("已停止", style = BiliScriptTheme.typography.supportingText, color = colors.textSecondary)
                        BiliSecondaryButton("重试", { ask(turn.question, track.indexAt(turn.seconds)) }, Modifier.testTag("retry-$i"), enabled = !busy)
                    }
                }
            }
            error?.let { Text(it, color = colors.danger) }
        }
        Row(
            Modifier.fillMaxWidth().padding(vertical = BiliScriptSpacing.related),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                "已选 $time", Modifier.weight(1f).testTag("selected"),
                style = tabularNumberStyle(BiliScriptTheme.typography.listMetadata),
                color = colors.textSecondary
            )
            BiliSecondaryButton(
                "查看上下文", { ask("查看 $time 附近的字幕", selected) },
                Modifier.testTag("context"), enabled = !busy, minHeight = BiliScriptTouchMin
            )
        }
        Row(
            Modifier.fillMaxWidth().padding(bottom = BiliScriptSpacing.item),
            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related),
            verticalAlignment = Alignment.CenterVertically
        ) {
            BiliInputField(
                value = draft,
                onValueChange = { draft = it },
                placeholder = if (sample) "输入字幕关键词" else "询问视频内容",
                inputTestTag = "question",
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                onKeyboardAction = { ask(draft, selected) },
                modifier = Modifier.weight(1f).onPreviewKeyEvent {
                    if (it.key == Key.Enter && it.type == KeyEventType.KeyDown && !it.isShiftPressed) {
                        ask(draft, selected)
                        true
                    } else false
                }
            )
            if (busy) {
                BiliSecondaryButton("停止", ::stop, Modifier.testTag("stop"))
            } else {
                BiliPrimaryButton("发送", { ask(draft, selected) }, Modifier.testTag("send"), enabled = draft.isNotBlank())
            }
        }
    }
}
