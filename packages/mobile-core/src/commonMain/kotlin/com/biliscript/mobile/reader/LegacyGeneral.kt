package com.biliscript.mobile.reader

import kotlinx.serialization.json.*
import kotlin.uuid.Uuid

internal const val LEGACY_GENERAL_KEYS = """SELECT assetKey FROM general_topics
    WHERE assetKey GLOB '$GENERAL_PREFIX*' AND assetKey <> '$GENERAL_MAIN_KEY' AND clip='general' AND track=''
    ORDER BY updated,assetKey"""

// 由宿主在同一个升级事务内提供。主流只读会话头，每次只加载一个旧会话的正文。
internal interface LegacyGeneralStore {
    fun readAsset(key: String): JsonObject?
    fun writeAsset(key: String, row: JsonObject)
    fun appendSegment(row: JsonObject, summaries: JsonObject?)
    fun removeLegacy(key: String)
    fun hasSegment(id: String): Boolean
    fun hasMessage(id: String): Boolean
}

private fun JsonObject.time(name: String) = field(name).toLongOrNull()?.takeIf { it > 0 }

// 按活跃时间从早到晚导入。已有主流的当前话题和消息序号不受导入影响。
internal fun mergeLegacyGeneral(keys: List<String>, store: LegacyGeneralStore): Unit = with(store) {
    if (keys.isEmpty()) return@with
    val previous = readAsset(GENERAL_MAIN_KEY)
    val quizKey = "quiz:$GENERAL_MAIN_KEY"
    var firstCreated: Long? = null
    var progress: MutableMap<String, JsonElement>? = null
    for (key in keys) {
        require(key.startsWith(GENERAL_PREFIX) && key != GENERAL_MAIN_KEY)
        val source = key.removePrefix(GENERAL_PREFIX)
        val old = checkNotNull(readAsset(key))
        if (old.field("kind") != "chat" || old.field("contextKey") != "general" ||
            old["isVideoContext"] == JsonPrimitive(true) || source.isBlank()) continue
        val entries = old["messages"] as? JsonArray ?: continue
        if (entries.isEmpty()) continue
        val segment = if (source.startsWith("video:") || hasSegment(source)) Uuid.random().toString() else source
        val created = old.time("createdAt") ?: old.time("updatedAt") ?: 0L
        val updated = old.time("updatedAt") ?: created
        val ids = mutableSetOf<String>()
        val renamed = mutableMapOf<String, String>()
        val messages = entries.mapIndexed { index, entry ->
            val raw = entry.jsonObject
            val id = raw.field("id").trim()
            val first = id.isNotEmpty() && ids.add(id)
            val target = if (first && !hasMessage(id)) id else Uuid.random().toString()
            if (first && target != id) renamed[id] = target
            buildJsonObject {
                raw.forEach { (name, value) -> put(name, value) }
                put("segmentId", segment)
                put("id", target)
                if (raw.time("createdAt") == null) put("createdAt", if (index == entries.lastIndex) updated else created)
            }
        }
        firstCreated = minOf(firstCreated ?: created, created)
        val row = buildJsonObject {
            put("id", GENERAL_MAIN_STREAM_ID)
            put("title", "通用对话")
            put("kind", "chat")
            put("contextKey", "general")
            put("isVideoContext", false)
            put("createdAt", firstCreated)
            put("updatedAt", updated)
            previous?.forEach { (name, value) -> put(name, value) }
            put("messages", JsonArray(messages))
        }
        val summaries = (old["summaryAnchor"] as? JsonObject)?.let { anchor ->
            val covered = anchor["coveredMessageIds"] as? JsonArray
            val mapped = if (covered == null) anchor else JsonObject(anchor + ("coveredMessageIds" to
                JsonArray(covered.map { renamed[it.jsonPrimitive.content]?.let(::JsonPrimitive) ?: it })))
            buildJsonObject {
                putJsonObject("migrated") {
                    put("segmentId", segment)
                    put("anchor", mapped)
                }
            }
        }
        appendSegment(row, summaries)
        readAsset("quiz:$key")?.let { cards ->
            val merged = progress ?: readAsset(quizKey).orEmpty().toMutableMap().also { progress = it }
            for ((name, value) in cards) {
                val message = name.substringBeforeLast(':')
                val target = renamed[message]?.let { "$it:${name.substringAfterLast(':')}" } ?: name
                merged[target] = value
            }
        }
        removeLegacy(key)
    }
    progress?.let { writeAsset(quizKey, JsonObject(it)) }
    previous?.get("lastSegmentId")?.let { last ->
        val header = checkNotNull(readAsset(GENERAL_MAIN_KEY))
        writeAsset(GENERAL_MAIN_KEY, JsonObject(header + ("lastSegmentId" to last)))
    }
}
