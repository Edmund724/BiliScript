package com.biliscript.reader

import androidx.compose.runtime.*
import com.biliscript.mobile.chat.ConversationDraft
import com.biliscript.mobile.reader.ConversationDrafts
import kotlinx.coroutines.*
import kotlin.uuid.Uuid

internal class GeneralChatState(
    private val runtime: CoreReader,
    scope: CoroutineScope,
    elapsed: () -> Long,
    val id: String,
    initial: TurnHistory,
    private val onPruned: (Set<String>) -> Unit = {}
) : ConversationState(runtime, scope, initial, elapsed, ordinaryId = id) {
    var saved by mutableStateOf(initial.isNotEmpty())
        private set

    override val replyTarget get() = if (saved) TaskTarget(TaskKind.GENERAL_CHAT, id) else null

    fun ask(raw: String) {
        val turn = submittedTurn(raw, 0.0) ?: return
        send(turn, turns.size, clearDraft = true)
    }

    override fun retry(turn: Turn, row: Int) = send(turn, row, clearDraft = false)

    private fun send(turn: Turn, row: Int, clearDraft: Boolean) {
        submit(turn, row, clearDraft) { previous, tools, steers, emit ->
            runtime.askGeneral(id, turn, previous, tools, steers, emit)
        }
    }

    override suspend fun save(history: TurnHistory) {
        val last = history.last()
        // 首次请求在出字前被取消或拒绝计费时，只保留本地重试入口。
        if (!saved && last.stopped && last.answer.isEmpty() && last.thinking == null && last.toolSteps.isEmpty()) return
        val pruned = runtime.saveGeneral(id, history)
        saved = true
        if (pruned.isNotEmpty()) onPruned(pruned)
    }
}

internal class GeneralConversations(
    val reader: CoreReader, private val scope: CoroutineScope, private val elapsed: () -> Long
) {
    private val drafts = ConversationDrafts<ConversationDraft>()
    private fun blank() = GeneralChatState(reader, scope, elapsed, Uuid.random().toString(), TurnHistory(), ::forget)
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

    suspend fun refresh(query: String) = coroutineScope {
        lookup?.cancel()
        val search = coroutineContext.job
        lookup = search
        listing = true
        try {
            val rows = reader.generalConversations(query)
            ensureActive()
            history = rows
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            ensureActive()
            error = "无法读取本机对话，请重新打开历史记录。"
        } finally {
            if (lookup === search) {
                lookup = null
                listing = false
            }
        }
    }

    private fun leaveCurrent() {
        val chat = current
        if (!chat.saved) {
            pending = chat
            return
        }
        drafts[null, chat.id] = chat.captureDraft()
    }

    private fun canSwitch(): Boolean {
        if (changing) return false
        if (current.generating) {
            error = "请先停止当前任务，再切换普通对话。"
            return false
        }
        error = null
        return true
    }

    fun newConversation() {
        if (!canSwitch() || current.turns.isEmpty()) return
        current.session.detach()
        if (current.saved) leaveCurrent()
        returnToDraft()
    }

    private fun returnToDraft() {
        current = pending ?: blank()
        current.session.attach()
        pending = null
    }

    suspend fun open(id: String) {
        if (id == current.id || !canSwitch()) return
        changing = true
        current.session.detach()
        try {
            val history = reader.loadGeneral(id)
            if (history == null) {
                error = "未找到这条普通对话，请刷新历史记录。"
                return
            }
            leaveCurrent()
            current = GeneralChatState(reader, scope, elapsed, id, history, ::forget).also { next ->
                drafts.take(null, id)?.let(next::restoreDraft)
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            error = "无法打开这条普通对话，请稍后重试。"
        } finally {
            current.session.attach()
            changing = false
        }
    }

    private fun forget(ids: Set<String>) {
        lookup?.cancel()
        lookup = null
        listing = false
        history = history.filterNot { it.id in ids }
        for (id in ids) {
            drafts.take(null, id)
            reader.taskHost?.forgetTask(id)
        }
    }

    suspend fun delete(id: String) {
        if (changing) return
        changing = true
        error = null
        try {
            if (current.id == id) {
                current.session.delete {
                    reader.deleteGeneral(id)
                    true
                }
            } else reader.deleteGeneral(id)
            forget(setOf(id))
            if (current.id == id) returnToDraft()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            error = "无法删除这条普通对话，请稍后重试。"
        } finally {
            changing = false
        }
    }
}
