package com.biliscript.harmony

import com.biliscript.mobile.chat.ConversationEntry
import com.biliscript.mobile.chat.GeneralSegmentMessage
import com.biliscript.mobile.chat.MobileChatTurn
import com.biliscript.mobile.chat.generalSegmentEntries
import com.biliscript.mobile.core.*
import com.biliscript.mobile.reader.VideoTopic
import kotlin.time.Clock
import kotlinx.serialization.json.*

private const val GENERAL_PREFIX = "chat:"
internal const val GENERAL_MAIN_STREAM_ID = "general-main-stream"

internal data class HarmonyThreadId(val clip: String?, val thread: String, val segmentId: String? = null) {
    constructor(topic: VideoTopic) : this(topic.clip, topic.storageTrack)

    val topic = clip?.let { VideoTopic.fromStorage(it, thread) }
    val key = topic?.id ?: GENERAL_PREFIX + thread
    val entryId = segmentId ?: key
    val conversationId = if (clip == null) thread else key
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

private fun MobileChatTurn.record(anchor: JsonObject? = null) = buildJsonObject {
    anchor?.let { put("summaryAnchor", it) }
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

private fun JsonObject.segmentId() = optRawString("segmentId")?.trim()?.ifEmpty { null } ?: "legacy"

private fun ArkVideoArchive.generalRecords(key: String): List<JsonElement> =
    readChatAsset(key)?.let { Json.parseToJsonElement(it).jsonObject.getValue("turns").jsonArray }.orEmpty()

internal fun ArkVideoArchive.chatTurns(
    id: HarmonyThreadId, onAnchor: (JsonObject) -> Unit = {}
): List<MobileChatTurn> {
    if (id.clip == null) {
        return generalRecords(id.key).filter { id.segmentId == null || it.jsonObject.segmentId() == id.segmentId }
            .map { it.jsonObject.turn() }
    }
    val raw = read(id.clip, checkNotNull(id.topic).storageTrack) ?: return emptyList()
    val records = Json.parseToJsonElement(raw).jsonObject.getValue("turns").jsonArray
    (records.firstOrNull()?.jsonObject?.get("summaryAnchor") as? JsonObject)?.let(onAnchor)
    return records.map { it.jsonObject.turn() }
}

internal fun ArkVideoArchive.generalSegments(
    onStream: ((JsonArray) -> Unit)? = null,
    onAnchor: (HarmonyThreadId, JsonObject) -> Unit = { _, _ -> }
): Map<HarmonyThreadId, List<MobileChatTurn>> {
    val segments = mutableMapOf<HarmonyThreadId, MutableList<MobileChatTurn>>()
    val stream = mutableListOf<MobileChatTurn>()
    for (key in Json.decodeFromString<List<String>>(chatAssetKeys())) {
        if (!key.startsWith(GENERAL_PREFIX)) continue
        val thread = key.removePrefix(GENERAL_PREFIX)
        val row = Json.parseToJsonElement(checkNotNull(readChatAsset(key))).jsonObject
        val updated = row.optLongFlexible("updated")
        for (item in row.getValue("turns").jsonArray) {
            val record = item.jsonObject
            val id = HarmonyThreadId(null, thread, if (thread == GENERAL_MAIN_STREAM_ID) record.segmentId() else null)
            (record["summaryAnchor"] as? JsonObject)?.let { onAnchor(id, it) }
            val turn = record.turn()
            val timed = turn.copy(createdAtMs = turn.createdAtMs ?: updated, segmentId = id.entryId)
            segments.getOrPut(id) { mutableListOf() }.add(timed)
            if (id.segmentId != null && onStream != null) stream.add(timed)
        }
    }
    onStream?.invoke(stream.questions(textOnly = true))
    return segments
}

internal fun Map<HarmonyThreadId, List<MobileChatTurn>>.segmentEntries(): List<ConversationEntry> {
    val messages = buildList {
        for ((id, turns) in this@segmentEntries) {
            for (turn in turns) {
                val at = turn.createdAtMs ?: 0L
                add(GeneralSegmentMessage(id.entryId, "user", turn.question, at))
                turn.followUpQuestions.forEach { add(GeneralSegmentMessage(id.entryId, "user", it, at)) }
                if (turn.answer.isNotEmpty()) add(GeneralSegmentMessage(id.entryId, "assistant", turn.answer, at))
            }
        }
    }
    return generalSegmentEntries(messages, ::harmonyLocalDate)
}

// 一个段可能分散在主流多处。原位替换重试的回合，只把追问追加到末尾。
private fun ArkVideoArchive.replaceSegment(
    id: HarmonyThreadId, turns: List<MobileChatTurn>, anchor: JsonObject?
): JsonArray {
    val updated = turns.withIndex().iterator()
    fun next() = updated.next().let { (index, turn) -> turn.record(if (index == 0) anchor else null) }
    return buildJsonArray {
        if (id.segmentId != null) {
            for (item in generalRecords(id.key)) {
                if (item.jsonObject.segmentId() != id.segmentId) add(item)
                else if (updated.hasNext()) add(next())
            }
        }
        while (updated.hasNext()) add(next())
    }
}

internal fun ArkVideoArchive.saveChat(
    id: HarmonyThreadId, turns: List<MobileChatTurn>, anchor: JsonObject? = null, conversationChanged: Boolean = true
): Boolean {
    val topic = id.topic
    if (topic != null) {
        val records = JsonArray(turns.mapIndexed { index, turn -> turn.record(if (index == 0) anchor else null) })
        // 回答期间高亮可能已变，写入前重新读取同轨记录。
        val current = read(topic.clip, topic.storageTrack)?.let { Json.parseToJsonElement(it).jsonObject }.orEmpty()
        val updated = JsonObject(current + ("turns" to records))
        val last = turns.last()
        return save(topic.clip, topic.storageTrack, updated.toString(),
            last.answer.ifBlank { last.question }.take(120), conversationChanged)
    }
    val records = replaceSegment(id, turns, anchor)
    if (records.isEmpty()) return removeChatAssets(Json.encodeToString(listOf(id.key)))
    val last = records.last().jsonObject
    val excerpt = last.optRawString("answer").orEmpty().ifBlank { last.optRawString("question").orEmpty() }.take(120)
    val body = buildJsonObject {
        put("turns", records)
        put("updated", Clock.System.now().toEpochMilliseconds())
        put("title", if (id.thread == GENERAL_MAIN_STREAM_ID) "通用对话" else turns.first().question.take(48))
        put("excerpt", excerpt)
    }
    return writeChatAssets(buildJsonArray {
        addJsonObject { put("key", id.key); put("json", body.toString()) }
    }.toString())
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
        if (turn.stopped) continue
        question(turn, index)
        message(turn, index, "assistant", turn.answer)
    }
    if (current != null) question(current, this@questions.size)
}
