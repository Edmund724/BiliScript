package com.biliscript.android.ui.reader

import android.os.Bundle
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.staticCompositionLocalOf
import com.biliscript.android.ui.navigation.ReaderRoute
import com.biliscript.android.ui.navigation.taskKindToInitialTab

internal const val READER_TAB_SUBTITLES = "subtitles"
internal const val READER_TAB_OVERVIEW = "overview"
internal const val READER_TAB_CHAT = "chat"
internal const val READER_TAB_NOTES = "notes"

internal fun normalizeReaderTab(tab: String?): String = when (tab) {
    READER_TAB_OVERVIEW -> READER_TAB_OVERVIEW
    READER_TAB_CHAT -> READER_TAB_CHAT
    READER_TAB_NOTES -> READER_TAB_NOTES
    else -> READER_TAB_SUBTITLES
}

@Immutable
internal data class ReaderSessionState(
    val input: String = "",
    val clipKey: String = "",
    val activeTab: String = READER_TAB_SUBTITLES,
    val conversationId: String = ""
) {
    fun hasTarget(): Boolean = input.isNotBlank() || clipKey.isNotBlank()

    fun toRoute(): ReaderRoute = ReaderRoute(
        input = input,
        clipKey = clipKey,
        initialTab = normalizeReaderTab(activeTab),
        conversationId = conversationId
    )

    fun resolveWithActiveTask(activeTask: Pair<String, String?>?): ReaderSessionState {
        if (activeTask == null) return this
        val (kind, taskConversationId) = activeTask
        return copy(
            activeTab = normalizeReaderTab(taskKindToInitialTab(kind)),
            conversationId = taskConversationId?.takeIf { it.isNotBlank() } ?: conversationId
        )
    }

    fun writeToBundle(outState: Bundle, prefix: String = DEFAULT_BUNDLE_PREFIX) {
        outState.putString(prefix + KEY_INPUT, input)
        outState.putString(prefix + KEY_CLIP_KEY, clipKey)
        outState.putString(prefix + KEY_ACTIVE_TAB, normalizeReaderTab(activeTab))
        outState.putString(prefix + KEY_CONVERSATION_ID, conversationId)
    }

    companion object {
        const val DEFAULT_BUNDLE_PREFIX = "biliscript_reader_session_"
        private const val KEY_INPUT = "input"
        private const val KEY_CLIP_KEY = "clip_key"
        private const val KEY_ACTIVE_TAB = "active_tab"
        private const val KEY_CONVERSATION_ID = "conversation_id"

        fun fromRoute(route: ReaderRoute): ReaderSessionState = ReaderSessionState(
            input = route.input.trim(),
            clipKey = route.clipKey.trim(),
            activeTab = normalizeReaderTab(route.initialTab),
            conversationId = route.conversationId.trim()
        )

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
            return ReaderSessionState(
                input = input,
                clipKey = clipKey,
                activeTab = activeTab,
                conversationId = conversationId
            )
        }

        val Saver: Saver<ReaderSessionState, Any> = listSaver<ReaderSessionState, String>(
            save = { listOf(it.input, it.clipKey, normalizeReaderTab(it.activeTab), it.conversationId) },
            restore = { values ->
                ReaderSessionState(
                    input = values.getOrElse(0) { "" },
                    clipKey = values.getOrElse(1) { "" },
                    activeTab = normalizeReaderTab(values.getOrNull(2)),
                    conversationId = values.getOrElse(3) { "" }
                )
            }
        )
    }
}

internal val LocalReaderSessionObserver = staticCompositionLocalOf<(ReaderSessionState) -> Unit> { {} }
