package com.biliscript.reader

import com.biliscript.mobile.chat.ChatFollowUp
import com.biliscript.mobile.chat.ChatFollowUpActions
import com.biliscript.mobile.chat.FollowUpTarget

internal fun Reader.followUpTarget(seconds: Double): FollowUpTarget? {
    val model = activeChatModel ?: return null
    return FollowUpTarget(model.activation, seconds, chatSettings.summaryIncludeDanmaku, chatSettings.autoGenerateQuestions)
}

internal fun ConversationState.followUps(seconds: Double = 0.0): ChatFollowUpActions<FollowUpTarget> =
    ChatFollowUpActions(queue.pending, reader.chatSettings.chatFollowUpMode == "steer", submit = { steer ->
        val draft = input
        val target = reader.followUpTarget(seconds)
        if (draft.hasPayload && target != null && acceptsFollowUp) {
            queue.pending.enqueue(ChatFollowUp(target, draft, steer))
            input = draft.cleared()
        }
    }, drain = { drainQueue(explicit = true) })
