package com.biliscript.reader

import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.*
import com.biliscript.mobile.chat.ChatFrame
import com.biliscript.mobile.chat.ChatQuoteAttachment
import com.biliscript.mobile.chat.GenerationStream
import com.biliscript.mobile.reader.ActiveTaskItem
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.filterNotNull

internal abstract class ConversationState(
    val reader: Reader,
    protected val scope: CoroutineScope,
    initial: List<Turn>,
    private val elapsed: () -> Long
) {
    val turns = mutableStateListOf<Turn>().apply { addAll(initial) }
    var draft by mutableStateOf("")
    var quote by mutableStateOf<ChatQuoteAttachment?>(null)
    val scroll = LazyListState()
    var error by mutableStateOf<String?>(null)
        private set
    var busy by mutableStateOf(false)
        private set
    protected val stream = GenerationStream(scope)
    val frames = stream.state
    open val generating get() = busy
    private var reply: Job? = null
    private var stopping = false

    fun stop() {
        if (busy) stopping = true
        reader.stop()
    }

    suspend fun awaitReply() {
        reply?.join()
    }

    protected abstract fun retry(turn: Turn, row: Int)
    protected abstract suspend fun save(history: List<Turn>)

    fun resend(row: Int, replacement: String? = null) {
        val original = turns.getOrNull(row) ?: return
        val question = (replacement ?: original.question).trim()
        if (question.isEmpty()) return
        val edited = Turn(question, original.seconds, quote = original.quote)
        retry(edited, row)
    }

    protected fun submit(
        turn: Turn, row: Int, clearDraft: Boolean,
        send: suspend (previous: List<Turn>, emit: (ChatFrame) -> Unit) -> Boolean
    ) {
        if (generating || !reader.configured) return
        val replacing = row < turns.size
        if (replacing) turns.removeRange(row, turns.size)
        val previous = turns.toList()
        turns.add(turn)
        busy = true
        stopping = false
        error = null
        if (clearDraft) {
            draft = ""
            quote = null
        }
        reply = scope.launch(start = CoroutineStart.UNDISPATCHED) {
            val events = Channel<ChatFrame>(Channel.UNLIMITED)
            val receiver = launch { for (frame in events) accept(frame) }
            val display = launch {
                frames.filterNotNull().collect { task -> turns[row] = turns[row].applyFrame(task) }
            }
            var completed = false
            try {
                // 先保存裁剪后的提问，重发途中退出应用时可从这条记录重试。
                if (replacing) save(previous + turn.copy(stopped = true))
                if (!stopping) completed = send(previous) { events.trySend(it) }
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
                    try {
                        save(turns)
                    } catch (_: Exception) {
                        error = "对话保存失败，请检查本机存储空间。"
                    } finally {
                        busy = false
                    }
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
