package com.biliscript.mobile.chat

import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlin.uuid.Uuid

internal data class ChatFollowUp<C>(
    val context: C,
    val draft: ChatComposerDraft,
    val steer: Boolean,
    val paused: Boolean = false,
    val editing: TextFieldState? = null,
    val id: String = Uuid.random().toString()
) {
    val canJoinTurn: Boolean
        get() = draft.images.isEmpty() && draft.attachments.isEmpty() && draft.quote == null &&
            !draft.text.trimStart().startsWith("/")
}

internal class ChatFollowUps<C>(private val compatible: (queued: C, current: C) -> Boolean) {
    private val queues = mutableMapOf<Pair<String, String>, ChatFollowUpQueue<C>>()

    fun forConversation(key: String, id: String): ChatFollowUpQueue<C> =
        queues.getOrPut(key to id) { ChatFollowUpQueue(compatible) }

    fun delete(key: String, id: String) {
        queues.remove(key to id)
    }
}

internal class ChatFollowUpQueue<C>(private val compatible: (queued: C, current: C) -> Boolean) {
    var items by mutableStateOf(emptyList<ChatFollowUp<C>>())
        private set

    fun enqueue(item: ChatFollowUp<C>) {
        items = items + item
    }

    fun update(item: ChatFollowUp<C>, replacement: ChatFollowUp<C>?) {
        items = items.mapNotNull { if (it === item) replacement else it }
    }

    fun pause() {
        items = items.map { it.copy(paused = true) }
    }

    fun resume() {
        items = items.map { it.copy(paused = false) }
    }

    // 编辑中的消息及其后续项都必须等待用户结束编辑。
    private fun ready() = items.takeWhile { it.editing == null }.filterNot { it.paused }

    fun next(): ChatFollowUp<C>? {
        val ready = ready()
        return ready.firstOrNull { it.steer } ?: ready.firstOrNull()
    }

    fun takeNext(next: ChatFollowUp<C>): List<ChatFollowUp<C>> {
        if (next.steer) {
            val batch = takeSteers(next.context)
            if (batch.isNotEmpty()) return batch
        }
        update(next, null)
        return listOf(next)
    }

    fun takeSteers(current: C): List<ChatFollowUp<C>> {
        val batch = ready().filter { it.steer }.takeWhile { it.canJoinTurn && compatible(it.context, current) }
        if (batch.isNotEmpty()) {
            val taken = batch.mapTo(mutableSetOf()) { it.id }
            items = items.filterNot { it.id in taken }
        }
        return batch
    }
}

internal class ChatFollowUpActions<C>(
    private val queue: ChatFollowUpQueue<C>,
    val steerByDefault: Boolean,
    val submit: (Boolean) -> Unit,
    private val drain: () -> Unit
) {
    val items get() = queue.items

    fun startEditing(item: ChatFollowUp<C>) = update(item, item.copy(editing = TextFieldState(item.draft.text)))

    fun canSaveEdit(item: ChatFollowUp<C>) = editedDraft(item) != null

    fun saveEdit(item: ChatFollowUp<C>) {
        val draft = editedDraft(item) ?: return
        update(item, item.copy(draft = draft, editing = null))
    }

    fun cancelEdit(item: ChatFollowUp<C>) = update(item, item.copy(editing = null))

    fun steer(item: ChatFollowUp<C>) = update(item, item.copy(steer = true, paused = false))

    fun remove(item: ChatFollowUp<C>) = update(item, null)

    fun resume() {
        queue.resume()
        drain()
    }

    private fun editedDraft(item: ChatFollowUp<C>): ChatComposerDraft? {
        val editor = item.editing ?: return null
        return item.draft.copy(text = editor.text.toString()).takeIf { it.hasPayload }
    }

    private fun update(item: ChatFollowUp<C>, replacement: ChatFollowUp<C>?) {
        queue.update(item, replacement)
        drain()
    }
}
