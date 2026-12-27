package com.biliscript.reader

import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import com.biliscript.mobile.chat.AiSetupPrompt
import com.biliscript.mobile.chat.MobileChat
import com.biliscript.mobile.theme.BiliEmptyStateText
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel

internal class ChatState(
    val reader: Reader,
    private val scope: CoroutineScope,
    val track: Transcript,
    private val notes: TrackNotes?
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
    var preview by mutableStateOf("")
        private set
    var summaryError by mutableStateOf<String?>(null)
        private set
    val translation = TranslationState(reader, scope, track)
    val generating get() = busy || summarizing || translation.running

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
                } else {
                    updateOverview(result)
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
            } catch (_: Exception) {
                error = "回答失败，请检查网络和模型设置后重试。"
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
