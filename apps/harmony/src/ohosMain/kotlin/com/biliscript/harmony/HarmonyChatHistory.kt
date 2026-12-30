package com.biliscript.harmony

import com.biliscript.mobile.chat.ConversationEntry
import com.biliscript.mobile.chat.MobileChatTurn
import com.biliscript.mobile.core.*
import kotlin.time.Clock
import kotlinx.serialization.json.*

private const val GENERAL_PREFIX = "chat:"
internal const val GENERAL_MAIN_STREAM_ID = "general-main-stream"

internal data class HarmonyThreadId(val clip: String?, val thread: String) {
    val key = if (clip == null) GENERAL_PREFIX + thread else "video:${clip.length}:$clip:$thread"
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

internal fun ArkVideoArchive.chatTurns(id: HarmonyThreadId): List<MobileChatTurn> {
    val raw = if (id.clip == null) readChatAsset(id.key) else read(id.clip, id.thread)
    if (raw == null) return emptyList()
    return Json.parseToJsonElement(raw).jsonObject.getValue("turns").jsonArray.map { it.jsonObject.turn() }
}

internal fun ArkVideoArchive.saveChat(id: HarmonyThreadId, turns: List<MobileChatTurn>): Boolean {
    val records = JsonArray(turns.map { it.record() })
    val last = turns.last()
    val excerpt = last.answer.ifBlank { last.question }.take(120)
    if (id.clip != null) {
        // 回答期间高亮可能已变，写入前重新读取同轨记录。
        val current = read(id.clip, id.thread)?.let { Json.parseToJsonElement(it).jsonObject }.orEmpty()
        val updated = JsonObject(current + ("turns" to records))
        return save(id.clip, id.thread, updated.toString(), excerpt, true)
    }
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

internal fun ArkVideoArchive.generalChatEntries(): List<ConversationEntry> =
    Json.decodeFromString<List<String>>(chatAssetKeys()).filter { it.startsWith(GENERAL_PREFIX) }.map { key ->
        val row = Json.parseToJsonElement(checkNotNull(readChatAsset(key))).jsonObject
        val entry = ConversationEntry(
            id = key.removePrefix(GENERAL_PREFIX),
            title = row.getValue("title").jsonPrimitive.content,
            excerpt = row.getValue("excerpt").jsonPrimitive.content,
            messageCount = row.getValue("turns").jsonArray.size * 2
        )
        row.getValue("updated").jsonPrimitive.long to entry
    }.sortedByDescending { it.first }.map { it.second }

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
