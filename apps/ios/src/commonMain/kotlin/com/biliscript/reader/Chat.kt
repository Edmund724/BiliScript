package com.biliscript.reader

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel

internal class ChatState(
    val reader: Reader,
    private val scope: CoroutineScope,
    val track: Transcript,
    private val notes: TrackNotes? = null
) {
    val turns = mutableStateListOf<Turn>().apply { addAll(notes?.history.orEmpty()) }
    val draft = TextFieldState()
    val scroll = ScrollState(0)
    var error by mutableStateOf<String?>(null)
        private set
    var busy by mutableStateOf(false)
        private set
    var overview by mutableStateOf(notes?.overview)
        private set
    var summarizing by mutableStateOf(false)
        private set
    var preview by mutableStateOf("")
        private set
    var summaryError by mutableStateOf<String?>(null)
        private set
    val generating get() = busy || summarizing

    fun stop() = reader.stop()

    fun summarize() {
        if (generating || !reader.configured) return
        summarizing = true
        summaryError = null
        preview = ""
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            val updates = Channel<String>(Channel.CONFLATED)
            val stream = launch { for (text in updates) preview = text }
            try {
                val result = reader.summarize(track) { updates.trySend(it) }
                if (result == null) {
                    summaryError = "已停止生成。"
                } else if (result.incomplete && overview?.incomplete == false) {
                    summaryError = "本次生成的内容不完整，已保留原总结。"
                } else {
                    overview = result
                    notes?.saveOverview(result)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                summaryError = "总结失败，请检查网络和模型设置后重试。"
            } finally {
                updates.close()
                stream.cancel()
                summarizing = false
                preview = ""
            }
        }
    }

    fun ask(raw: String, at: Int) {
        val question = raw.trim()
        if (generating || !reader.configured || question.isEmpty()) return
        val row = turns.size
        val previous = turns.toList()
        turns.add(Turn(question, track.cues[at].start))
        busy = true
        error = null
        if (raw == draft.text.toString()) draft.clearText()
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            val events = Channel<String>(Channel.UNLIMITED)
            val stream = launch {
                for (delta in events) {
                    val old = turns[row]
                    turns[row] = old.copy(answer = old.answer + delta)
                }
            }
            try {
                val done = reader.ask(question, track, at, previous, overview) { events.trySend(it) }
                events.close()
                stream.join()
                turns[row] = turns[row].copy(stopped = !done)
            } catch (e: CancellationException) {
                turns[row] = turns[row].copy(stopped = true)
                throw e
            } catch (e: Exception) {
                error = if (reader.sample) "读取回答失败，请重试。\n" + e.message
                    else "回答失败，请检查网络和模型设置后重试。"
                turns[row] = turns[row].copy(stopped = true)
            } finally {
                events.close()
                busy = false
                notes?.save(turns)
            }
        }
    }
}

@Composable
internal fun ChatState.Chat(selected: Int, compact: Boolean, modifier: Modifier, jump: (Chapter) -> Unit) {
    // 回答停止或完成时，重试和朗读按钮也会增加消息高度。
    LaunchedEffect(turns.size, turns.lastOrNull(), busy) {
        if (turns.isNotEmpty() && !summarizing) scroll.scrollTo(scroll.maxValue)
    }
    LaunchedEffect(summarizing) {
        if (summarizing) scroll.scrollTo(0)
    }
    Column(modifier.fillMaxHeight().background(Color(0xfff8faff)).padding(horizontal = if (compact) 16.dp else 24.dp)) {
        Row(Modifier.height(if (compact) 56.dp else 76.dp).fillMaxWidth(),verticalAlignment = Alignment.CenterVertically) {
            Text(track.label + "字幕",Modifier.weight(1f),fontSize = 19.sp,fontWeight = FontWeight.Bold)
            if (busy || !compact) {
                Text(if (busy) "接收中…" else "离线样本",Modifier.testTag("state"),
                    color = if (busy) blue else muted,fontSize = 13.sp)
            }
        }
        val body = LocalTextStyle.current.merge(LocalReadingScale.current.body)
        Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(scroll),verticalArrangement = Arrangement.spacedBy(18.dp)) {
            if (reader.configured || overview != null || summarizing) {
                ProvideTextStyle(body) { Summary(jump) { question -> ask(question, selected) } }
            }
            if (turns.isEmpty() && overview == null && !summarizing && reader.sample) {
                Text("输入关键词查找原文，或查看所选字幕的上下文。回答来自离线样本。",color = muted)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(10.dp),verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Action("查找 AI","example",!generating) { ask("查找 AI",selected) }
                    val example = if (track.code == "zh") "幻觉" else "hallucination"
                    Action("查找 " + example,"topic",!generating) { ask(example,selected) }
                }
            }
            if (turns.isEmpty() && overview == null && !summarizing && !reader.sample && reader.configured) {
                Text("发送问题时，会将当前语言的字幕和对话发送给你配置的模型服务。", color = muted)
            }
            turns.forEachIndexed { i,turn ->
                Text(turn.question,Modifier.align(Alignment.End).background(tint,radius)
                    .padding(horizontal = 16.dp,vertical = 10.dp),color = Color(0xff183e79), style = body)
                if (turn.answer.isNotEmpty()) {
                    SelectionContainer {
                        Text(turn.answer,Modifier.testTag("answer-" + i).fillMaxWidth(),style = body)
                    }
                    if (!busy || i != turns.lastIndex) SpeechButton("answer-" + i, turn.answer)
                }
                if (turn.stopped) {
                    Row(verticalAlignment = Alignment.CenterVertically,horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        Text("已停止",color = muted,fontSize = 13.sp)
                        Action("重试","retry-" + i,!generating && reader.configured) {
                            ask(turn.question, track.indexAt(turn.seconds))
                        }
                    }
                }
            }
            error?.let { Text(it,color = MaterialTheme.colorScheme.error) }
        }
        if (!reader.configured) {
            Text("点右上角「模型」配置对话服务。你也可以切到字幕页阅读或分享。", Modifier.padding(vertical = 16.dp), color = muted)
            return@Column
        }
        Row(Modifier.fillMaxWidth().height(54.dp),verticalAlignment = Alignment.CenterVertically) {
            Text("已选 " + clock(track.cues[selected].start),Modifier.weight(1f).testTag("selected"),
                fontSize = 13.sp,color = muted,style = LocalTextStyle.current.merge(numbers))
            Text("查看上下文",Modifier.testTag("context").clickable(enabled = !generating,role = Role.Button) {
                ask("查看 " + clock(track.cues[selected].start) + " 附近的字幕",selected)
            }.padding(vertical = 12.dp),fontSize = 14.sp,color = if (generating) muted else blue)
        }
        Row(Modifier.fillMaxWidth().background(Color.White,radius).border(1.dp,stroke,radius)
            .padding(start = 16.dp,top = 8.dp,bottom = 8.dp,end = 8.dp),verticalAlignment = Alignment.CenterVertically) {
            Input(draft, if (reader.sample) "输入字幕关键词" else "针对视频提问",
                Modifier.weight(1f).testTag("question")) { ask(draft.text.toString(),selected) }
            Spacer(Modifier.width(8.dp))
            if (busy) Action("停止","stop",true,primary = true) { stop() }
            else Action("发送","send",!generating && draft.text.isNotBlank(),primary = true) { ask(draft.text.toString(),selected) }
        }
        Spacer(Modifier.height(if (compact) 12.dp else 24.dp))
    }
}

@Composable
private fun ChatState.Summary(jump: (Chapter) -> Unit, followUp: (String) -> Unit) {
    val result = overview
    Column(Modifier.fillMaxWidth().background(Color.White, radius).padding(14.dp)) {
        if (summarizing || result != null) Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text("视频总结", Modifier.weight(1f), fontWeight = FontWeight.Bold)
            if (summarizing) {
                TextButton(onClick = ::stop, modifier = Modifier.testTag("stop-summary")) { Text("停止") }
            } else if (reader.configured && result != null) {
                TextButton(onClick = ::summarize, enabled = !busy) { Text("重新生成") }
            }
        }
        Column(Modifier.fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(14.dp)) {
            summaryError?.let { Text(it, color = muted) }
            when {
                summarizing -> {
                    LinearProgressIndicator(Modifier.fillMaxWidth())
                    Text(preview.ifBlank { "正在生成总结和章节…" })
                }
                result == null -> {
                    Text(if (reader.sample) "使用离线样本演示总结和章节。"
                        else "生成时会将当前语言的字幕发送给你配置的模型服务。", color = muted)
                    Action(if (summaryError == null) "生成总结和章节" else "重试", "summarize", !busy, true, ::summarize)
                }
                else -> {
                    if (result.incomplete) Text("部分内容未生成，可重新生成。", color = muted)
                    if (result.summary.isNotBlank()) {
                        SelectionContainer { Text(result.summary, Modifier.testTag("summary-text")) }
                        SpeechButton("summary", result.summary)
                    }
                    result.chapters.forEachIndexed { index, chapter ->
                        HorizontalDivider(color = stroke)
                        Column(Modifier.fillMaxWidth().testTag("chapter-" + index)
                            .clickable(role = Role.Button) { jump(chapter) }.padding(vertical = 6.dp)) {
                            Text(clock(chapter.seconds) + "   " + chapter.title, color = blue, fontWeight = FontWeight.Bold)
                            if (chapter.summary.isNotBlank()) Text(chapter.summary, Modifier.padding(top = 6.dp))
                        }
                    }
                    if (reader.configured && result.questions.isNotEmpty()) {
                        Text("继续提问", fontWeight = FontWeight.Bold)
                        result.questions.forEachIndexed { index, question ->
                            Action(question, "suggestion-" + index, !busy) { followUp(question) }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun Action(label: String, tag: String, enabled: Boolean, primary: Boolean = false, click: () -> Unit) {
    val bg = if (primary && enabled) blue else if (enabled) tint else shade
    val fg = if (!enabled) muted else if (primary) Color.White else blue
    Text(label,Modifier.testTag(tag).clip(radius).background(bg)
        .clickable(enabled = enabled,role = Role.Button,onClick = click).padding(horizontal = 16.dp,vertical = 12.dp),
        fontSize = 14.sp,color = fg,fontWeight = FontWeight.Medium)
}
