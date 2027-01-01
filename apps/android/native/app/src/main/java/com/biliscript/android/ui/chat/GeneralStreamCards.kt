package com.biliscript.android.ui.chat

import com.biliscript.android.model.ChatMessageRecord
import com.biliscript.android.ChatTopic
import com.biliscript.mobile.chat.ConversationEntry
import com.biliscript.mobile.chat.GeneralSegmentMessage
import com.biliscript.mobile.chat.generalSegmentEntries
import java.time.Instant
import java.time.ZoneId

private const val LEGACY_GENERAL_SEGMENT_ID = "legacy"

internal fun ChatMessageRecord.generalSegmentId(): String =
    rawExtraJson?.optString("segmentId", "")?.trim().orEmpty().ifEmpty { LEGACY_GENERAL_SEGMENT_ID }

internal fun findLatestGeneralSegmentId(messages: List<ChatMessageRecord>): String? =
    messages.lastOrNull()?.generalSegmentId()

internal fun topicCards(topics: List<ChatTopic>): List<ConversationEntry> {
    val zone = ZoneId.systemDefault()
    val rows = topics.flatMap {
        listOf(
            GeneralSegmentMessage(it.segmentId, "user", it.label, it.created),
            GeneralSegmentMessage(it.segmentId, "assistant", it.preview, it.updated)
        )
    }
    val counts = topics.associate { it.segmentId to it.count }
    return generalSegmentEntries(rows) { Instant.ofEpochMilli(it).atZone(zone).toLocalDate().toString() }
        .map { it.copy(messageCount = counts[it.id]) }
}

internal fun buildGeneralSegmentCards(messages: List<ChatMessageRecord>): List<ConversationEntry> {
    val zone = ZoneId.systemDefault()
    val rows = messages.map {
        GeneralSegmentMessage(
            segmentId = it.generalSegmentId(),
            role = it.role,
            text = if (it.role == "user") it.displayUserText() else it.content,
            createdAtMs = it.rawExtraJson?.optLong("createdAt", 0L) ?: 0L
        )
    }
    return generalSegmentEntries(rows) { Instant.ofEpochMilli(it).atZone(zone).toLocalDate().toString() }
}
