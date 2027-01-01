package com.biliscript.mobile.reader

import com.biliscript.mobile.core.JsFunctions
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.sync.Mutex
import kotlinx.serialization.json.*

// iOS 和鸿蒙使用整条归档。跨 JS 运行时保留文本和索引页，附件只留在原始会话中。
internal class GeneralRecallIndex : RecallIndex {
    private data class Row(val id: String, val seq: Int, val position: Int, val message: JsonObject?) {
        fun encode() = buildJsonObject {
            put("id", id)
            put("seq", seq)
            put("segmentPosition", position)
            if (message != null) put("message", message)
        }
    }

    private val mutex = Mutex()
    private val videos = mutableMapOf<String, VideoTopic>()
    private val segments = mutableMapOf<String, List<String>>()
    private val rows = mutableListOf<Row?>()
    private val byId = mutableMapOf<String, Row>()
    private val dirty = mutableMapOf<String, Row>()
    private val queue = mutableListOf<String>()
    private val pages = mutableMapOf<String, String>()
    private var version: String? = null
    private var streamLoaded = false
    private var revision = 0L

    // JS 同步桥接和宿主写入可以位于不同线程。锁内只操作内存，不跨回调持锁。
    private inline fun <T> locked(action: () -> T): T {
        if (!mutex.tryLock()) runBlocking { mutex.lock() }
        return try { action() } finally { mutex.unlock() }
    }

    private fun mark(row: Row) {
        if (dirty.put(row.id, row) == null) queue.add(row.id)
        revision++
    }

    fun loadStream(archive: GeneralChatArchive) {
        if (locked { streamLoaded }) return
        val data = archive.readChatAsset(GENERAL_MAIN_KEY)
        val messages = data?.let { Json.parseToJsonElement(it).jsonObject["messages"] as? JsonArray }
        locked {
            if (!streamLoaded) {
                replace(messages ?: JsonArray(emptyList()), null)
                streamLoaded = true
            }
        }
    }

    fun replaceVideo(topic: VideoTopic, messages: JsonArray) = locked {
        replace(messages, topic.id)
        if (topic.id in segments) videos[topic.id] = topic else videos.remove(topic.id)
        Unit
    }

    fun removeVideo(topic: VideoTopic) = replaceVideo(topic, JsonArray(emptyList()))

    fun removeClip(clip: String) = locked {
        for ((id, topic) in videos.toMap()) {
            if (topic.clip != clip) continue
            replace(JsonArray(emptyList()), id)
            videos.remove(id)
        }
    }

    fun replaceSegment(segmentId: String, messages: JsonArray) = locked {
        replace(messages, segmentId)
    }

    fun replaceStream(messages: JsonArray) = locked {
        replace(messages, null)
        streamLoaded = true
    }

    private fun replace(messages: JsonArray, target: String?) {
        val ids = mutableMapOf<String, MutableList<String>>()
        val positions = mutableMapOf<String, Int>()
        // 追问会让不同段的回合交错。全局序号跟随原文顺序，摘要覆盖位置只在段内计数。
        for (value in messages) {
            val raw = value.jsonObject
            val segment = target ?: raw["segmentId"]?.jsonPrimitive?.contentOrNull?.ifBlank { null } ?: "legacy"
            val position = positions[segment] ?: 0
            positions[segment] = position + 1
            val role = raw["role"]?.jsonPrimitive?.contentOrNull
            if (role != "user" && role != "assistant") continue
            if ((raw["content"] as? JsonPrimitive)?.contentOrNull.isNullOrBlank()) continue
            val id = raw["id"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() } ?: "$segment-$position"
            ids.getOrPut(segment) { mutableListOf() }.add(id)
            val previous = byId[id]
            val saved = previous?.message
            if (saved != null && previous.position == position && saved["segmentId"]?.jsonPrimitive?.content == segment &&
                saved["role"] == raw["role"] && saved["content"] == raw["content"] &&
                saved["userInput"] == raw["userInput"] && saved["createdAt"] == raw["createdAt"]) continue
            val text = buildJsonObject {
                put("role", role)
                put("segmentId", segment)
                put("content", raw.getValue("content"))
                raw["userInput"]?.let { put("userInput", it) }
                raw["createdAt"]?.let { put("createdAt", it) }
            }
            val row = Row(id, previous?.seq ?: rows.size + 1, position, text)
            if (previous == null) rows.add(row) else rows[row.seq - 1] = row
            byId[id] = row
            mark(row)
        }
        for (segment in if (target == null) (segments.keys - videos.keys) + ids.keys else setOf(target)) {
            val before = segments[segment].orEmpty()
            val next = ids[segment].orEmpty()
            if (before.size > next.size || before.indices.any { before[it] != next[it] }) {
                for (id in before - next.toSet()) {
                    val removed = byId.remove(id) ?: continue
                    rows[removed.seq - 1] = null
                    mark(removed.copy(message = null))
                }
            }
            if (next.isEmpty()) segments.remove(segment) else segments[segment] = next
        }
    }

    private fun pending(limit: Int) = queue.takeLast(limit).map { dirty.getValue(it) }

    private fun lookup(query: JsonObject): List<Row> {
        query["ids"]?.let { return it.jsonArray.mapNotNull { id -> byId[id.jsonPrimitive.content] } }
        query["sequences"]?.let { return it.jsonArray.mapNotNull { seq -> rows.getOrNull(seq.jsonPrimitive.int - 1) } }
        query["segmentId"]?.let { return segments[it.jsonPrimitive.content].orEmpty().mapNotNull(byId::get) }
        query["dirty"]?.let { return pending(it.jsonPrimitive.int) }
        query["recent"]?.let {
            val end = query["before"]?.jsonPrimitive?.int?.minus(1) ?: rows.size
            return rows.subList(0, end.coerceIn(0, rows.size)).asReversed().asSequence().filterNotNull()
                .take(it.jsonPrimitive.int).toList().asReversed()
        }
        val target = byId[query.getValue("around").jsonPrimitive.content] ?: return emptyList()
        val radius = query.getValue("radius").jsonPrimitive.int
        val segment = target.message?.get("segmentId")?.jsonPrimitive?.content ?: return emptyList()
        val group = segments.getValue(segment)
        val index = group.indexOf(target.id)
        return group.subList(maxOf(0, index - radius), minOf(group.size, index + radius + 1)).mapNotNull(byId::get)
    }

    private fun rebuild() {
        pages.clear()
        dirty.clear()
        queue.clear()
        revision++
        rows.forEach { if (it != null) mark(it) }
    }

    override fun install(host: JsFunctions, initialize: () -> Unit) = with(host) {
        function("readGeneralMessages") { args ->
            val query = Json.parseToJsonElement(args.single() as String).jsonObject
            JsonArray(locked { lookup(query) }.map(Row::encode)).toString()
        }
        function("readGeneralIndex") { args ->
            val keys = Json.decodeFromString<List<String>>(args.single() as String)
            locked { buildJsonObject { for (key in keys) pages[key]?.let { put(key, it) } } }.toString()
        }
        function("repairGeneralIndex") { args ->
            val sequences = Json.decodeFromString<List<Int>>(args.single() as String)
            locked {
                if (sequences.isEmpty()) rebuild()
                else sequences.forEach { rows.getOrNull(it - 1)?.let(::mark) }
            }
            "true"
        }
        function("prepareGeneralIndex") { args ->
            initialize()
            val requested = args.single() as String
            val (token, batch) = locked {
                if (version != null && version != requested) rebuild()
                version = requested
                revision to pending(BATCH)
            }
            buildJsonObject {
                put("token", token)
                put("changes", JsonArray(batch.map(Row::encode)))
            }.toString()
        }
        function("writeGeneralIndex") { args ->
            val changes = Json.decodeFromString<Map<String, String?>>(args[0] as String)
            val token = (args[1] as Number).toLong()
            locked {
                if (revision != token) return@locked "stale"
                for ((key, value) in changes) {
                    if (value == null) pages.remove(key) else pages[key] = value
                }
                repeat(minOf(BATCH, queue.size)) { dirty.remove(queue.removeAt(queue.lastIndex)) }
                revision++
                "true"
            }
        }
    }

    private companion object {
        const val BATCH = 100
    }
}
