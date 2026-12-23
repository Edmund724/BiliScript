package com.biliscript.android.ui.chat

import com.biliscript.android.model.ActiveTaskItem
import com.biliscript.android.model.ChatConversationRecord
import com.biliscript.android.model.ChatMessageRecord
import com.biliscript.android.model.GENERAL_CHAT_CONTEXT_KEY
import com.biliscript.android.model.ProviderItem
import com.biliscript.android.model.VideoClip
import com.biliscript.android.store.ReaderStore
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

internal data class ChatTarget(
    val key: String,
    val conversationId: String,
    val clip: VideoClip?,
    val displayedOverview: JSONObject? = null
)

internal data class ChatTurn(
    val target: ChatTarget,
    val draft: ChatComposerDraft,
    val messages: List<ChatMessageRecord>,
    val truncate: Boolean,
    val clearDraft: Boolean
)

internal class ChatSessionEngine(
    private val store: ReaderStore,
    private val scope: CoroutineScope,
    private val isCurrent: (String, String) -> Boolean,
    private val onStarted: (String, ActiveTaskItem) -> Unit,
    private val publish: () -> Unit,
    private val deferTurn: (ChatTurn) -> Boolean = { false },
    private val onStartFailed: (String) -> Unit = {},
    private val prepareContext: suspend (String) -> Unit = {}
) {
    private data class Request(
        val record: ChatConversationRecord,
        val providerId: String?,
        val model: String?,
        val thinkingLevel: String?,
        val displayedOverview: JSONObject?
    ) {
        fun payload(requestId: String, confirmed: Boolean) = JSONObject().apply {
            put("clipKey", record.contextKey)
            put("kind", "chat")
            put("requestId", requestId)
            put("conversationId", record.id)
            put("displayedOverview", displayedOverview)
            put("messages", JSONArray().apply { record.messages.forEach { put(it.toJson()) } })
            if (!providerId.isNullOrBlank()) put("providerId", providerId)
            if (!model.isNullOrBlank()) put("model", model)
            if (!thinkingLevel.isNullOrBlank()) put("thinkingLevel", thinkingLevel)
            if (confirmed) put("costConfirmed", true)
        }
    }

    val preview = GenerationStream(scope)
    var conversation: ChatConversationRecord? = null
    val messages get() = conversation?.messages.orEmpty()
    var error: String? = null
    private var blockedProviderId: String? = null
    var costGuard: String? = null
        private set
    private var pending: Request? = null
    val requestId get() = preview.state.value?.requestId

    fun isLoaded(id: String) = id.isBlank() || conversation?.id == id

    fun matchesTerminal(id: String): Boolean = requestId?.let { it == id }
        ?: (pending != null && id.startsWith("chat-"))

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

    fun reset() {
        conversation = null
        blockedProviderId = null
        preview.replace(null)
        error = null
        dismissCostGuard()
    }

    fun dismissCostGuard() {
        costGuard = null
        pending = null
    }

    fun confirmCostGuard() {
        val retry = pending ?: return
        if (costGuard == null || !isCurrent(retry.record.contextKey, retry.record.id)) return
        dispatch(retry, confirmed = true)
    }

    fun fail(message: String, isCostGuard: Boolean = false) {
        preview.replace(null)
        if (isCostGuard || message.startsWith("费用确认：")) {
            costGuard = message
            error = null
        } else {
            costGuard = null
            error = message
        }
    }

    fun complete() {
        preview.flush()
        error = null
        dismissCostGuard()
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
        val text = input.text.trim()
        val quote = input.quote
        val body = when {
            text.isNotEmpty() -> text
            quote != null -> if (target.key == GENERAL_CHAT_CONTEXT_KEY) "请解析这段引用内容。" else "请结合视频内容解析这段引用内容。"
            else -> attachmentPrompt(target)
        }
        val user = ChatMessageRecord(
            id = ChatMessageRecord.newId("user"),
            role = "user",
            content = quote?.toPromptPrefix().orEmpty() + body,
            userInput = text.takeIf { it.isNotEmpty() },
            images = input.images,
            attachments = input.attachments,
            quote = quote
        )
        submit(target, draft, messages + user, truncate = false, consume = consume.takeIf { quickPrompt == null })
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
        val body = text.ifEmpty { attachmentPrompt(target) }
        val edited = message.copy(
            content = message.quote?.toPromptPrefix().orEmpty() + body,
            userInput = text.takeIf { it.isNotEmpty() }
        )
        submit(target, draft, messages.take(index) + edited, truncate = true, consume = null)
    }

    fun regenerate(target: ChatTarget, draft: ChatComposerDraft, message: ChatMessageRecord) {
        val end = messages.indexOfFirst { it.id == message.id }.takeIf { it >= 0 } ?: messages.size
        val index = (end - 1 downTo 0).firstOrNull { messages[it].role == "user" } ?: return
        submit(target, draft, messages.take(index + 1), truncate = true, consume = null)
    }

    private fun attachmentPrompt(target: ChatTarget) = if (target.key == GENERAL_CHAT_CONTEXT_KEY) {
        "请分析我附加的文件或图片。"
    } else {
        "请结合视频内容分析我附加的文件或图片。"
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
        val turn = ChatTurn(target, draft, next, truncate, clearDraft = consume != null)
        if (deferTurn(turn)) return
        submitReady(turn) { consume?.invoke(it) }
    }

    fun submitReady(turn: ChatTurn, consume: (ChatComposerDraft) -> Unit) {
        val (target, draft, next, truncate, clearDraft) = turn
        if (clearDraft) consume(draft.cleared())
        val id = target.conversationId.ifBlank { "conv-${UUID.randomUUID()}" }
        val existing = conversation?.takeIf { it.id == id && it.contextKey == target.key }
        val now = System.currentTimeMillis()
        val clip = target.clip
        val record = ChatConversationRecord(
            id = id,
            title = existing?.title?.takeIf { it.isNotBlank() }
                ?: next.firstOrNull { it.role == "user" }?.displayUserText()?.take(48)?.takeIf { it.isNotBlank() }
                ?: "新对话",
            contextKey = target.key,
            contextTitle = if (clip == null) "" else existing?.contextTitle?.takeIf { it.isNotBlank() } ?: clip.title,
            contextUrl = if (clip == null) "" else existing?.contextUrl?.takeIf { it.isNotBlank() } ?: clip.url,
            createdAt = existing?.createdAt ?: now,
            updatedAt = now,
            messages = next,
            rawExtraJson = existing?.rawExtraJson
        )
        conversation = record
        val request = Request(
            record, draft.overrideProviderId, draft.overrideModel, store.settings.value.chatThinkingLevel, target.displayedOverview
        )
        if (!truncate) return dispatch(request, confirmed = false)
        publish()
        scope.launch {
            store.saveConversation(record.toJson())
            if (conversation === record && isCurrent(target.key, id)) dispatch(request, confirmed = false)
        }
    }

    private fun dispatch(request: Request, confirmed: Boolean) {
        val record = request.record
        val key = record.contextKey
        val task = ActiveTaskItem(
            requestId = "chat-${UUID.randomUUID()}",
            kind = "chat",
            progress = "正在思考",
            conversationId = record.id
        )
        error = null
        costGuard = null
        pending = request
        preview.replace(task)
        onStarted(key, task)
        publish()
        scope.launch {
            try {
                prepareContext(key)
                store.startTask(request.payload(task.requestId, confirmed)).getOrThrow()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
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
        }
    }
}
