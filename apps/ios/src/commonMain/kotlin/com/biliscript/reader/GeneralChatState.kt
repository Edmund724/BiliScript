package com.biliscript.reader

import androidx.compose.runtime.*
import com.biliscript.mobile.chat.ConversationDraft
import com.biliscript.mobile.chat.GeneralSegmentMessage
import com.biliscript.mobile.chat.generalSegmentEntries
import com.biliscript.mobile.chat.isGeneralNewChatCommand
import com.biliscript.mobile.reader.ConversationDrafts
import kotlinx.coroutines.*
import kotlin.time.Clock
import kotlin.uuid.Uuid

internal const val GENERAL_MAIN_STREAM_ID = com.biliscript.mobile.reader.GENERAL_MAIN_STREAM_ID

private val Turn.generalSegment get() = segmentId?.trim()?.takeIf { it.isNotEmpty() } ?: "legacy"

internal class GeneralChatState(
    private val runtime: CoreReader,
    scope: CoroutineScope,
    elapsed: () -> Long,
    val id: String,
    initial: TurnHistory,
    private val onPruned: (Set<String>) -> Unit = {},
    private val onSaved: (TurnHistory) -> Unit = {},
    private val onSplit: (String, ConversationDraft) -> Unit = { _, _ -> }
) : ConversationState(runtime, scope, initial, elapsed, ordinaryId = id) {
    var selected = false
    var saved by mutableStateOf(initial.isNotEmpty())
        private set
    var activeSegmentId by mutableStateOf(
        if (id == GENERAL_MAIN_STREAM_ID) initial.lastOrNull()?.generalSegment ?: "seg_${Uuid.random()}" else null
    )
        private set
    val entryId get() = activeSegmentId ?: "chat:$id"

    override val topicId get() = activeSegmentId ?: id
    override val replyTarget get() = if (saved) TaskTarget(TaskKind.GENERAL_CHAT, id, activeSegmentId) else null

    fun ask(raw: String) {
        val turn = submittedTurn(raw, 0.0) ?: return
        if (generating || selectingAttachments || !reader.configured || !session.available || reader.taskHost?.canStart == false) return
        val previous = turns.lastOrNull()
        if (previous == null || selected || activeSegmentId == null) {
            send(turn, turns.size, clearDraft = true)
            return
        }
        val submitted = input
        val queued = queue.pending.items
        busy = true
        session.launchReply {
            val next = try {
                runtime.nextGeneralSegment(previous, turn)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                error = "无法读取对话上下文，请重试。"
                return@launchReply
            } finally {
                busy = false
            }
            if (session.stopping || !session.available) return@launchReply
            if (next != activeSegmentId) {
                // 切段判定期间新排入的追问跟随本轮，先前暂停的队列留在原段。
                val previousIds = queued.mapTo(mutableSetOf()) { it.id }
                val retained = queue.pending.items.filter { it.id in previousIds }
                onSplit(entryId, ConversationDraft(
                    submitted.cleared(), scroll.firstVisibleItemIndex, scroll.firstVisibleItemScrollOffset,
                    retained.map { it.copy(paused = true) }
                ))
                retained.forEach { queue.pending.update(it, null) }
                rows.clear()
                activeSegmentId = next
                saved = false
            }
            send(turn, turns.size, clearDraft = input == submitted)
        }
    }

    override fun retry(turn: Turn, row: Int) = send(turn, row, clearDraft = false)

    private fun send(turn: Turn, row: Int, clearDraft: Boolean) {
        val message = activeSegmentId?.let {
            turn.copy(segmentId = it, createdAtMs = Clock.System.now().toEpochMilliseconds())
        } ?: turn
        submit(message, row, clearDraft) { previous, tools, steers, emit ->
            runtime.askGeneral(id, message, previous, tools, steers, emit)
        }
    }

    override suspend fun save(history: TurnHistory) {
        val last = history.last()
        // 首次请求在出字前被取消或拒绝计费时，只保留本地重试入口。
        if (!saved && last.stopped && last.answer.isEmpty() && last.thinking == null && last.toolSteps.isEmpty()) return
        val (pruned, canCompact) = runtime.saveGeneral(id, history)
        saved = true
        if (activeSegmentId != null) onSaved(history)
        if (pruned.isNotEmpty()) onPruned(pruned)
        if (!canCompact || last.stopped || activeSegmentId == null || queue.hasItems) return
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                runtime.compactAfterReply(history)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                // 压缩失败仍可用原文续聊，下一轮再按共享预算检查。
            }
        }
    }
}

internal class GeneralConversations(
    val reader: CoreReader, private val scope: CoroutineScope, private val elapsed: () -> Long
) {
    private val drafts = ConversationDrafts<ConversationDraft>()
    private val background = mutableStateListOf<GeneralChatState>()
    private var stream by mutableStateOf<List<StoredTurn>>(emptyList())
    private fun main(segment: String? = null): GeneralChatState {
        val initial = TurnHistory(stream.filter { it.turn.generalSegment == segment })
        return GeneralChatState(reader, scope, elapsed, GENERAL_MAIN_STREAM_ID, initial, ::forget, { saved ->
            stream = stream.filterNot { it.turn.generalSegment == saved.last().generalSegment } + saved.rows
            updateIndex()
        }) { id, draft -> drafts[null, id] = draft }
    }

    var current by mutableStateOf(main())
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
    private var indexing: Job? = null
    private var resumeLatest = true
    private val loading = scope.launch {
        try {
            val loaded = reader.loadGeneral(GENERAL_MAIN_STREAM_ID) ?: return@launch
            stream = loaded.rows
            updateIndex()
            if (resumeLatest && current.turns.isEmpty() && !current.input.hasPayload && !current.generating && loaded.isNotEmpty()) {
                switch(main(loaded.last().generalSegment))
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            error = "无法读取通用对话，请重新打开历史记录。"
        }
    }

    suspend fun ensureMainStreamLoaded() = loading.join()

    private fun updateIndex() {
        if (indexing?.isActive == true) return
        indexing = scope.launch {
            try {
                reader.backfillGeneralIndex()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                // 待处理项由存储层保留，下一次消息变动时继续。
            }
        }
    }

    fun entries(includeLive: Boolean = true, localDate: (Long) -> String) = generalSegmentEntries(buildList {
        val pending = if (includeLive) (background + current).filter {
            it.activeSegmentId != null && it.turns.isNotEmpty()
        } else emptyList()
        val segments = pending.mapTo(mutableSetOf()) { it.entryId }
        val visible = stream.filterNot { it.turn.generalSegment in segments } + pending.flatMap { it.turns.rows }
        for ((turn) in visible) {
            val segment = turn.generalSegment
            val createdAt = turn.createdAtMs ?: 0L
            add(GeneralSegmentMessage(segment, "user", turn.question, createdAt))
            for (extra in turn.followUpQuestions) add(GeneralSegmentMessage(segment, "user", extra, createdAt))
            add(GeneralSegmentMessage(segment, "assistant", turn.answer, createdAt))
        }
    }, localDate)

    suspend fun refresh(query: String) = coroutineScope {
        lookup?.cancel()
        val search = coroutineContext.job
        lookup = search
        listing = true
        try {
            val rows = reader.generalConversations(query)
            ensureActive()
            history = rows.filterNot { it.id == GENERAL_MAIN_STREAM_ID }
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

    private fun retainDraft(chat: GeneralChatState) {
        chat.session.detach()
        drafts[null, if (chat.saved) chat.entryId else ""] = chat.captureDraft()
    }

    private fun switch(next: GeneralChatState, deleted: Boolean = false) {
        val previous = current
        if (next === previous) return
        if (!deleted) {
            if (previous.generating) {
                previous.queue.pause()
                background.add(previous)
                scope.launch {
                    previous.awaitReply()
                    if (previous.saved && background.remove(previous)) retainDraft(previous)
                }
            } else retainDraft(previous)
        }
        if (!background.remove(next)) {
            drafts.take(null, if (next.saved) next.entryId else "")?.let(next::restoreDraft)
        }
        current = next
    }

    private fun resolveSegment(id: String?): GeneralChatState =
        background.firstOrNull { it.activeSegmentId != null && it.activeSegmentId == id } ?: main(id)

    private fun canSwitch(): Boolean {
        if (changing) return false
        if (current.selectingAttachments) {
            error = "请先完成当前操作，再切换对话。"
            return false
        }
        error = null
        return true
    }

    fun submit(raw: String) {
        if (!current.input.copy(text = raw).isGeneralNewChatCommand()) {
            current.ask(raw)
            return
        }
        if (!canSwitch()) return
        current.draft = ""
        startNew()
    }

    fun newConversation() {
        if (!canSwitch()) return
        startNew()
    }

    private fun startNew() {
        resumeLatest = false
        if (current.turns.isNotEmpty()) switch(main())
    }

    fun selectSegment(segment: String) {
        if (!canSwitch()) return
        if (current.activeSegmentId != segment) {
            if (background.none { it.activeSegmentId == segment } && stream.none { it.turn.generalSegment == segment }) return
            switch(resolveSegment(segment))
        }
        current.selected = true
    }

    suspend fun open(id: String) {
        ensureMainStreamLoaded()
        if (!canSwitch()) return
        if (id == GENERAL_MAIN_STREAM_ID) {
            val latest = stream.lastOrNull()?.turn?.generalSegment
            if (latest != current.activeSegmentId) switch(resolveSegment(latest))
            return
        }
        if (id == current.id) return
        background.firstOrNull { it.id == id }?.let { return switch(it) }
        changing = true
        try {
            val history = reader.loadGeneral(id)
            if (history == null) {
                error = "未找到这条普通对话，请刷新历史记录。"
                return
            }
            switch(GeneralChatState(reader, scope, elapsed, id, history, ::forget))
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            error = "无法打开这条普通对话，请稍后重试。"
        } finally {
            changing = false
        }
    }

    private fun forget(ids: Set<String>) {
        lookup?.cancel()
        lookup = null
        listing = false
        history = history.filterNot { it.id in ids }
        for (id in ids) {
            drafts.take(null, "chat:$id")
            reader.taskHost?.forgetTask(id)
        }
    }

    suspend fun delete(entryId: String) {
        ensureMainStreamLoaded()
        if (changing) return
        changing = true
        error = null
        val active = current.entryId == entryId
        suspend fun remove(): Boolean {
            if (entryId.startsWith("chat:")) {
                val id = entryId.removePrefix("chat:")
                reader.deleteGeneral(id)
                forget(setOf(id))
            } else {
                reader.deleteGeneralSegment(entryId)
                reader.taskHost?.forgetChat(TaskTarget(TaskKind.GENERAL_CHAT, GENERAL_MAIN_STREAM_ID, entryId))
                stream = stream.filterNot { it.turn.generalSegment == entryId }
                updateIndex()
                if (stream.isEmpty()) forget(setOf(GENERAL_MAIN_STREAM_ID))
            }
            return true
        }
        try {
            val chat = if (active) current else background.firstOrNull { it.entryId == entryId }
            if (chat != null) {
                chat.session.delete(::remove)
                background.remove(chat)
            } else remove()
            if (active) switch(resolveSegment(stream.lastOrNull()?.turn?.generalSegment), deleted = true)
            drafts.take(null, entryId)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            error = "无法删除这条普通对话，请稍后重试。"
        } finally {
            changing = false
        }
    }
}
