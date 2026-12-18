package com.biliscript.android.ui.reader

import android.os.Bundle
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.staticCompositionLocalOf
import com.biliscript.android.ui.navigation.ReaderRoute
import com.biliscript.android.ui.navigation.taskKindToInitialTab
import kotlinx.coroutines.sync.Mutex

internal const val READER_TAB_SUBTITLES = "subtitles"
internal const val READER_TAB_OVERVIEW = "overview"
internal const val READER_TAB_CHAT = "chat"
internal const val READER_TAB_NOTES = "notes"

internal fun normalizeReaderTab(tab: String?): String = when (tab) {
    READER_TAB_OVERVIEW -> READER_TAB_CHAT
    READER_TAB_CHAT -> READER_TAB_CHAT
    READER_TAB_NOTES -> READER_TAB_NOTES
    else -> READER_TAB_SUBTITLES
}

@Immutable
internal data class ReaderSessionState(
    val input: String = "",
    val clipKey: String = "",
    val activeTab: String = READER_TAB_CHAT,
    val conversationId: String = "",
    val isNewConversation: Boolean = false,
    val skipAutoOverview: Boolean = false
) {
    fun hasTarget(): Boolean = input.isNotBlank() || clipKey.isNotBlank()

    fun toRoute(): ReaderRoute = ReaderRoute(
        input = input,
        clipKey = clipKey,
        initialTab = normalizeReaderTab(activeTab),
        conversationId = conversationId,
        isNewConversation = isNewConversation,
        skipAutoOverview = skipAutoOverview
    )

    fun resolveWithActiveTask(activeTask: Pair<String, String?>?): ReaderSessionState {
        if (activeTask == null) return this
        val (kind, taskConversationId) = activeTask
        if (kind == "chat" && (isNewConversation || (conversationId.isNotBlank() && conversationId != taskConversationId))) {
            return this
        }
        val hasTaskConv = !taskConversationId.isNullOrBlank()
        return copy(
            activeTab = normalizeReaderTab(taskKindToInitialTab(kind)),
            conversationId = if (hasTaskConv) taskConversationId!! else conversationId,
            isNewConversation = if (hasTaskConv) false else isNewConversation
        )
    }

    fun writeToBundle(outState: Bundle, prefix: String = DEFAULT_BUNDLE_PREFIX) {
        outState.putString(prefix + KEY_INPUT, input)
        outState.putString(prefix + KEY_CLIP_KEY, clipKey)
        outState.putString(prefix + KEY_ACTIVE_TAB, normalizeReaderTab(activeTab))
        outState.putString(prefix + KEY_CONVERSATION_ID, conversationId)
        outState.putBoolean(prefix + KEY_IS_NEW_CONVERSATION, isNewConversation)
        outState.putBoolean(prefix + KEY_SKIP_AUTO, skipAutoOverview)
    }

    companion object {
        const val DEFAULT_BUNDLE_PREFIX = "biliscript_reader_session_"
        private const val KEY_INPUT = "input"
        private const val KEY_CLIP_KEY = "clip_key"
        private const val KEY_ACTIVE_TAB = "active_tab"
        private const val KEY_CONVERSATION_ID = "conversation_id"
        private const val KEY_IS_NEW_CONVERSATION = "is_new_conversation"
        private const val KEY_SKIP_AUTO = "skip_auto_overview"

        fun fromRoute(route: ReaderRoute): ReaderSessionState {
            val trimmedConvId = route.conversationId.trim()
            return ReaderSessionState(
                input = route.input.trim(),
                clipKey = route.clipKey.trim(),
                activeTab = normalizeReaderTab(route.initialTab),
                conversationId = if (route.isNewConversation) "" else trimmedConvId,
                isNewConversation = route.isNewConversation && trimmedConvId.isEmpty(),
                skipAutoOverview = route.skipAutoOverview
            )
        }

        fun fromBundle(
            bundle: Bundle?,
            prefix: String = DEFAULT_BUNDLE_PREFIX
        ): ReaderSessionState? {
            if (bundle == null) return null
            val input = bundle.getString(prefix + KEY_INPUT).orEmpty().trim()
            val clipKey = bundle.getString(prefix + KEY_CLIP_KEY).orEmpty().trim()
            if (input.isEmpty() && clipKey.isEmpty()) return null
            val activeTab = normalizeReaderTab(bundle.getString(prefix + KEY_ACTIVE_TAB))
            val conversationId = bundle.getString(prefix + KEY_CONVERSATION_ID).orEmpty().trim()
            val isNewConversation = bundle.getBoolean(prefix + KEY_IS_NEW_CONVERSATION, false) && conversationId.isEmpty()
            return ReaderSessionState(
                input = input,
                clipKey = clipKey,
                activeTab = activeTab,
                conversationId = conversationId,
                isNewConversation = isNewConversation,
                skipAutoOverview = bundle.getBoolean(prefix + KEY_SKIP_AUTO)
            )
        }

        val Saver: Saver<ReaderSessionState, Any> = listSaver<ReaderSessionState, String>(
            save = {
                listOf(
                    it.input,
                    it.clipKey,
                    normalizeReaderTab(it.activeTab),
                    it.conversationId,
                    it.isNewConversation.toString(),
                    it.skipAutoOverview.toString()
                )
            },
            restore = { values ->
                val convId = values.getOrElse(3) { "" }
                val isNew = values.getOrNull(4)?.toBooleanStrictOrNull() == true && convId.isEmpty()
                ReaderSessionState(
                    input = values.getOrElse(0) { "" },
                    clipKey = values.getOrElse(1) { "" },
                    activeTab = normalizeReaderTab(values.getOrNull(2)),
                    conversationId = convId,
                    isNewConversation = isNew,
                    skipAutoOverview = values.getOrNull(5).toBoolean()
                )
            }
        )
    }
}

internal val LocalReaderSessionObserver = staticCompositionLocalOf<(ReaderSessionState) -> Unit> { {} }
internal val LocalReaderConversationTextObserver = staticCompositionLocalOf<(String) -> Unit> { {} }
internal val LocalReaderNavigationMutex = staticCompositionLocalOf<Mutex?> { null }
