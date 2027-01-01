package com.biliscript.android.ui.chat

import android.os.Bundle
import kotlinx.coroutines.flow.MutableStateFlow
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.biliscript.mobile.core.MobileArticle
import com.biliscript.mobile.chat.ChatFollowUpQueue
import com.biliscript.mobile.reader.ConversationDrafts
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import com.biliscript.android.ui.reader.PendingTranscription
import com.biliscript.android.ui.reader.ReaderSessionState

internal class SegmentDraft {
    val editorId = java.util.UUID.randomUUID().toString()
    val input = MutableStateFlow(ChatComposerDraft())
    val queue = ChatFollowUpQueue(AndroidFollowUp::compatibleWith)
}

internal class ReaderDrafts(private val segments: ConversationDrafts<SegmentDraft> = ConversationDrafts()) {
    val subtitleQueries = mutableMapOf<String, String>()
    val attemptedOverviews = mutableSetOf<String>()
    var session: ReaderSessionState? = null
    var pendingTranscription: PendingTranscription? = null

    private var shared: ConversationDrafts<SegmentDraft>? = null

    fun attach(drafts: ConversationDrafts<SegmentDraft>) {
        shared = drafts
    }

    private fun draft(clip: String, id: String): SegmentDraft {
        val target = shared
        if (target == null || id.isBlank()) return segments.getOrPut(clip, id, ::SegmentDraft)
        val restored = segments.take(clip, id)
        return target.getOrPut(clip, id) { restored ?: SegmentDraft() }
    }

    fun input(key: Pair<String, String>) = draft(key.first, key.second).input
    fun queue(clipKey: String, id: String) = draft(clipKey, id).queue

    fun bindConversation(clipKey: String, id: String) {
        segments.take(clipKey, "")?.let { (shared ?: segments)[clipKey, id] = it }
    }

    fun forgetConversation(clipKey: String, id: String) {
        segments.take(clipKey, id)
        shared?.take(clipKey, id)?.input?.value = ChatComposerDraft()
    }
}

internal class ChatDrafts(savedState: SavedStateHandle) : ViewModel() {
    private val segments = ConversationDrafts<SegmentDraft>()
    private var active = SegmentDraft()
    val reader = ReaderDrafts(segments)
    val generalEditorId get() = active.editorId
    val generalQueue get() = active.queue
    var general: ChatComposerDraft
        get() = active.input.value
        set(value) { active.input.value = value }
    var selectedSegmentId: String? = null
    var pendingSegmentId: String? = null
    var generalConversationId: String? = null
    var conversationSearchQuery = ""
    var article by mutableStateOf<MobileArticle?>(null)
        private set
    var articleChatOpen by mutableStateOf(false)

    fun switchGeneralDraft(from: String?, to: String?, deleted: Boolean = false) {
        if (!deleted && (active.input.value != ChatComposerDraft() || active.queue.items.isNotEmpty())) {
            segments[null, from.orEmpty()] = active
        }
        active = segments.take(null, to.orEmpty()) ?: SegmentDraft()
    }

    // 自动切段由 worker 决定，完成本轮后再把生成期间排队的追问绑定到实际话题。
    fun bindGeneralQueue(segment: String) {
        val queue = active.queue
        for (item in queue.items) {
            val context = item.context
            val previous = context.target.segmentId
            if (previous == segment) continue
            if (previous == null) {
                val target = context.target.copy(segmentId = segment)
                queue.update(item, item.copy(context = AndroidFollowUp(target, context.settings)))
            } else {
                val stored = segments.take(null, previous) ?: SegmentDraft()
                stored.queue.enqueue(item)
                segments[null, previous] = stored
                queue.update(item, null)
            }
        }
    }

    fun forgetSegment(id: String) {
        segments.take(null, id)
    }

    fun selectArticle(value: MobileArticle?) {
        article = value
        articleChatOpen = false
        generalConversationId = ""
        selectedSegmentId = null
        pendingSegmentId = null
        active = SegmentDraft()
    }

    init {
        savedState.remove<Bundle>("drafts")?.let { state ->
            general = ChatComposerDraft(text = state.getString("general").orEmpty())
            generalConversationId = state.getString("conversationId")
            selectedSegmentId = state.getString("selectedSegment")
            pendingSegmentId = state.getString("pendingSegment")
            conversationSearchQuery = state.getString("conversationSearch").orEmpty()
            state.getString("clipKey")?.let { key ->
                val id = state.getString("videoConversation").orEmpty()
                state.getString("video")?.let { reader.input(key to id).value = ChatComposerDraft(text = it) }
                state.getString("subtitleSearch")?.let { reader.subtitleQueries[key] = it }
                if (state.getBoolean("attempted")) reader.attemptedOverviews.add(key)
            }
        }
        savedState.setSavedStateProvider("drafts") {
            Bundle().apply {
                putString("conversationId", generalConversationId)
                putString("selectedSegment", selectedSegmentId)
                putString("pendingSegment", pendingSegmentId)
                putShortText("general", general.text)
                putShortText("conversationSearch", conversationSearchQuery)
                reader.session?.clipKey?.takeIf { it.isNotBlank() }?.let { key ->
                    putString("clipKey", key)
                    val id = reader.session?.conversationId.orEmpty()
                    putString("videoConversation", id)
                    putShortText("video", reader.input(key to id).value.text)
                    putShortText("subtitleSearch", reader.subtitleQueries[key].orEmpty())
                    putBoolean("attempted", key in reader.attemptedOverviews)
                }
            }
        }
    }

    // 附件、引用和长文本只随窗口保留在内存，避免占用 Activity 共享的 Binder 事务空间。
    private fun Bundle.putShortText(key: String, text: String) {
        if (text.length in 1..8192) putString(key, text)
    }
}
