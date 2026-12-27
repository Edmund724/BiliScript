package com.biliscript.reader

import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import com.biliscript.mobile.chat.AiSetupPrompt
import com.biliscript.mobile.chat.ChatFrame
import com.biliscript.mobile.chat.GenerationStream
import com.biliscript.mobile.chat.OverviewFrame
import com.biliscript.mobile.reader.ActiveTaskItem
import com.biliscript.mobile.chat.MobileChat
import com.biliscript.mobile.theme.BiliEmptyStateText
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.filterNotNull

internal class ChatState(
    val reader: Reader,
    private val scope: CoroutineScope,
    val track: Transcript,
    private val notes: TrackNotes?,
    private val elapsed: () -> Long
) {
    val turns = mutableStateListOf<Turn>().apply { addAll(notes?.history.orEmpty()) }
    var draft by mutableStateOf("")
    val scroll = LazyListState()
    var error by mutableStateOf<String?>(null)
        private set
    var busy by mutableStateOf(false)
        private set
    var overview by mutableStateOf(notes?.overview)
        private set
    var summarizing by mutableStateOf(false)
        private set
    private val stream = GenerationStream(scope)
    val frames = stream.state
    var summaryError by mutableStateOf<String?>(null)
        private set
    val translation = TranslationState(reader, scope, track)
    val generating get() = busy || summarizing || translation.running

    fun stop() = reader.stop()

    fun summarize() {
        if (generating || !reader.configured) return
        summarizing = true
        summaryError = null
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            val updates = Channel<OverviewFrame>(Channel.UNLIMITED)
            val receiver = launch { for (event in updates) stream.appendOverview(event) }
            try {
                val result = reader.summarize(track) { updates.trySend(it) }
                if (result == null) {
                    summaryError = "已停止生成。"
                } else {
                    updateOverview(result)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                summaryError = "总结失败，请检查网络和模型设置后重试。"
            } finally {
                updates.close()
                withContext(NonCancellable) {
                    receiver.join()
                    stream.flush()
                    stream.replace(null)
                    summarizing = false
                }
            }
        }
    }

    fun updateOverview(result: Overview) {
        if (result.incomplete && overview?.incomplete == false) {
            summaryError = "本次生成的内容不完整，已保留原总结。"
            return
        }
        overview = result
        notes?.saveOverview(result)
    }

    fun ask(raw: String, at: Int) {
        val question = raw.trim()
        if (generating || !reader.configured || question.isEmpty()) return
        val row = turns.size
        val previous = turns.toList()
        turns.add(Turn(question, track.cues[at].from))
        busy = true
        error = null
        if (raw == draft) draft = ""
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            val events = Channel<ChatFrame>(Channel.UNLIMITED)
            val receiver = launch { for (frame in events) accept(frame) }
            val display = launch {
                frames.filterNotNull().collect { task -> turns[row] = turns[row].applyFrame(task) }
            }
            var completed = false
            try {
                completed = reader.ask(question, track, at, previous, overview) { events.trySend(it) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                error = "回答失败，请检查网络和模型设置后重试。"
            } finally {
                events.close()
                withContext(NonCancellable) {
                    receiver.join()
                    display.cancelAndJoin()
                    stream.flush()
                    val last = frames.value?.let { turns[row].applyFrame(it) } ?: turns[row]
                    turns[row] = last.copy(
                        stopped = !completed,
                        processElapsedMs = last.processElapsedMs ?: last.processStartedAtMs?.let { elapsed() - it },
                        processStartedAtMs = null
                    )
                    stream.replace(null)
                    busy = false
                    notes?.save(turns)
                }
            }
        }
    }

    private fun accept(event: ChatFrame) {
        val task = frames.value
        val start = task?.processStartedAtMs
        val frame = when {
            start == null && (event.eventType == "tool-call" || event.eventType == "tool-result" ||
                event.eventType == "reasoning" && event.data.isNotBlank()) -> event.copy(processStartedAtMs = elapsed())
            start != null && task.processElapsedMs == null && event.eventType == "token" && event.data.isNotBlank() ->
                event.copy(processElapsedMs = elapsed() - start)
            else -> event
        }
        stream.acceptChat(frame) { _, query -> if (query.isNullOrBlank()) "正在查询资料" else "正在检索：$query" }
    }

    private fun Turn.applyFrame(task: ActiveTaskItem) = copy(
        answer = task.partialText,
        thinking = task.partialThinking.takeIf { it.isNotEmpty() },
        toolSteps = task.partialToolSteps,
        notice = task.chatNotice,
        processStartedAtMs = task.processStartedAtMs,
        processElapsedMs = task.processElapsedMs
    )
}

@Composable
internal fun ChatState.Chat(selected: Int, title: String, onModels: (() -> Unit)?, jump: (Int) -> Unit) {
    val speech = LocalSpeech.current
    DisposableEffect(speech, track) {
        onDispose {
            if (speech?.active?.startsWith("answer-") == true) speech.stop()
        }
    }
    val setup: (@Composable () -> Unit)? = if (reader.configured) null else {
        {
            if (onModels == null) BiliEmptyStateText("可在字幕页将原文发给 AI。")
            else AiSetupPrompt(onOpenSettings = onModels, actionModifier = Modifier.testTag("setup-chat"))
        }
    }
    MobileChat(
        turns = turns,
        busy = busy,
        draft = draft,
        error = error,
        selectedSeconds = track.cues[selected].from,
        language = track.code,
        onDraft = { draft = it },
        onAsk = { ask(it, selected) },
        onStop = ::stop,
        onRetry = { index ->
            val turn = turns[index]
            ask(turn.question, track.indexAt(turn.seconds))
        },
        onJump = { jump(track.indexAt(it)) },
        title = title,
        trackLabel = track.label,
        sample = reader.sample,
        blocked = summarizing || translation.running,
        listState = scroll,
        overview = { OverviewPanel(selected, jump) },
        headerAction = { ReadingScaleMenu() },
        unconfigured = setup,
        activeSpeechId = speech?.active,
        onRead = speech?.let { host ->
            { id, text ->
                if (host.active == id) host.stop() else host.play(id, text)
            }
        }
    )
}
