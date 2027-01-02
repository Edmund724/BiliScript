package com.biliscript.harmony

import com.biliscript.mobile.chat.ConversationEntry
import com.biliscript.mobile.chat.MobileChatTurn
import com.biliscript.mobile.core.*
import com.biliscript.mobile.reader.ChatTopic
import com.biliscript.mobile.reader.GENERAL_MAIN_STREAM_ID
import com.biliscript.mobile.reader.VideoTopic
import kotlin.time.Clock
import kotlinx.serialization.json.*

internal data class HarmonyThreadId private constructor(val topic: VideoTopic?, val entryId: String) {
    constructor(segment: String) : this(null, segment)
    constructor(topic: VideoTopic) : this(topic, topic.id)
    constructor(clip: String, storageTrack: String) : this(VideoTopic.fromStorage(clip, storageTrack))

    val clip = topic?.clip
    val conversationId = topic?.id ?: GENERAL_MAIN_STREAM_ID
    val segmentId = if (topic == null) entryId else null
}

private fun JsonObjectBuilder.writeMaterials(turn: MobileChatTurn) {
    turn.quote?.let { put("quote", encodeChatQuote(it)) }
    if (turn.images.isNotEmpty()) putJsonArray("images") {
        turn.images.forEach { add(encodeChatImage(it)) }
    }
    if (turn.attachments.isNotEmpty()) putJsonArray("attachments") {
        turn.attachments.forEach { add(encodeChatTextAttachment(it)) }
    }
}

private fun MobileChatTurn.record() = buildJsonObject {
    if (followUpQuestions.isNotEmpty()) put("followUps", Json.encodeToJsonElement(followUpQuestions))
    put("question", question)
    put("answer", answer)
    put("at", seconds)
    put("stopped", stopped)
    writeMaterials(this@record)
    thinking?.let { put("thinking", it) }
    processElapsedMs?.let { put("processElapsedMs", it) }
    segmentId?.let { put("segmentId", it) }
    segmentLabel?.let { put("segmentLabel", it) }
    createdAtMs?.let { put("createdAt", it) }
    if (toolSteps.isNotEmpty()) put("toolSteps", JsonArray(toolSteps.map { encodeChatToolStep(it) }))
    if (suggestions.isNotEmpty()) put("questions", Json.encodeToJsonElement(suggestions))
}

private fun JsonObject.turn() = MobileChatTurn(
    question = getValue("question").jsonPrimitive.content,
    answer = getValue("answer").jsonPrimitive.content,
    seconds = optFiniteDouble("at") ?: 0.0,
    stopped = optBooleanOrFalse("stopped"),
    quote = decodeChatQuote(get("quote")),
    images = get("images")?.jsonArray.orEmpty().mapIndexedNotNull { index, value ->
        decodeChatImage(value.jsonObject, fallbackIndex = index)
    },
    attachments = get("attachments")?.jsonArray.orEmpty().mapIndexedNotNull { index, value ->
        decodeChatTextAttachment(value.jsonObject, fallbackIndex = index)
    },
    thinking = optRawString("thinking"),
    processElapsedMs = optLongFlexible("processElapsedMs"),
    toolSteps = decodeChatToolSteps(get("toolSteps")),
    suggestions = decodeSuggestedQuestions(this),
    followUpQuestions = get("followUps")?.jsonArray.orEmpty().map { it.jsonPrimitive.content },
    segmentId = optRawString("segmentId"),
    segmentLabel = optRawString("segmentLabel"),
    createdAtMs = optLongFlexible("createdAt")
)

internal fun ChatTopic.entry() = ConversationEntry(
    id = segment,
    title = label?.lineSequence()?.firstOrNull()?.trim()?.take(48).orEmpty().ifBlank { "通用对话" },
    excerpt = preview.take(96),
    messageCount = messageCount,
    updatedAtMs = updated,
    dateLabel = harmonyLocalDate(updated)
)

internal fun HarmonyThreadId.pendingEntry(turns: List<MobileChatTurn>): ConversationEntry {
    val first = turns.first()
    val last = turns.last()
    return ChatTopic(
        segment = entryId,
        preview = last.answer.ifBlank { last.question },
        updated = last.createdAtMs ?: Clock.System.now().toEpochMilliseconds(),
        messageCount = turns.sumOf { 1 + it.followUpQuestions.size + if (it.answer.isEmpty()) 0 else 1 },
        label = first.segmentLabel ?: first.question
    ).entry()
}

internal fun ArkVideoArchive.chatTurns(
    id: HarmonyThreadId, onAnchor: (JsonObject) -> Unit = {}
): List<MobileChatTurn> {
    val records = conversationStore.loadTurns(id.conversationId, id.segmentId)
    (records.firstOrNull()?.jsonObject?.get("summaryAnchor") as? JsonObject)?.let(onAnchor)
    return records.map { it.jsonObject.turn() }
}

internal fun ArkVideoArchive.saveChat(
    id: HarmonyThreadId, turns: List<MobileChatTurn>, firstTurn: Int, anchor: JsonObject?
): Boolean {
    val firstPosition = turns.subList(0, firstTurn).sumOf { it.followUpQuestions.size + 2 }
    val changed = JsonArray(turns.subList(firstTurn, turns.size).map { it.record() })
    return writeChat(id) {
        saveTurnSuffix(
            id.conversationId, id.segmentId, firstPosition, changed, Clock.System.now().toEpochMilliseconds(), anchor
        )
    }
}

internal fun List<MobileChatTurn>.questions(
    current: MobileChatTurn? = null, textOnly: Boolean = false
) = buildJsonArray {
    fun message(turn: MobileChatTurn, index: Int, role: String, text: String, part: Int = 0) = addJsonObject {
        val question = role == "user" && part == 0
        put("role", role)
        val prefix = if (question && turn === current) turn.quote?.toPromptPrefix().orEmpty() else ""
        put("content", prefix + text)
        if (role == "user") put("userInput", text)
        turn.segmentId?.let {
            put("segmentId", it)
            put("id", "$it:$index:$role:$part")
        }
        turn.createdAtMs?.let { put("createdAt", it) }
        if (question && !textOnly) writeMaterials(turn)
    }
    fun question(turn: MobileChatTurn, index: Int) {
        message(turn, index, "user", turn.question)
        turn.followUpQuestions.forEachIndexed { part, text -> message(turn, index, "user", text, part + 1) }
    }
    val positions = mutableMapOf<String?, Int>()
    for (turn in this@questions) {
        val index = positions[turn.segmentId] ?: 0
        positions[turn.segmentId] = index + 1
        if (turn.stopped && !textOnly) continue
        question(turn, index)
        message(turn, index, "assistant", turn.answer)
    }
    if (current != null) question(current, this@questions.size)
}
