package com.biliscript.mobile.chat

internal class FollowUpTarget(
    val activation: Any, val seconds: Double, val withDanmaku: Boolean, val withSuggestions: Boolean
) {
    fun compatible(other: FollowUpTarget) = activation === other.activation &&
        withDanmaku == other.withDanmaku && withSuggestions == other.withSuggestions
}

internal class ConversationDraft(
    val input: ChatComposerDraft, val index: Int, val offset: Int,
    val pending: List<ChatFollowUp<FollowUpTarget>>
)

internal class ConversationQueue {
    val pending = ChatFollowUpQueue(FollowUpTarget::compatible)
    val hasItems get() = pending.items.isNotEmpty()
    fun pause() = pending.pause()

    fun capture(input: ChatComposerDraft, index: Int, offset: Int): ConversationDraft {
        pause()
        return ConversationDraft(input, index, offset, pending.items)
    }

    fun restore(draft: ConversationDraft) {
        draft.pending.forEach(pending::enqueue)
    }

    fun drain(
        explicit: Boolean, targetAt: (Double) -> FollowUpTarget?,
        send: (ChatComposerDraft, Double, List<String>) -> Unit
    ) {
        val next = pending.next() ?: return
        val target = targetAt(next.context.seconds)
        if (target == null || !explicit && !next.context.compatible(target)) {
            pause()
            return
        }
        val batch = pending.takeNext(next)
        send(next.draft, target.seconds, batch.drop(1).map { it.draft.text.trim() })
    }
}
