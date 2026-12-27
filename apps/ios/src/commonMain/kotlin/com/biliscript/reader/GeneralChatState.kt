package com.biliscript.reader

import androidx.compose.runtime.*
import com.biliscript.mobile.chat.ChatQuoteAttachment
import kotlinx.coroutines.*
import kotlin.uuid.Uuid

internal class GeneralChatState(
    private val runtime: CoreReader,
    scope: CoroutineScope,
    elapsed: () -> Long,
    val id: String,
    initial: TurnHistory
) : ConversationState(runtime, scope, initial, elapsed) {
    var saved by mutableStateOf(initial.isNotEmpty())
        private set

    fun ask(raw: String) {
        val question = raw.trim()
        if (question.isEmpty() && quote == null) return
        send(Turn(question.ifEmpty { "请解析这段引用内容。" }, quote = quote), turns.size, clearDraft = true)
    }

    override fun retry(turn: Turn, row: Int) = send(turn, row, clearDraft = false)

    private fun send(turn: Turn, row: Int, clearDraft: Boolean) {
        submit(turn, row, clearDraft) { previous, tools, emit ->
            runtime.askGeneral(id, turn.prompt, previous, tools, emit)
        }
    }

    override suspend fun save(history: TurnHistory) {
        val last = history.last()
        // 首次请求在出字前被取消或拒绝计费时，只保留本地重试入口。
        if (!saved && last.stopped && last.answer.isEmpty() && last.thinking == null && last.toolSteps.isEmpty()) return
        runtime.saveGeneral(id, history)
        saved = true
    }
}

internal class GeneralConversations(
    val reader: CoreReader, private val scope: CoroutineScope, private val elapsed: () -> Long
) {
    private data class Draft(val text: String, val quote: ChatQuoteAttachment?, val index: Int, val offset: Int)
    private val drafts = mutableMapOf<String, Draft>()
    private fun blank() = GeneralChatState(reader, scope, elapsed, Uuid.random().toString(), TurnHistory())
    private var pending: GeneralChatState? = null
    var current by mutableStateOf(blank())
        private set
    var history by mutableStateOf<List<GeneralChatSummary>>(emptyList())
        private set
    var error by mutableStateOf<String?>(null)
        private set
    var changing by mutableStateOf(false)
        private set
    var listing by mutableStateOf(false)
        private set
    private var lookup: Job? = null

    fun refresh(query: String) {
        lookup?.cancel()
        listing = true
        lookup = scope.launch {
            try {
                history = reader.generalConversations(query)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                error = "无法读取本机对话，请重新打开历史记录。"
            } finally {
                if (isActive) listing = false
            }
        }
    }

    private fun leaveCurrent() {
        val chat = current
        if (!chat.saved) {
            pending = chat
            return
        }
        drafts[chat.id] = Draft(
            chat.draft, chat.quote, chat.scroll.firstVisibleItemIndex, chat.scroll.firstVisibleItemScrollOffset
        )
    }

    private fun canSwitch(): Boolean {
        if (changing) return false
        if (current.busy) {
            error = "请先停止当前回答，再切换普通对话。"
            return false
        }
        error = null
        return true
    }

    fun newConversation() {
        if (!canSwitch() || current.turns.isEmpty()) return
        if (current.saved) leaveCurrent()
        current = pending ?: blank()
        pending = null
    }

    suspend fun open(id: String) {
        if (id == current.id || !canSwitch()) return
        changing = true
        try {
            val history = reader.loadGeneral(id)
            if (history == null) {
                error = "未找到这条普通对话，请刷新历史记录。"
                return
            }
            leaveCurrent()
            current = GeneralChatState(reader, scope, elapsed, id, history).also { next ->
                drafts.remove(id)?.let { previous ->
                    next.draft = previous.text
                    next.quote = previous.quote
                    next.scroll.requestScrollToItem(previous.index, previous.offset)
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            error = "无法打开这条普通对话，请稍后重试。"
        } finally {
            changing = false
        }
    }

    suspend fun delete(id: String) {
        if (changing) return
        changing = true
        error = null
        try {
            if (current.id == id) {
                current.stop()
                // 在删除之前等完最后一帧和存档，避免后台收尾重新创建已删记录。
                current.awaitReply()
            }
            reader.deleteGeneral(id)
            lookup?.cancel()
            listing = false
            history = history.filterNot { it.id == id }
            drafts.remove(id)
            if (current.id == id) {
                current = pending ?: blank()
                pending = null
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            error = "无法删除这条普通对话，请稍后重试。"
        } finally {
            changing = false
        }
    }
}
