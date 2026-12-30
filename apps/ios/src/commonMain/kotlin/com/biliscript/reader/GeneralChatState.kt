package com.biliscript.reader

import androidx.compose.runtime.*
import com.biliscript.mobile.chat.ConversationDraft
import com.biliscript.mobile.reader.ConversationDrafts
import kotlinx.coroutines.*
import kotlin.uuid.Uuid

internal const val GENERAL_MAIN_STREAM_ID = "general-main-stream"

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
    val isReadOnlyArchive: Boolean get() = id != GENERAL_MAIN_STREAM_ID
    var activeSegmentId by mutableStateOf<String?>(null)
        private set
    var pendingManualSegment by mutableStateOf(false)
        private set

    override val replyTarget get() = if (saved) TaskTarget(TaskKind.GENERAL_CHAT, id) else null

    fun startNewSegment() {
        if (isReadOnlyArchive) return
        activeSegmentId = "seg_${Uuid.random().toString().take(12)}"
        pendingManualSegment = true
    }

    fun ask(raw: String) {
        if (isReadOnlyArchive) return
        val turn = submittedTurn(raw, 0.0) ?: return
        pendingManualSegment = false
        send(turn, turns.size, clearDraft = true)
    }

    override fun retry(turn: Turn, row: Int) {
        if (isReadOnlyArchive) return
        send(turn, row, clearDraft = false)
    }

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
    private fun blankMain() = GeneralChatState(reader, scope, elapsed, GENERAL_MAIN_STREAM_ID, TurnHistory(), ::forget)
    private var mainStreamLoaded = false
    var current by mutableStateOf(blankMain())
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

    init {
        scope.launch { ensureMainStreamLoaded() }
    }

    suspend fun ensureMainStreamLoaded() {
        if (mainStreamLoaded) return
        mainStreamLoaded = true
        val loaded = runCatching { reader.loadGeneral(GENERAL_MAIN_STREAM_ID) }.getOrNull() ?: return
        if (current.id == GENERAL_MAIN_STREAM_ID && current.turns.isEmpty() && loaded.isNotEmpty()) {
            current.session.detach()
            current = GeneralChatState(reader, scope, elapsed, GENERAL_MAIN_STREAM_ID, loaded, ::forget)
            current.session.attach()
        }
    }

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
        if (!chat.saved) return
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
        if (!canSwitch()) return
        if (current.isReadOnlyArchive) {
            scope.launch { open(GENERAL_MAIN_STREAM_ID) }
            return
        }
        current.startNewSegment()
    }

    private fun returnToMain() {
        current = blankMain()
        current.session.attach()
        scope.launch {
            val loaded = runCatching { reader.loadGeneral(GENERAL_MAIN_STREAM_ID) }.getOrNull() ?: return@launch
            if (current.id == GENERAL_MAIN_STREAM_ID && current.turns.isEmpty() && loaded.isNotEmpty()) {
                current.session.detach()
                current = GeneralChatState(reader, scope, elapsed, GENERAL_MAIN_STREAM_ID, loaded, ::forget)
                current.session.attach()
            }
        }
    }

    suspend fun open(id: String) {
        if (id == current.id || !canSwitch()) return
        changing = true
        current.session.detach()
        try {
            val history = reader.loadGeneral(id)
            if (history == null && id != GENERAL_MAIN_STREAM_ID) {
                error = "未找到这条普通对话，请刷新历史记录。"
                return
            }
            leaveCurrent()
            current = GeneralChatState(reader, scope, elapsed, id, history ?: TurnHistory(), ::forget).also { next ->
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
            if (current.id == id) returnToMain()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            error = "无法删除这条普通对话，请稍后重试。"
        } finally {
            changing = false
        }
    }
}
