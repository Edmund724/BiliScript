package com.biliscript.android.ui.chat

import android.os.Bundle
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.biliscript.mobile.core.MobileArticle
import com.biliscript.mobile.chat.ChatFollowUps
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import com.biliscript.android.ui.reader.PendingTranscription
import com.biliscript.android.ui.reader.ReaderSessionState

internal class ReaderDrafts {
    val followUps = ChatFollowUps(AndroidFollowUp::compatibleWith)
    val chatByClip = mutableMapOf<String, ChatComposerDraft>()
    val subtitleQueries = mutableMapOf<String, String>()
    val attemptedOverviews = mutableSetOf<String>()
    var session: ReaderSessionState? = null
    var pendingTranscription: PendingTranscription? = null
}

internal class ChatDrafts(savedState: SavedStateHandle) : ViewModel() {
    val reader = ReaderDrafts()
    val generalFollowUps = ChatFollowUps(AndroidFollowUp::compatibleWith)
    var general = ChatComposerDraft()
    var generalConversationId: String? = null
    var conversationSearchQuery = ""
    var article by mutableStateOf<MobileArticle?>(null)
        private set
    var articleChatOpen by mutableStateOf(false)

    fun selectArticle(value: MobileArticle?) {
        article = value
        articleChatOpen = false
        generalConversationId = ""
        general = ChatComposerDraft()
    }

    init {
        savedState.remove<Bundle>("drafts")?.let { state ->
            general = ChatComposerDraft(text = state.getString("general").orEmpty())
            generalConversationId = state.getString("conversationId")
            conversationSearchQuery = state.getString("conversationSearch").orEmpty()
            state.getString("clipKey")?.let { key ->
                state.getString("video")?.let { reader.chatByClip[key] = ChatComposerDraft(text = it) }
                state.getString("subtitleSearch")?.let { reader.subtitleQueries[key] = it }
                if (state.getBoolean("attempted")) reader.attemptedOverviews.add(key)
            }
        }
        savedState.setSavedStateProvider("drafts") {
            Bundle().apply {
                putString("conversationId", generalConversationId)
                putShortText("general", general.text)
                putShortText("conversationSearch", conversationSearchQuery)
                reader.session?.clipKey?.takeIf { it.isNotBlank() }?.let { key ->
                    putString("clipKey", key)
                    putShortText("video", reader.chatByClip[key]?.text.orEmpty())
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
