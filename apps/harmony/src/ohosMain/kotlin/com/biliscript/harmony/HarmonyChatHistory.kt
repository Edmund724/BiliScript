package com.biliscript.harmony

import com.biliscript.mobile.chat.ConversationEntry
import com.biliscript.mobile.chat.GeneralSegmentMessage
import com.biliscript.mobile.chat.MobileChatTurn
import com.biliscript.mobile.chat.generalSegmentEntries
import com.biliscript.mobile.core.*
import kotlin.time.Clock
import kotlinx.serialization.json.*

private const val GENERAL_PREFIX = "chat:"
internal const val GENERAL_MAIN_STREAM_ID = "general-main-stream"

internal data class HarmonyThreadId(val clip: String?, val thread: String, val segmentId: String? = null) {
    val key = if (clip == null) GENERAL_PREFIX + thread else "video:${clip.length}:$clip:$thread"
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

private fun MobileChatTurn.record() = buildJsonObject {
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
    segmentId = optRawString("segmentId"),
    segmentLabel = optRawString("segmentLabel"),
    createdAtMs = optLongFlexible("createdAt")
)

private fun JsonObject.segmentId() = optRawString("segmentId")?.trim()?.ifEmpty { null } ?: "legacy"

private fun ArkVideoArchive.generalRecords(key: String): List<JsonElement> =
    readChatAsset(key)?.let { Json.parseToJsonElement(it).jsonObject.getValue("turns").jsonArray }.orEmpty()

internal fun ArkVideoArchive.chatTurns(id: HarmonyThreadId): List<MobileChatTurn> {
    if (id.clip == null) {
        return generalRecords(id.key).filter { id.segmentId == null || it.jsonObject.segmentId() == id.segmentId }
            .map { it.jsonObject.turn() }
    }
    val raw = read(id.clip, id.thread) ?: return emptyList()
    return Json.parseToJsonElement(raw).jsonObject.getValue("turns").jsonArray.map { it.jsonObject.turn() }
}

internal fun ArkVideoArchive.generalSegments(): Map<HarmonyThreadId, List<MobileChatTurn>> {
    val segments = mutableMapOf<HarmonyThreadId, MutableList<MobileChatTurn>>()
    for (key in Json.decodeFromString<List<String>>(chatAssetKeys())) {
        if (!key.startsWith(GENERAL_PREFIX)) continue
        val thread = key.removePrefix(GENERAL_PREFIX)
        val row = Json.parseToJsonElement(checkNotNull(readChatAsset(key))).jsonObject
        val updated = row.optLongFlexible("updated")
        for (item in row.getValue("turns").jsonArray) {
            val record = item.jsonObject
            val id = HarmonyThreadId(null, thread, if (thread == GENERAL_MAIN_STREAM_ID) record.segmentId() else null)
            val turn = record.turn()
            segments.getOrPut(id) { mutableListOf() }.add(turn.copy(
                createdAtMs = turn.createdAtMs ?: updated, segmentId = id.entryId
            ))
        }
    }
    return segments
}

internal fun Map<HarmonyThreadId, List<MobileChatTurn>>.segmentEntries(): List<ConversationEntry> {
    val messages = buildList {
        for ((id, turns) in this@segmentEntries) {
            for (turn in turns) {
                val at = turn.createdAtMs ?: 0L
                add(GeneralSegmentMessage(id.entryId, "user", turn.question, at))
                if (turn.answer.isNotEmpty()) add(GeneralSegmentMessage(id.entryId, "assistant", turn.answer, at))
            }
        }
    }
    return generalSegmentEntries(messages, ::harmonyLocalDate)
}

// 一个段可能分散在主流多处。原位替换重试的回合，只把追问追加到末尾。
private fun ArkVideoArchive.replaceSegment(id: HarmonyThreadId, turns: List<MobileChatTurn>): JsonArray {
    val updated = turns.iterator()
    return buildJsonArray {
        if (id.segmentId != null) {
            for (item in generalRecords(id.key)) {
                if (item.jsonObject.segmentId() != id.segmentId) add(item)
                else if (updated.hasNext()) add(updated.next().record())
            }
        }
        for (turn in updated) add(turn.record())
    }
}

internal fun ArkVideoArchive.saveChat(id: HarmonyThreadId, turns: List<MobileChatTurn>): Boolean {
    if (id.clip != null) {
        val records = JsonArray(turns.map { it.record() })
        // 回答期间高亮可能已变，写入前重新读取同轨记录。
        val current = read(id.clip, id.thread)?.let { Json.parseToJsonElement(it).jsonObject }.orEmpty()
        val updated = JsonObject(current + ("turns" to records))
        val last = turns.last()
        return save(id.clip, id.thread, updated.toString(), last.answer.ifBlank { last.question }.take(120), true)
    }
    val records = replaceSegment(id, turns)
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

internal fun List<MobileChatTurn>.questions(current: MobileChatTurn) = buildJsonArray {
    fun question(turn: MobileChatTurn, active: Boolean) = addJsonObject {
        put("role", "user")
        val prefix = if (active) turn.quote?.toPromptPrefix().orEmpty() else ""
        put("content", prefix + turn.question)
        put("userInput", turn.question)
        turn.segmentId?.let { put("segmentId", it) }
        turn.createdAtMs?.let { put("createdAt", it) }
        writeMaterials(turn)
    }
    for (turn in this@questions) {
        if (turn.stopped) continue
        question(turn, false)
        addJsonObject {
            put("role", "assistant")
            put("content", turn.answer)
            turn.segmentId?.let { put("segmentId", it) }
            turn.createdAtMs?.let { put("createdAt", it) }
        }
    }
    question(current, true)
}
