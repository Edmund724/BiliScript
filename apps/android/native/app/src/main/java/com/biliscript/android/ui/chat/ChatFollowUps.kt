package com.biliscript.android.ui.chat

import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.biliscript.android.model.MobileSettings
import java.util.UUID
import org.json.JSONObject

internal data class ChatTurnSettings(
    val providerId: String,
    val model: String,
    val thinkingLevel: String?,
    val webSearchEnabled: Boolean,
    val activeSearchProviderId: String,
    val allowPaidSearchProviders: Boolean
) {
    constructor(settings: MobileSettings, draft: ChatComposerDraft) : this(
        draft.overrideProviderId ?: settings.defaultModel,
        draft.overrideModel ?: settings.defaultAiModel,
        settings.chatThinkingLevel,
        settings.webSearchEnabled,
        settings.activeSearchProviderId,
        settings.allowPaidSearchProviders
    )

    fun searchJson() = JSONObject()
        .put("webSearchEnabled", webSearchEnabled)
        .put("activeSearchProviderId", activeSearchProviderId)
        .put("allowPaidSearchProviders", allowPaidSearchProviders)
}

internal data class ChatFollowUp(
    val target: ChatTarget,
    val draft: ChatComposerDraft,
    val settings: ChatTurnSettings,
    val steer: Boolean,
    val paused: Boolean = false,
    val editing: TextFieldState? = null,
    val id: String = UUID.randomUUID().toString()
) {
    fun startEditing() = copy(editing = TextFieldState(draft.text))

    fun compatibleWith(settings: ChatTurnSettings, target: ChatTarget): Boolean =
        this.settings == settings && this.target.clip?.selectedSubtitleId == target.clip?.selectedSubtitleId &&
            this.target.clip?.subtitleBody == target.clip?.subtitleBody &&
            this.target.displayedOverview?.toString() == target.displayedOverview?.toString() &&
            draft.images.isEmpty() && draft.attachments.isEmpty() && draft.quote == null &&
            !draft.text.trimStart().startsWith("/")
}

internal class ChatFollowUps {
    private val queues = mutableMapOf<Pair<String, String>, ChatFollowUpQueue>()

    fun forConversation(key: String, id: String): ChatFollowUpQueue =
        queues.getOrPut(key to id) { ChatFollowUpQueue() }

    fun delete(key: String, id: String) {
        queues.remove(key to id)
    }
}

internal class ChatFollowUpQueue {
    var items by mutableStateOf(emptyList<ChatFollowUp>())
        private set

    fun enqueue(item: ChatFollowUp) {
        items = items + item
    }

    fun update(item: ChatFollowUp, replacement: ChatFollowUp?) {
        items = items.mapNotNull { if (it === item) replacement else it }
    }

    fun pause() {
        items = items.map { it.copy(paused = true) }
    }

    fun resume() {
        items = items.map { it.copy(paused = false) }
    }

    private fun ready() = items.takeWhile { it.editing == null }.filterNot { it.paused }

    fun next(): ChatFollowUp? {
        val ready = ready()
        return ready.firstOrNull { it.steer } ?: ready.firstOrNull()
    }

    fun takeNext(next: ChatFollowUp): List<ChatFollowUp> {
        if (next.steer) {
            val batch = takeSteers(next.settings, next.target)
            if (batch.isNotEmpty()) return batch
        }
        update(next, null)
        return listOf(next)
    }

    fun takeSteers(settings: ChatTurnSettings, target: ChatTarget): List<ChatFollowUp> {
        val batch = ready().filter { it.steer }.takeWhile { it.compatibleWith(settings, target) }
        if (batch.isNotEmpty()) {
            val taken = batch.mapTo(mutableSetOf()) { it.id }
            items = items.filterNot { it.id in taken }
        }
        return batch
    }
}

internal class ChatFollowUpActions(
    val queue: ChatFollowUpQueue,
    val steerByDefault: Boolean,
    val submit: (Boolean) -> Unit,
    private val drain: () -> Unit
) {
    fun update(item: ChatFollowUp, replacement: ChatFollowUp?) {
        queue.update(item, replacement)
        drain()
    }

    fun resume() {
        queue.resume()
        drain()
    }
}
