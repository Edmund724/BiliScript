package com.biliscript.reader

import com.biliscript.mobile.chat.ChatFollowUp
import com.biliscript.mobile.chat.ChatFollowUpActions
import com.biliscript.mobile.chat.ChatFollowUpQueue

internal class FollowUpTarget(
    val activation: Any, val seconds: Double, val withDanmaku: Boolean, val withSuggestions: Boolean
) {
    fun compatible(other: FollowUpTarget) = activation === other.activation &&
        withDanmaku == other.withDanmaku && withSuggestions == other.withSuggestions
}

internal fun Reader.followUpTarget(seconds: Double): FollowUpTarget? {
    val model = activeChatModel ?: return null
    return FollowUpTarget(model.activation, seconds, chatSettings.summaryIncludeDanmaku, chatSettings.autoGenerateQuestions)
}

// 一个队列只属于一个普通会话或一条视频字幕轨。离开会话后，须由用户明确恢复。
internal class ConversationQueue {
    private val pending = ChatFollowUpQueue(FollowUpTarget::compatible)
    val hasItems get() = pending.items.isNotEmpty()
    fun pause() = pending.pause()

    fun actions(chat: ConversationState, seconds: Double): ChatFollowUpActions<FollowUpTarget> =
        ChatFollowUpActions(pending, chat.reader.chatSettings.chatFollowUpMode == "steer", submit = { steer ->
            val draft = chat.input
            val target = chat.reader.followUpTarget(seconds)
            if (draft.hasPayload && target != null && chat.acceptsFollowUp) {
                pending.enqueue(ChatFollowUp(target, draft, steer))
                chat.input = draft.cleared()
            }
        }, drain = { drain(chat, explicit = true) })

    fun takeSteers(target: FollowUpTarget) = pending.takeSteers(target).map {
        followUpMessage(it.draft.text.trim(), it.id)
    }

    fun drain(chat: ConversationState, explicit: Boolean = false) {
        if (chat.generating || chat.selectingAttachments) return
        val next = pending.next() ?: return
        val target = chat.reader.followUpTarget(next.context.seconds)
        if (chat.reader.taskHost?.canStart == false || target == null || !explicit && !next.context.compatible(target)) {
            pause()
            return
        }
        val batch = pending.takeNext(next)
        chat.sendQueued(next.draft, target.seconds, batch.drop(1).map { it.draft.text.trim() })
    }
}
