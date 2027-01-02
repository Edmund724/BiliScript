package com.biliscript.reader

import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.*
import com.biliscript.mobile.chat.ChatCompactionActions
import com.biliscript.mobile.chat.ChatComposerDraft
import com.biliscript.mobile.chat.ChatFrame
import com.biliscript.mobile.chat.chatQuestion
import com.biliscript.mobile.chat.ChatQuoteAttachment
import com.biliscript.mobile.chat.GenerationStream
import com.biliscript.mobile.chat.ConversationDraft
import com.biliscript.mobile.chat.ConversationQueue
import com.biliscript.mobile.reader.ActiveTaskItem
import com.biliscript.mobile.reader.ConversationSession
import kotlin.uuid.Uuid
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.serialization.json.JsonObject

internal val LocalReaderNotice = staticCompositionLocalOf<(String) -> Unit> { {} }

internal abstract class ConversationState(
    val reader: Reader,
    protected val scope: CoroutineScope,
    initial: TurnHistory,
    private val elapsed: () -> Long,
    private val ordinaryId: String?
) {
    private val video get() = ordinaryId == null
    protected val rows = mutableStateListOf<StoredTurn>().apply { addAll(initial.rows) }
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
        protected set
    var busy by mutableStateOf(false)
        protected set
    protected val stream = GenerationStream(scope)
    val frames = stream.state
    val completedReplies = MutableSharedFlow<Pair<Int, Turn>>(
        extraBufferCapacity = 1, onBufferOverflow = BufferOverflow.DROP_OLDEST
    )
    var compacting by mutableStateOf(false)
        private set
    open val generating get() = busy || compacting
    val queue = ConversationQueue()
    protected abstract val topicId: String
    val session = ConversationSession(scope, { reader.stop(topicId) }, queue::pause)
    val reply get() = session.reply
    private val stopping get() = session.stopping
    val acceptsFollowUp get() = busy && !stopping && !selectingAttachments && session.available

    fun captureDraft() = queue.capture(
        input, scroll.firstVisibleItemIndex, scroll.firstVisibleItemScrollOffset
    )

    fun restoreDraft(previous: ConversationDraft) {
        input = previous.input
        queue.restore(previous)
        scroll.requestScrollToItem(previous.index, previous.offset)
    }

    fun stop() {
        if (busy || compacting) session.stop() else if (generating) reader.stop()
    }

    suspend fun awaitReply() = session.awaitReply()

    private fun snapshot() = TurnHistory(rows.toList(), turns.context)

    fun compaction(notify: (String) -> Unit) = ChatCompactionActions(
        compacting = compacting,
        available = {
            if (generating || turns.isEmpty() || !reader.configured || !session.available) false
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
        if (generating || selectingAttachments || !reader.configured || !session.available) return
        val lease = reader.taskHost?.beginTask(::stop)
        if (lease?.expired == true) return
        compacting = true
        error = null
        session.launchReply {
            try {
                val anchor = reader.compact(ordinaryId, snapshot(), topicId)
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

    fun drainQueue(explicit: Boolean) {
        if (generating || selectingAttachments || !session.available) return
        if (reader.taskHost?.canStart == false) return queue.pause()
        queue.drain(explicit, reader::followUpTarget, ::sendQueued)
    }

    private fun sendQueued(draft: ChatComposerDraft, seconds: Double, additions: List<String>) {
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
        if (generating || selectingAttachments || !reader.configured || !session.available) return
        val lease = reader.taskHost?.beginTask(::stop)
        if (lease?.expired == true) {
            error = "请回到应用后再发送。"
            return
        }
        val replaced = rows.getOrNull(row)
        val replacing = replaced != null
        if (replacing) rows.removeRange(row, rows.size)
        val previous = snapshot()
        if (replacing) turns.context = turns.context.copy(summaryAnchor = null)
        val target = reader.followUpTarget(turn.seconds)
        val additions = turn.followUpQuestions.map { followUpMessage(it) }
        // 迁入的消息 ID 与当前段名、行号无关。占位、流式更新和最终提交必须定位同一条原问题。
        val entry = if (turn.segmentId != null) StoredTurn(
            turn, additions, replaced?.userId ?: Uuid.random().toString(), replaced?.assistantId ?: Uuid.random().toString()
        ) else StoredTurn(turn, additions)
        rows.add(entry)
        busy = true
        error = null
        attachmentError = null
        if (clearDraft) input = input.cleared()
        session.launchReply {
            val tools = additions.toMutableList()
            val steers: TakeSteers = {
                // QuickJS 主动拉取追加提问时回到持有队列和消息列表的协程上下文。
                withContext(scope.coroutineContext.minusKey(Job)) {
                    if (target == null || !acceptsFollowUp || target.activation !== reader.activeChatModel?.activation) {
                        return@withContext emptyList()
                    }
                    queue.pending.takeSteers(target).map { followUpMessage(it.draft.text.trim(), it.id) }.also { taken ->
                        if (taken.isNotEmpty()) {
                            val last = turns[row]
                            rows[row] = entry.copy(turn = last.copy(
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
                frames.filterNotNull().collect { task -> rows[row] = entry.copy(turn = turns[row].applyFrame(task)) }
            }
            var completed = false
            try {
                // 先保存裁剪后的提问，重发途中退出应用时可从这条记录重试。
                if (replacing) save(TurnHistory(previous.rows + entry.copy(turn = turn.copy(stopped = true)), turns.context))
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
                    rows[row] = entry.copy(turn = result, toolMessages = tools.toList())
                    stream.replace(null)
                    var advance = false
                    try {
                        if (completed) turns.context = previous.context
                        save(snapshot())
                        if (completed && !stopping && session.available && result.answer.isNotBlank()) {
                            completedReplies.tryEmit(row to result)
                            advance = true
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
                        if (advance) drainQueue(explicit = false) else queue.pause()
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
