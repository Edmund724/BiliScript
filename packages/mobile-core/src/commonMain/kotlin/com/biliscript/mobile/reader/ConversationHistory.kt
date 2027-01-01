package com.biliscript.mobile.reader

import com.biliscript.mobile.core.JsFunctions
import kotlin.math.floor
import kotlinx.serialization.json.*

internal const val GENERAL_MAIN_STREAM_ID = "general-main-stream"
internal const val CONVERSATION_PREFIX = "androidConversation:"
internal const val GENERAL_MAIN_KEY = "${CONVERSATION_PREFIX}general:$GENERAL_MAIN_STREAM_ID"
internal const val GENERAL_SUMMARY = "generalSummary:"

internal interface GeneralStreamStorage {
    fun readHeader(key: String): JsonObject?
    fun readSegment(segmentId: String?): JsonObject?
    fun save(key: String, row: JsonObject, append: Boolean, replaceFromId: String?, summaries: JsonObject?)
}

internal class ConversationHistory(private val store: MobileStorage) {
    private companion object {
        const val ASSETS = "user-asset"
        val detailFields = setOf("messages", "danmakuDigest", "summaryAnchor")
        val searchFields = setOf("role", "content", "userInput", "quote", "slashSkill")
        val thinkTagRegex = Regex("<think\\b[^>]*>[\\s\\S]*?(?:</think>|$)|</think>", RegexOption.IGNORE_CASE)
        val quotedMessageRegex = Regex("^<quoted_message\\b[\\s\\S]*?</quoted_message>\\s*")
        val whitespaceRegex = Regex("\\s+")
    }

    private fun prefix(clip: String) = "$CONVERSATION_PREFIX$clip:"
    private fun JsonObject.text(field: String) = (get(field) as? JsonPrimitive)?.takeIf { it.isString }?.content.orEmpty()
    private fun JsonObject.stringOrNull(field: String) = (get(field) as? JsonPrimitive)?.takeIf { it.isString }?.content
    private fun JsonObject.key() = prefix(text("contextKey")) + text("id")
    private fun record(key: String) = store.read(ASSETS, key)?.let { Json.parseToJsonElement(it) as? JsonObject }
    private fun header(key: String) = store.generalStream?.readHeader(key) ?: record(key)
    private fun pending(raw: String) = Json.parseToJsonElement(raw).jsonObject["conversation"] as? JsonObject

    private fun validateId(id: String) {
        require(id.isNotEmpty() && id.trim() == id) { "请选择有效的对话。" }
    }

    private fun pickTrimmed(first: JsonElement?, second: JsonElement?): String? {
        val a = (first as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim()
        if (!a.isNullOrEmpty()) return a
        val b = (second as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim()
        return b?.takeIf { it.isNotEmpty() }
    }

    private fun finiteDouble(element: JsonElement?): Double? {
        val primitive = element as? JsonPrimitive ?: return null
        if (primitive is JsonNull) return null
        return primitive.content.toDoubleOrNull()?.takeIf { it.isFinite() }
    }

    private fun numberPrimitive(value: Double): JsonPrimitive {
        val long = value.toLong()
        return if (value == long.toDouble()) JsonPrimitive(long) else JsonPrimitive(value)
    }

    private fun normalizeSiteId(element: JsonElement?): String? {
        if (element == null || element is JsonNull) return null
        val raw = (element as? JsonPrimitive)?.content ?: element.toString()
        if (raw.trim().isEmpty()) return null
        return if ((element as? JsonPrimitive)?.isString == true && raw.trim().lowercase() == "youtube") {
            "youtube"
        } else {
            "bilibili"
        }
    }

    private fun messageSearchText(element: JsonElement): String {
        val message = element as? JsonObject ?: return ""
        val role = message.stringOrNull("role")
        if (role != "user" && role != "assistant") return ""
        val content = message.stringOrNull("content").orEmpty()
        if (role == "assistant") return content.replace(thinkTagRegex, "")
        val input = message.stringOrNull("userInput")?.trim().orEmpty()
        val slashSkill = message["slashSkill"] as? JsonObject
        if (slashSkill != null) {
            val command = slashSkill.stringOrNull("command")?.let { "/$it" }.orEmpty()
            return "$command $input".trim()
        }
        if (input.isNotEmpty()) return input
        return if (message["quote"] is JsonObject) content.replace(quotedMessageRegex, "") else content
    }

    private fun stripEdgeUnpairedSurrogates(value: String): String {
        var start = 0
        var end = value.length
        if (start < end) {
            val first = value[start]
            val pairedLeading = first.isHighSurrogate() && start + 1 < end && value[start + 1].isLowSurrogate()
            if (first.isSurrogate() && !pairedLeading) start++
        }
        if (start < end) {
            val last = value[end - 1]
            val pairedTrailing = last.isLowSurrogate() && end - 2 >= start && value[end - 2].isHighSurrogate()
            if (last.isSurrogate() && !pairedTrailing) end--
        }
        return value.substring(start, end)
    }

    private fun findExcerpt(messages: JsonArray?, query: String): String? {
        val needle = query.trim().lowercase()
        if (needle.isEmpty() || messages == null) return null
        for (message in messages) {
            val text = messageSearchText(message)
            val index = text.lowercase().indexOf(needle)
            if (index < 0) continue
            val start = maxOf(0, index - 18)
            val end = minOf(text.length, start + minOf(120, 60 + needle.length))
            val excerpt = stripEdgeUnpairedSurrogates(text.substring(start, end))
                .replace(whitespaceRegex, " ")
                .trim()
            return "${if (start > 0) "…" else ""}$excerpt${if (end < text.length) "…" else ""}"
        }
        return null
    }

    private fun toChatSummary(row: JsonObject, clip: String?, query: String): Pair<Double, JsonObject>? {
        val id = row.stringOrNull("id")?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        if (row.text("kind") == "live-text-tool") return null
        val contextKey = row.stringOrNull("contextKey").orEmpty()
        if (clip != null && contextKey != clip) return null
        val title = row.stringOrNull("title").orEmpty()
        val contextTitle = row.stringOrNull("contextTitle").orEmpty()
        val contextUrl = row.stringOrNull("contextUrl").orEmpty()
        val messages = row["messages"] as? JsonArray
        val excerpt = if (query.isNotEmpty()) findExcerpt(messages, query) else null
        if (query.isNotEmpty() && excerpt == null) {
            val needle = query.lowercase()
            val metadataMatch = title.lowercase().contains(needle) ||
                contextTitle.lowercase().contains(needle) ||
                contextUrl.lowercase().contains(needle)
            if (!metadataMatch) return null
        }
        val ref = row["contextRef"] as? JsonObject
        val createdAt = finiteDouble(row["createdAt"]) ?: 0.0
        val updatedAt = finiteDouble(row["updatedAt"]) ?: createdAt
        val site = normalizeSiteId(row["site"] ?: ref?.get("site"))
        val bvid = pickTrimmed(row["bvid"], ref?.get("bvid"))
        val cid = pickTrimmed(row["cid"], ref?.get("cid"))
        val aid = pickTrimmed(row["aid"], ref?.get("aid"))
        val rawMessageCount = (row["messageCount"] as? JsonPrimitive)?.takeUnless { it.isString }?.doubleOrNull
            ?.takeIf { it.isFinite() }
        val messageCount = if (rawMessageCount != null) {
            maxOf(0, floor(rawMessageCount).toInt())
        } else {
            messages?.size ?: 0
        }
        val hasImages = (row["hasImages"] as? JsonPrimitive)?.booleanOrNull ?: (
            messages?.any { ((it as? JsonObject)?.get("images") as? JsonArray)?.isNotEmpty() == true } == true
        )
        val transcriptMode = row.stringOrNull("transcriptMode")?.takeIf { it == "full" || it == "hybrid" }
        val isVideoContext = (row["isVideoContext"] as? JsonPrimitive)?.booleanOrNull != false
        val summary = buildJsonObject {
            put("id", id)
            put("title", title)
            put("contextKey", contextKey)
            put("contextTitle", contextTitle)
            put("contextUrl", contextUrl)
            put("createdAt", numberPrimitive(createdAt))
            put("updatedAt", numberPrimitive(updatedAt))
            if (site != null) put("site", site)
            if (bvid != null) put("bvid", bvid)
            if (cid != null) put("cid", cid)
            if (aid != null) put("aid", aid)
            put("kind", "chat")
            put("isVideoContext", isVideoContext)
            put("contextRef", ref ?: JsonNull)
            put("messageCount", messageCount)
            put("hasImages", hasImages)
            if (transcriptMode != null) put("transcriptMode", transcriptMode)
            if (excerpt != null) put("excerpt", excerpt)
        }
        return updatedAt to summary
    }

    fun list(clip: String?, keyword: String = ""): String = store.serialized {
        val query = keyword.trim()
        val sorted = records(clip, query.isNotEmpty())
            .mapNotNull { toChatSummary(it, clip, query) }
            .sortedByDescending { it.first }
            .map { it.second }
            .toList()
        JsonArray(sorted).toString()
    }

    private data class Turn(val row: JsonObject, val segment: String?, val replaced: String?)

    private fun activeTurns(clip: String?) = store.activeChatTasks(clip).mapNotNull { raw ->
        val task = Json.parseToJsonElement(raw).jsonObject
        val row = task["conversation"] as? JsonObject ?: return@mapNotNull null
        Turn(row, task.stringOrNull("segmentId"), task.stringOrNull("replaceFromId"))
    }.groupBy { it.row.key() }

    private fun projected(
        key: String, turns: List<Turn>, includeBody: Boolean, segment: String? = null
    ): JsonObject {
        val latest = turns.last()
        val row = latest.row - "messageCount" - "hasImages"
        if (key != GENERAL_MAIN_KEY || latest.segment == null) return JsonObject(row)
        if (!includeBody && turns.none { it.replaced != null }) {
            val header = header(key)
            val added = turns.flatMap { it.row.getValue("messages").jsonArray }
            val count = header?.get("messageCount")?.jsonPrimitive?.intOrNull ?: 0
            val images = header?.get("hasImages")?.jsonPrimitive?.booleanOrNull == true ||
                added.any { !(it.jsonObject["images"] as? JsonArray).isNullOrEmpty() }
            return JsonObject(row - "messages" + mapOf(
                "messageCount" to JsonPrimitive(count + added.size), "hasImages" to JsonPrimitive(images)
            ))
        }
        val saved = if (segment == null) record(key) else store.generalStream?.readSegment(segment)
        val messages = (saved?.get("messages") as? JsonArray).orEmpty().toMutableList()
        for (turn in turns) {
            if (turn.replaced != null) {
                val start = messages.indexOfFirst { it.jsonObject.text("id") == turn.replaced }
                if (start >= 0) messages.subList(start, messages.size).removeAll { it.jsonObject.text("segmentId") == turn.segment }
            }
            val ids = messages.mapTo(mutableSetOf()) { it.jsonObject.text("id") }
            messages.addAll(turn.row.getValue("messages").jsonArray.filter { it.jsonObject.text("id") !in ids })
        }
        return JsonObject(row + ("messages" to JsonArray(messages)))
    }

    fun loadGeneralSegment(segmentId: String?): String? = store.serialized {
        val pending = activeTurns("general")[GENERAL_MAIN_KEY].orEmpty()
        val selected = segmentId ?: pending.lastOrNull()?.segment
        val active = pending.filter { it.segment == selected && selected != null }
        if (active.isEmpty()) store.generalStream?.readSegment(selected)?.toString()
        else projected(GENERAL_MAIN_KEY, active, includeBody = true, segment = selected).toString()
    }

    fun load(clip: String, id: String): String? {
        validateId(id)
        return store.serialized {
            val key = prefix(clip) + id
            (activeTurns(clip)[key]?.let { projected(key, it, includeBody = true) } ?: record(key))?.toString()
        }
    }

    fun transcript(clip: String, id: String): String = store.serialized {
        val messages = record(prefix(clip) + id)?.get("messages") as? JsonArray
        messages.orEmpty().mapNotNull { message ->
            val text = messageSearchText(message).trim()
            if (text.isEmpty()) return@mapNotNull null
            val speaker = if (message.jsonObject.text("role") == "user") "用户" else "助手"
            "$speaker：$text"
        }.joinToString("\n\n")
    }

    fun remove(clip: String, id: String) {
        validateId(id)
        store.serialized {
            delete(listOf(prefix(clip) + id))
        }
    }

    fun clips() = store.keys(ASSETS).filter { it.startsWith(CONVERSATION_PREFIX) }
        .mapTo(mutableSetOf()) { it.removePrefix(CONVERSATION_PREFIX).substringBefore(':') }

    private fun records(clip: String?, includeBody: Boolean = false): Sequence<JsonObject> {
        val start = clip?.let(::prefix) ?: CONVERSATION_PREFIX
        val active = activeTurns(clip)
        return (store.keys(ASSETS).asSequence() + active.keys).distinct().filter { it.startsWith(start) }.mapNotNull { key ->
            active[key]?.let { projected(key, it, includeBody) } ?: if (includeBody) record(key) else header(key)
        }
            .filter { it.text("kind") != "live-text-tool" && (clip == null || it.text("contextKey") == clip) }
    }

    fun latest(clip: String): String? = store.serialized {
        records(clip).filter { it.text("id").isNotBlank() }.maxByOrNull {
            (it["updatedAt"] as? JsonPrimitive)?.longOrNull ?: (it["createdAt"] as? JsonPrimitive)?.longOrNull ?: 0L
        }?.text("id")?.trim()
    }

    private fun summaries(clip: String?, search: Boolean) = buildJsonArray {
        for (row in records(clip, search)) {
            val messages = row["messages"] as? JsonArray ?: JsonArray(emptyList())
            addJsonObject {
                row.forEach { (key, value) -> if (key !in detailFields) put(key, value) }
                if ("messages" in row) {
                    put("messageCount", messages.size)
                    put("hasImages", messages.any { ((it as? JsonObject)?.get("images") as? JsonArray)?.isNotEmpty() == true })
                }
                if (search) putJsonArray("messages") {
                    for (item in messages) {
                        val message = item as? JsonObject ?: continue
                        if (message.text("role") == "user" || message.text("role") == "assistant") {
                            add(JsonObject(message.filterKeys { it in searchFields }))
                        }
                    }
                }
            }
        }
    }

    private fun quizKey(key: String) = "quiz:$key"

    fun loadQuiz(clip: String, id: String, card: String) = store.serialized {
        record(quizKey(prefix(clip) + id))?.get(card) as? JsonObject
    }

    fun saveQuiz(clip: String, id: String, card: String, value: JsonObject?) = store.serialized {
        val key = prefix(clip) + id
        val progressKey = quizKey(key)
        val previous = record(progressKey)
        // 首次写入可能与删除对话竞速，流式回答完成前则只有在途记录。
        if (previous == null) {
            if (value == null) return@serialized
            if (!store.contains(ASSETS, key) && key !in activeTurns(clip)) return@serialized
        }
        val cards = previous.orEmpty().toMutableMap()
        if (value == null) cards.remove(card) else cards[card] = value
        if (cards.isEmpty()) {
            store.remove(ASSETS, listOf(progressKey))
        } else {
            store.persist(ASSETS, listOf(LocalRecord(progressKey, JsonObject(cards).toString())))
        }
        Unit
    }

    private fun delete(keys: List<String>) {
        val summaries = if (GENERAL_MAIN_KEY in keys && store.generalStream == null) {
            store.keys(ASSETS).filter { it.startsWith(GENERAL_SUMMARY) }
        } else emptyList()
        store.remove(ASSETS, keys + keys.map(::quizKey) + summaries)
        if (GENERAL_MAIN_KEY in keys) store.generalMessagesSaved(JsonArray(emptyList()))
        // 保留生成任务占位到 finish，阻止迟到的回答写回已删记录。
        store.updateChatTasks { raw ->
            val task = Json.parseToJsonElement(raw).jsonObject
            if ((task["conversation"] as? JsonObject)?.key() in keys) JsonObject(task - "conversation").toString() else raw
        }
    }

    private fun save(
        owner: Any, clip: String, data: String, taskClip: String?, summaries: String?,
        requestId: String?, append: Boolean = false, replaceFromId: String? = null
    ): List<String> {
        val row = Json.parseToJsonElement(data).jsonObject
        require(row.text("id").isNotBlank() && row.text("contextKey") == clip && row.text("kind") == "chat")
        val key = row.key()
        if (taskClip != null && store.chatTask(owner, taskClip, requestId)?.let(::pending)?.key() != key) return emptyList()
        val stream = store.generalStream
        require(!append || stream != null && key == GENERAL_MAIN_KEY)
        if (stream != null) {
            stream.save(key, row, append, replaceFromId, summaries?.let { Json.parseToJsonElement(it).jsonObject })
        } else {
            saveRecord(key, data, summaries)
            if (key == GENERAL_MAIN_KEY) store.generalMessagesSaved(row.getValue("messages").jsonArray)
        }
        val limit = store.historyLimit()
        if (limit <= 0) return emptyList()
        val active = activeTurns(null)
        val others = store.keys(ASSETS).filter {
            it != key && it != GENERAL_MAIN_KEY && it.startsWith(CONVERSATION_PREFIX) && it !in active
        }
        if (others.size < limit) return emptyList()
        val removed = others.map { name ->
            name to ((header(name)?.get("updatedAt") as? JsonPrimitive)?.longOrNull ?: 0L)
        }.sortedByDescending { it.second }.drop(limit - 1).map { it.first }
        delete(removed)
        val start = prefix(clip)
        return removed.filter { it.startsWith(start) }.map { it.removePrefix(start) }
    }

    private fun saveRecord(key: String, data: String, summaries: String?) {
        val writes = mutableListOf(LocalRecord(key, data))
        if (key == GENERAL_MAIN_KEY && summaries != null) {
            val changes = Json.parseToJsonElement(summaries).jsonObject
            val invalidated = changes.getValue("invalidated").jsonArray.map { GENERAL_SUMMARY + it.jsonPrimitive.content }
            if (invalidated.isNotEmpty()) store.remove(ASSETS, invalidated)
            changes["migrated"]?.jsonObject?.let {
                val name = GENERAL_SUMMARY + it.text("segmentId")
                if (!store.contains(ASSETS, name)) writes.add(LocalRecord(name, it.getValue("anchor").toString()))
            }
        }
        store.persist(ASSETS, writes)
    }

    private fun patch(owner: Any, clip: String, id: String, patch: JsonObject): Boolean {
        val key = prefix(clip) + id
        val anchor = patch.getValue("anchor")
        // TS 校验摘要覆盖的消息边界，提交时复核目标，避免覆盖同期修改。
        if (key == GENERAL_MAIN_KEY) {
            val segment = patch.text("segmentId").takeIf { it.isNotBlank() } ?: return false
            val name = GENERAL_SUMMARY + segment
            val target = patch.getValue("saved").jsonObject
            val row = (store.generalStream?.readSegment(segment) ?: record(key)) ?: return false
            if (row["updatedAt"] != target["updatedAt"] || record(name) != target["summaryAnchor"] ||
                row["messages"]?.jsonArray?.size != target.getValue("count").jsonPrimitive.int) return false
            store.persist(ASSETS, listOf(LocalRecord(name, anchor.toString())))
            return true
        }
        fun apply(row: JsonObject?, target: JsonObject): JsonObject? {
            if (row == null || row.key() != key || row["updatedAt"] != target["updatedAt"] ||
                row["summaryAnchor"] != target["summaryAnchor"] ||
                row["messages"]?.jsonArray?.size != target.getValue("count").jsonPrimitive.int) return null
            return JsonObject(row + ("summaryAnchor" to anchor))
        }
        patch["active"]?.jsonObject?.let { target ->
            val requestId = patch.stringOrNull("requestId") ?: return@let
            val task = store.chatTask(owner, clip, requestId) ?: return@let
            val updated = apply(pending(task), target) ?: return@let
            val next = JsonObject(Json.parseToJsonElement(task).jsonObject + ("conversation" to updated))
            store.updateChatTask(owner, clip, requestId, next.toString())
        }
        val target = patch["saved"]?.jsonObject ?: return false
        val updated = apply(record(key), target) ?: return false
        store.persist(ASSETS, listOf(LocalRecord(key, updated.toString())))
        return true
    }

    fun install(owner: Any, host: JsFunctions) {
        fun command(name: String, action: (Array<out Any?>) -> String?) {
            host.function(name) { args ->
                try {
                    store.serialized { action(args) }
                } catch (_: Exception) {
                    "无法读写本地对话，请检查设备存储空间后重试。"
                }
            }
        }
        command("readGeneralSummary") { args -> store.read(ASSETS, GENERAL_SUMMARY + (args.single() as String)) }
        store.generalStream?.let { stream ->
            command("readGeneralSegment") { args -> stream.readSegment(args.firstOrNull() as? String)?.toString() }
            command("appendGeneralTurn") { args ->
                Json.encodeToString(save(owner, "general", args[0] as String, args[1] as String?, args.getOrNull(3) as? String,
                    requestId = args.getOrNull(4) as? String, append = true, replaceFromId = args[2] as String?))
            }
        }
        command("readConversation") { args ->
            val key = prefix(args[0] as String) + (args[1] as String)
            if (args[2] == true && "summaryAnchor" !in header(key).orEmpty()) return@command null
            record(key)?.toString()
        }
        command("listConversations") { args -> summaries(args[0] as String?, args[1] as Boolean).toString() }
        command("saveConversation") { args ->
            Json.encodeToString(save(owner, args[0] as String, args[1] as String, args[2] as String?,
                args.getOrNull(3) as String?, requestId = args.getOrNull(4) as? String))
        }
        command("deleteConversation") { args ->
            delete(listOf(prefix(args[0] as String) + (args[1] as String)))
            "[]"
        }
        command("patchConversationSummary") { args ->
            val changed = patch(owner, args[0] as String, args[1] as String, Json.parseToJsonElement(args[2] as String).jsonObject)
            "[$changed]"
        }
    }
}
