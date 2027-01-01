package com.biliscript.android.ui.chat

import com.biliscript.mobile.chat.ChatFollowUp
import com.biliscript.mobile.chat.ChatFollowUpActions
import com.biliscript.mobile.chat.ChatFollowUpQueue
import com.biliscript.mobile.chat.ChatFrame
import com.biliscript.mobile.chat.ChatToolStep
import com.biliscript.mobile.chat.GenerationStream
import com.biliscript.mobile.chat.chatQuestion
import com.biliscript.android.assistantMessageId
import com.biliscript.android.model.ActiveTaskItem
import com.biliscript.android.model.ChatConversationRecord
import com.biliscript.android.model.ChatMessageRecord
import com.biliscript.android.model.GENERAL_CHAT_CONTEXT_KEY
import com.biliscript.android.model.GENERAL_MAIN_STREAM_ID
import com.biliscript.android.model.ProviderItem
import com.biliscript.android.model.VideoClip
import com.biliscript.android.store.ReaderStore
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

internal data class ChatTarget(
    val key: String,
    val conversationId: String,
    val clip: VideoClip?,
    val displayedOverview: JSONObject? = null,
    val segmentId: String? = null,
    val manualSegment: Boolean = false
)

internal data class ChatTurn(
    val target: ChatTarget,
    val draft: ChatComposerDraft,
    val messages: List<ChatMessageRecord>,
    val truncate: Boolean,
    val clearDraft: Boolean,
    val settings: ChatTurnSettings,
    val queued: Boolean,
    val questionCount: Int = 1
)

internal class ChatSessionEngine(
    private val store: ReaderStore,
    private val scope: CoroutineScope,
    private val queueFor: (String, String) -> ChatFollowUpQueue<AndroidFollowUp>,
    private val isCurrent: (String, String) -> Boolean,
    private val onStarted: (String, ActiveTaskItem) -> Unit,
    private val publish: () -> Unit,
    private val deferTurn: (ChatTurn) -> Boolean = { false },
    private val onStartFailed: (String) -> Unit = {},
    private val prepareContext: suspend (String) -> Unit = {}
) {
    private data class Request(
        val record: ChatConversationRecord,
        val target: ChatTarget,
        val settings: ChatTurnSettings,
        val queued: Boolean,
        val questions: List<ChatMessageRecord>?,
        val replaceFromId: String?,
        val previous: ChatConversationRecord?
    ) {
        fun payload(requestId: String, confirmed: Boolean) = JSONObject().apply {
            put("clipKey", record.contextKey)
            put("kind", "chat")
            put("requestId", requestId)
            put("conversationId", record.id)
            put("displayedOverview", target.displayedOverview)
            put("search", settings.searchJson())
            if (queued) put("chatClip", target.clip?.rawClipJson)
            if (questions != null) {
                put("incremental", true)
                put("replaceFromId", replaceFromId)
            }
            put("messages", JSONArray().apply { (questions ?: record.messages).forEach { put(it.toJson()) } })
            if (settings.providerId.isNotBlank()) put("providerId", settings.providerId)
            if (settings.model.isNotBlank()) put("model", settings.model)
            put("thinkingLevel", settings.thinkingLevel ?: "default")
            if (confirmed) put("costConfirmed", true)
        }
    }

    val preview = GenerationStream(scope)
    private val replies = MutableSharedFlow<ChatMessageRecord>(
        extraBufferCapacity = 1, onBufferOverflow = BufferOverflow.DROP_OLDEST
    )
    val completedReplies = replies.asSharedFlow()
    var conversation: ChatConversationRecord? = null
    val messages get() = conversation?.messages.orEmpty()
    var error: String? = null
    private var blockedProviderId: String? = null
    var costGuard: String? = null
        private set
    private var pending: Request? = null
    private val detached = mutableMapOf<String, Request>()

    init {
        scope.launch {
            store.host.tasks.collect { tasks ->
                if (detached.isNotEmpty()) tasks.filter { it.finished }.forEach { detached.remove(it.requestId) }
            }
        }
    }

    fun restorePreview(task: ActiveTaskItem?) {
        preview.replace(task)
        if (task == null) return
        val request = detached.remove(task.requestId) ?: return
        pending = request
        store.host.bindChatSteers(task.requestId) { takeSteers(task.requestId, request) }
    }

    val requestId get() = preview.state.value?.requestId

    fun isLoaded(id: String) = id.isBlank() || id == GENERAL_MAIN_STREAM_ID || conversation?.id == id

    suspend fun reload(
        key: String, id: String, selected: () -> Boolean, onFailure: () -> Unit = {},
        segmentId: String? = null, onLoaded: (JSONObject?) -> Unit
    ) {
        val turn = requestId
        val result = if (key == GENERAL_CHAT_CONTEXT_KEY && id == GENERAL_MAIN_STREAM_ID) {
            store.loadGeneralSegment(segmentId)
        } else store.loadConversation(id, key)
        if (!selected() || turn != requestId) return
        val json = result.getOrElse {
            if (it is CancellationException) throw it
            error = "对话加载失败，请从历史记录重新打开。"
            onFailure()
            return
        }
        error = null
        if (json != null) conversation = ChatConversationRecord.fromJson(json)
        onLoaded(json)
    }

    fun acceptFrame(frame: ChatFrame, offset: Long = 0) {
        val active = preview.state.value
        if (active != null && (active.requestId != frame.requestId || offset in 1..active.offset)) return
        preview.acceptChat(frame) { name, query ->
            val label = ChatToolStep(id = "", name = name).displayName
            query?.let { "正在$label：$it" } ?: "正在$label"
        }
    }

    fun matchesTerminal(id: String): Boolean = requestId == id

    fun selectThinkingLevel(level: String) {
        store.saveChatThinkingLevel(level) {
            error = "聊天思考强度保存失败，请重新选择。"
            publish()
        }
    }

    fun selectModel(choice: ChatModelChoice) {
        store.saveChatModel(choice.providerId, choice.model) {
            error = "模型选择保存失败，请重新选择。"
            publish()
        }
    }

    fun pauseFollowUps() {
        if (pending != null) requestId?.let { store.host.bindChatSteers(it, null) }
        conversation?.let { queueFor(it.contextKey, it.id).pause() }
    }

    fun detach() {
        if (pending != null) pauseFollowUps()
    }

    fun reset(keepConversation: Boolean = false) {
        val request = pending
        if (request != null) requestId?.let { detached[it] = request }
        detach()
        if (!keepConversation) conversation = null
        preview.replace(null)
        clearTurnError()
    }

    fun clearTurnError() {
        blockedProviderId = null
        error = null
        dismissCostGuard()
    }

    fun dismissCostGuard() {
        if (costGuard != null) restoreConversation()
        costGuard = null
        pending = null
    }

    private fun restoreConversation() {
        val request = pending ?: return
        if (conversation?.id != request.record.id || conversation?.contextKey != request.record.contextKey) return
        if (request.previous != null || request.questions != null) conversation = request.previous
    }

    fun confirmCostGuard() {
        val retry = pending ?: return
        if (costGuard == null || !isCurrent(retry.record.contextKey, retry.record.id)) return
        dispatch(retry, confirmed = true)
    }

    fun fail(message: String, isCostGuard: Boolean = false) {
        pauseFollowUps()
        preview.replace(null)
        if (pending != null && (isCostGuard || message.startsWith("费用确认："))) {
            costGuard = message
            error = null
        } else {
            restoreConversation()
            costGuard = null
            error = message
        }
    }

    fun complete(): String? {
        if (pending != null) requestId?.let { store.host.bindChatSteers(it, null) }
        preview.flush()
        error = null
        val firstUserId = pending?.questions?.firstOrNull()?.id
        dismissCostGuard()
        return firstUserId
    }

    fun finish(requestId: String, cancelled: Boolean) {
        if (requestId != this.requestId) return
        preview.replace(null)
        val record = conversation
        val reply = record?.messages?.lastOrNull { it.id == assistantMessageId(requestId) }
        if (cancelled || reply == null) {
            pauseFollowUps()
            return
        }
        if (isCurrent(record.contextKey, record.id)) replies.tryEmit(reply)
        drain()
    }

    fun followUpActions(
        target: ChatTarget,
        currentDraft: () -> ChatComposerDraft,
        consume: (ChatComposerDraft) -> Unit
    ): ChatFollowUpActions<AndroidFollowUp>? {
        if (target.conversationId.isBlank()) return null
        val queue = queueFor(target.key, target.conversationId)
        return ChatFollowUpActions(queue, store.settings.value.chatFollowUpMode == "steer", { steer ->
            val draft = currentDraft()
            if (draft.hasPayload && isCurrent(target.key, target.conversationId) &&
                queue === queueFor(target.key, target.conversationId)
            ) {
                val context = AndroidFollowUp(target, ChatTurnSettings(store.settings.value, draft))
                queue.enqueue(ChatFollowUp(context, draft, steer))
                consume(draft.cleared())
                drain()
            }
        }, ::drain)
    }

    private fun drain() {
        if (requestId != null || costGuard != null) return
        val record = conversation ?: return
        if (!isCurrent(record.contextKey, record.id)) return
        val queue = queueFor(record.contextKey, record.id)
        val next = queue.next() ?: return
        val context = next.context
        if (store.chatBusy(record.contextKey, record.id, context.target.segmentId)) return
        val draft = next.draft.copy(overrideProviderId = context.settings.providerId, overrideModel = context.settings.model)
        blockedProviderId = providerMissingKey(draft)?.id
        if (blockedProviderId != null) {
            queue.pause()
            publish()
            return
        }
        val additions = queue.takeNext(next).map { userMessage(it.context.target, it.draft) }
        val turn = ChatTurn(
            context.target, draft, messages + additions, truncate = false,
            clearDraft = false, settings = context.settings, queued = true, questionCount = additions.size
        )
        submitReady(turn) {}
    }

    private fun takeSteers(id: String, request: Request): JSONArray {
        val record = conversation ?: return JSONArray()
        if (requestId != id || request.record.id != record.id || !isCurrent(record.contextKey, record.id)) return JSONArray()
        val queue = queueFor(record.contextKey, record.id)
        val batch = queue.takeSteers(AndroidFollowUp(request.target, request.settings))
        if (batch.isEmpty()) return JSONArray()
        val additions = batch.map { userMessage(it.context.target, it.draft) }
        conversation = record.copy(messages = record.messages + additions)
        publish()
        return JSONArray().apply { additions.forEach { put(it.toJson()) } }
    }

    private fun providerMissingKey(draft: ChatComposerDraft): ProviderItem? {
        val id = draft.overrideProviderId ?: store.settings.value.defaultModel
        return store.aiProviders.value.firstOrNull { it.id == id && it.defaultAvailable && !it.chatAvailable }
    }

    fun errorFor(draft: ChatComposerDraft): String? {
        val id = blockedProviderId ?: return error
        val provider = providerMissingKey(draft)?.takeIf { it.id == id } ?: return error
        val action = if (store.aiProviders.value.any { it.chatAvailable }) "补充密钥或手动选择其他模型" else "前往设置补充密钥"
        return "${provider.name}未配置密钥，请$action。"
    }

    fun send(target: ChatTarget, draft: ChatComposerDraft, quickPrompt: String?, consume: (ChatComposerDraft) -> Unit) {
        val input = if (quickPrompt == null) draft else ChatComposerDraft(text = quickPrompt)
        if (!input.hasPayload) return
        submit(target, draft, messages + userMessage(target, input), truncate = false, consume = consume.takeIf { quickPrompt == null })
    }

    private fun userMessage(target: ChatTarget, input: ChatComposerDraft): ChatMessageRecord {
        val text = input.text.trim()
        val quote = input.quote
        val body = chatQuestion(text, quote, video = target.key != GENERAL_CHAT_CONTEXT_KEY)
        val extra = if (target.key == GENERAL_CHAT_CONTEXT_KEY && target.conversationId == GENERAL_MAIN_STREAM_ID) {
            val now = System.currentTimeMillis()
            JSONObject().apply {
                put("createdAt", now)
                target.segmentId?.takeIf { it.isNotBlank() }?.let { put("segmentId", it) }
                if (target.manualSegment) {
                    put("segmentBoundary", JSONObject().apply {
                        put("reason", "manual")
                        put("label", "手动新起一段")
                        put("createdAt", now)
                    })
                }
            }
        } else null
        return ChatMessageRecord(
            id = ChatMessageRecord.newId("user"),
            role = "user",
            content = quote?.toPromptPrefix().orEmpty() + body,
            userInput = text.takeIf { it.isNotEmpty() },
            images = input.images,
            attachments = input.attachments,
            quote = quote,
            rawExtraJson = extra
        )
    }

    fun edit(
        target: ChatTarget,
        draft: ChatComposerDraft,
        message: ChatMessageRecord,
        newText: String
    ) {
        val index = messages.indexOfFirst { it.id == message.id }
        if (index < 0) return
        val text = newText.trim()
        if (text.isEmpty() && message.images.isEmpty() && message.attachments.isEmpty()) return
        val body = chatQuestion(text, quote = null, video = target.key != GENERAL_CHAT_CONTEXT_KEY)
        val edited = message.copy(
            content = message.quote?.toPromptPrefix().orEmpty() + body,
            userInput = text.takeIf { it.isNotEmpty() }
        )
        submit(target, draft, replaceQuestion(target, index, edited), truncate = true, consume = null)
    }

    fun regenerate(target: ChatTarget, draft: ChatComposerDraft, message: ChatMessageRecord) {
        val end = messages.indexOfFirst { it.id == message.id }.takeIf { it >= 0 } ?: messages.size
        val index = (end - 1 downTo 0).firstOrNull { messages[it].role == "user" } ?: return
        submit(target, draft, replaceQuestion(target, index, messages[index]), truncate = true, consume = null)
    }

    private fun replaceQuestion(target: ChatTarget, index: Int, question: ChatMessageRecord): List<ChatMessageRecord> {
        val prefix = messages.take(index)
        if (target.conversationId != GENERAL_MAIN_STREAM_ID) return prefix + question
        fun segment(message: ChatMessageRecord) = message.rawExtraJson?.optString("segmentId").orEmpty().ifBlank { "legacy" }
        val replaced = segment(question)
        var current = replaced
        val retained = messages.drop(index + 1).filter { message ->
            if (message.role == "user") current = segment(message)
            current != replaced
        }
        val extra = JSONObject(question.rawExtraJson?.toString() ?: "{}").put("segmentId", replaced)
        return prefix + retained + question.copy(rawExtraJson = extra)
    }

    private fun submit(
        target: ChatTarget,
        draft: ChatComposerDraft,
        next: List<ChatMessageRecord>,
        truncate: Boolean,
        consume: ((ChatComposerDraft) -> Unit)?
    ) {
        blockedProviderId = providerMissingKey(draft)?.id
        if (blockedProviderId != null) {
            error = null
            publish()
            return
        }
        val turn = ChatTurn(
            target, draft, next, truncate, clearDraft = consume != null,
            settings = ChatTurnSettings(store.settings.value, draft), queued = false
        )
        if (deferTurn(turn)) return
        submitReady(turn) { consume?.invoke(it) }
    }

    fun submitReady(turn: ChatTurn, consume: (ChatComposerDraft) -> Unit) {
        val (target, draft, next, truncate, clearDraft) = turn
        val id = target.conversationId.ifBlank { "conv-${UUID.randomUUID()}" }
        val existing = conversation?.takeIf { it.id == id && it.contextKey == target.key }
        val now = System.currentTimeMillis()
        val clip = target.clip
        val main = target.key == GENERAL_CHAT_CONTEXT_KEY && id == GENERAL_MAIN_STREAM_ID
        // 自动切段由 worker 判定。生成完成前沿用可见段，提交的问题仍保留原始字段。
        val currentSegment = if (main && target.segmentId == null && !truncate) findLatestGeneralSegmentId(messages) else null
        val questions = if (main) next.takeLast(turn.questionCount) else null
        val visible = if (currentSegment == null || questions == null) next else messages + questions.map {
            it.copy(rawExtraJson = JSONObject(it.rawExtraJson?.toString() ?: "{}").put("segmentId", currentSegment))
        }
        val record = ChatConversationRecord(
            id = id,
            title = if (id == GENERAL_MAIN_STREAM_ID) "通用对话"
                else existing?.title?.takeIf { it.isNotBlank() }
                ?: next.firstOrNull { it.role == "user" }?.displayUserText()?.take(48)?.takeIf { it.isNotBlank() }
                ?: "新对话",
            contextKey = target.key,
            contextTitle = if (clip == null) "" else existing?.contextTitle?.takeIf { it.isNotBlank() } ?: clip.title,
            contextUrl = if (clip == null) "" else existing?.contextUrl?.takeIf { it.isNotBlank() } ?: clip.url,
            createdAt = existing?.createdAt ?: now,
            updatedAt = now,
            messages = visible,
            rawExtraJson = existing?.rawExtraJson
        )
        val request = Request(
            record, target, turn.settings, turn.queued,
            questions = questions,
            replaceFromId = if (main && truncate) next.last().id else null,
            previous = existing
        )
        dispatch(request, confirmed = false) { if (clearDraft) consume(draft.cleared()) }
    }

    private fun dispatch(request: Request, confirmed: Boolean, consume: () -> Unit = {}) {
        val record = request.record
        val key = record.contextKey
        val task = ActiveTaskItem(
            requestId = "chat-${UUID.randomUUID()}",
            kind = "chat",
            progress = "正在思考",
            conversationId = record.id,
            segmentId = if (request.questions != null) findLatestGeneralSegmentId(record.messages) else null
        )
        if (!store.beginChatStart(key, task)) {
            error = "当前对话正在生成，请等待完成后再发送。"
            publish()
            return
        }
        consume()
        conversation = record
        error = null
        costGuard = null
        pending = request
        preview.replace(task)
        store.host.bindChatSteers(task.requestId) { takeSteers(task.requestId, request) }
        onStarted(key, task)
        publish()
        scope.launch {
            try {
                prepareContext(key)
                store.startTask(request.payload(task.requestId, confirmed)).getOrThrow()
            } catch (cancelled: CancellationException) {
                store.host.bindChatSteers(task.requestId, null)
                throw cancelled
            } catch (failure: Exception) {
                store.host.bindChatSteers(task.requestId, null)
                detached.remove(task.requestId)
                onStartFailed(task.requestId)
                if (requestId == task.requestId) {
                    if (isCurrent(key, record.id)) {
                        fail(failure.message?.takeIf { it.isNotBlank() } ?: "无法发送对话请求，请在设置中检查 AI 平台配置。")
                    } else {
                        preview.replace(null)
                    }
                }
                publish()
            }
        }.invokeOnCompletion { store.endChatStart(key, task) }
    }
}
