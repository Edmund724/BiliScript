package com.biliscript.reader

import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.*
import com.biliscript.mobile.chat.ChatCompactionActions
import com.biliscript.mobile.chat.ChatComposerDraft
import com.biliscript.mobile.chat.ChatFrame
import com.biliscript.mobile.chat.chatQuestion
import com.biliscript.mobile.chat.ChatQuoteAttachment
import com.biliscript.mobile.chat.GenerationStream
import com.biliscript.mobile.reader.ActiveTaskItem
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.serialization.json.JsonObject

internal val LocalReaderNotice = staticCompositionLocalOf<(String) -> Unit> { {} }

internal data class ConversationDraft(
    val input: ChatComposerDraft, val index: Int, val offset: Int, val queue: ConversationQueue
)

internal abstract class ConversationState(
    val reader: Reader,
    protected val scope: CoroutineScope,
    initial: TurnHistory,
    private val elapsed: () -> Long,
    private val ordinaryId: String?
) {
    private val video get() = ordinaryId == null
    private val rows = mutableStateListOf<StoredTurn>().apply { addAll(initial.rows) }
    val turns = TurnHistory(rows, initial.context)
    var input by mutableStateOf(ChatComposerDraft())
    var draft: String
        get() = input.text
        set(value) { input = input.copy(text = value) }
    var quote: ChatQuoteAttachment?
        get() = input.quote
        set(value) { input = input.copy(quote = value) }
    var selectingAttachments by mutableStateOf(false)
    var attachmentError by mutableStateOf<String?>(null)
    val scroll = LazyListState()
    var error by mutableStateOf<String?>(null)
        private set
    var busy by mutableStateOf(false)
        private set
    protected val stream = GenerationStream(scope)
    val frames = stream.state
    val completedReplies = MutableSharedFlow<Pair<Int, Turn>>(
        extraBufferCapacity = 1, onBufferOverflow = BufferOverflow.DROP_OLDEST
    )
    var compacting by mutableStateOf(false)
        private set
    open val generating get() = busy || compacting
    var reply: Job? = null
        private set
    private var stopping = false
    var queue = ConversationQueue()
        private set
    val acceptsFollowUp get() = busy && !stopping && !selectingAttachments && scope.isActive
    fun followUps(seconds: Double = 0.0) = queue.actions(this, seconds)

    fun captureDraft() = ConversationDraft(
        input, scroll.firstVisibleItemIndex, scroll.firstVisibleItemScrollOffset, queue.also { it.pause() }
    )

    fun restoreDraft(previous: ConversationDraft) {
        input = previous.input
        queue = previous.queue
        scroll.requestScrollToItem(previous.index, previous.offset)
    }

    fun stop() {
        if (busy || compacting) stopping = true
        queue.pause()
        reader.stop()
    }

    suspend fun awaitReply() {
        do {
            val current = reply
            current?.join()
        } while (current !== reply)
    }

    private fun snapshot() = TurnHistory(rows.toList(), turns.context)

    fun compaction(notify: (String) -> Unit) = ChatCompactionActions(
        compacting = compacting,
        available = {
            if (generating || turns.isEmpty() || !reader.configured) false
            else try {
                reader.canCompact(ordinaryId, snapshot())
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                false
            }
        },
        onCompact = { compact(notify) }
    )

    private fun compact(notify: (String) -> Unit) {
        if (generating || selectingAttachments || !reader.configured || !scope.isActive) return
        val lease = reader.taskHost?.beginTask(::stop)
        if (lease?.expired == true) return
        compacting = true
        stopping = false
        error = null
        reply = scope.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                val anchor = reader.compact(ordinaryId, snapshot())
                if (anchor != null) {
                    if (video) {
                        val compressed = turns.context.copy(summaryAnchor = anchor)
                        save(TurnHistory(rows.toList(), compressed))
                        turns.context = compressed
                    }
                    notify("对话已压缩，原始记录已保留")
                } else if (!stopping) notify("本次未压缩对话，原始记录已保留")
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                if (!stopping) error = "对话压缩失败，原始记录已保留。请检查模型设置和网络后重试。"
            } finally {
                compacting = false
                lease?.finish(TaskOutcome.CANCELLED, null)
            }
        }
    }

    protected fun submittedTurn(raw: String, seconds: Double): Turn? = makeTurn(input.copy(text = raw), seconds)

    private fun makeTurn(message: ChatComposerDraft, seconds: Double): Turn? {
        if (!message.hasPayload) return null
        return Turn(
            question = chatQuestion(message.text, message.quote, video),
            seconds = seconds,
            quote = message.quote,
            images = message.images,
            attachments = message.attachments
        )
    }

    fun sendQueued(draft: ChatComposerDraft, seconds: Double, additions: List<String>) {
        val first = checkNotNull(makeTurn(draft, seconds))
        retry(first.copy(followUpQuestions = additions), turns.size)
    }

    protected abstract val replyTarget: TaskTarget?
    protected abstract fun retry(turn: Turn, row: Int)
    protected abstract suspend fun save(history: TurnHistory)

    fun editFollowUp(row: Int, question: Int, replacement: String) {
        val previous = turns.getOrNull(row) ?: return
        if (question !in 1..previous.followUpQuestions.size || replacement.isBlank()) return
        val additions = previous.followUpQuestions.take(question - 1) + replacement.trim()
        resend(row, additions = additions)
    }

    fun resend(row: Int, replacement: String? = null, additions: List<String>? = null) {
        val original = turns.getOrNull(row) ?: return
        val question = (replacement ?: original.question).trim()
        if (question.isEmpty() && original.images.isEmpty() && original.attachments.isEmpty()) return
        val edited = Turn(
            question = chatQuestion(question, quote = null, video = video),
            seconds = original.seconds,
            quote = original.quote,
            images = original.images,
            attachments = original.attachments,
            followUpQuestions = additions ?: if (replacement == null) original.followUpQuestions else emptyList()
        )
        retry(edited, row)
    }

    protected fun submit(
        turn: Turn, row: Int, clearDraft: Boolean,
        send: suspend (
            previous: TurnHistory, onTools: (List<JsonObject>) -> Unit,
            takeSteers: TakeSteers, emit: (ChatFrame) -> Unit
        ) -> Boolean
    ) {
        if (generating || selectingAttachments || !reader.configured) return
        val lease = reader.taskHost?.beginTask(::stop)
        if (lease?.expired == true) {
            error = "请回到应用后再发送。"
            return
        }
        val replacing = row < turns.size
        if (replacing) rows.removeRange(row, rows.size)
        val previous = snapshot()
        if (replacing) turns.context = turns.context.copy(summaryAnchor = null)
        val target = reader.followUpTarget(turn.seconds)
        val additions = turn.followUpQuestions.map { followUpMessage(it) }
        rows.add(StoredTurn(turn, additions))
        busy = true
        stopping = false
        error = null
        attachmentError = null
        if (clearDraft) input = input.cleared()
        reply = scope.launch(start = CoroutineStart.UNDISPATCHED) {
            val tools = additions.toMutableList()
            val steers: TakeSteers = {
                // QuickJS 主动拉取追加提问时回到持有队列和消息列表的协程上下文。
                withContext(scope.coroutineContext.minusKey(Job)) {
                    if (target == null || !acceptsFollowUp || target.activation !== reader.activeChatModel?.activation) {
                        return@withContext emptyList()
                    }
                    queue.takeSteers(target).also { taken ->
                        if (taken.isNotEmpty()) {
                            val last = turns[row]
                            rows[row] = StoredTurn(last.copy(
                                followUpQuestions = last.followUpQuestions + taken.map { it.string("content") }
                            ))
                        }
                    }
                }
            }
            val events = Channel<ChatFrame>(Channel.UNLIMITED)
            var suggestions = emptyList<String>()
            val receiver = launch {
                for (frame in events) {
                    if (frame.eventType == "done") suggestions = frame.questions else accept(frame)
                }
            }
            val display = launch {
                frames.filterNotNull().collect { task -> rows[row] = StoredTurn(turns[row].applyFrame(task)) }
            }
            var completed = false
            try {
                // 先保存裁剪后的提问，重发途中退出应用时可从这条记录重试。
                if (replacing) save(TurnHistory(previous.rows + StoredTurn(turn.copy(stopped = true), additions), turns.context))
                if (!stopping) completed = send(previous, { tools.addAll(it) }, steers) { events.trySend(it) }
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
                    val result = last.copy(
                        stopped = !completed,
                        suggestions = if (completed) suggestions else emptyList(),
                        toolSteps = if (!completed && error == null) last.toolSteps.map { step ->
                            if (step.status == "searching") step.copy(status = "cancelled") else step
                        } else last.toolSteps,
                        processElapsedMs = last.processElapsedMs ?: last.processStartedAtMs?.let { elapsed() - it },
                        processStartedAtMs = null
                    )
                    rows[row] = StoredTurn(result, tools.toList())
                    stream.replace(null)
                    var advance = false
                    try {
                        if (completed) turns.context = previous.context
                        save(snapshot())
                        if (completed && !stopping && !result.stopped && result.answer.isNotBlank()) {
                            completedReplies.tryEmit(row to result)
                            advance = scope.isActive
                        }
                    } catch (_: Exception) {
                        error = "对话保存失败，请检查本机存储空间。"
                    } finally {
                        busy = false
                        val outcome = when {
                            stopping || !scope.isActive -> TaskOutcome.CANCELLED
                            error != null -> TaskOutcome.FAILED
                            completed -> TaskOutcome.DONE
                            else -> TaskOutcome.CANCELLED
                        }
                        lease?.finish(outcome, replyTarget)
                        if (advance) queue.drain(this@ConversationState) else queue.pause()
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
