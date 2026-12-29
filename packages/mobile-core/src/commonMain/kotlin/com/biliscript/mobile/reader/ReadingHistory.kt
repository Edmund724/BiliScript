package com.biliscript.mobile.reader

import kotlin.time.Clock
import kotlinx.serialization.json.*

internal class ReadingHistory(private val store: MobileStorage) {
    private companion object {
        const val HISTORY = "androidHistory:"
        const val OVERVIEW = "androidOverview:"
        const val HIGHLIGHTS = "androidHighlights:"
        const val CONVERSATION = "androidConversation:"
        const val ASSETS = "user-asset"
    }

    private fun JsonObject.text(key: String) = (get(key) as? JsonPrimitive)?.takeIf { it.isString }?.content.orEmpty()

    fun visit(clip: String, title: String, input: String, author: String, coverUrl: String) {
        val data = buildJsonObject {
            put("input", input)
            put("title", title)
            put("author", author)
            if (coverUrl.isNotEmpty()) put("coverUrl", coverUrl)
        }.toString()
        saveCache(HISTORY, clip, data)
    }

    private fun saveCache(family: String, clip: String, data: String) = store.serialized {
        val now = Clock.System.now().toEpochMilliseconds()
        val meta = CacheMetadata(family + clip, family, clip, data.encodeToByteArray().size.toLong(), now, now)
        store.persist("cache", listOf(LocalRecord(meta.key, data, meta)))
        Unit
    }

    fun saveOverview(clip: String, data: String) = saveCache(OVERVIEW, clip, data)

    fun overview(clip: String) = store.serialized { store.read("cache", OVERVIEW + clip) }

    fun saveConversation(key: String, data: String, limit: Int): List<String> {
        require(key.startsWith(CONVERSATION))
        store.persist(ASSETS, listOf(LocalRecord(key, data)))
        if (limit <= 0) return emptyList()
        val other = store.keys(ASSETS).filter { it != key && it.startsWith(CONVERSATION) }
        if (other.size < limit) return emptyList()
        val removed = other.map { name ->
            val record = store.read(ASSETS, name)?.let { Json.parseToJsonElement(it) as? JsonObject }
            name to ((record?.get("updatedAt") as? JsonPrimitive)?.longOrNull ?: 0L)
        }.sortedByDescending { it.second }.drop(limit - 1).map { it.first }
        store.remove(ASSETS, removed)
        return removed
    }

    fun latestConversation(clip: String): String? = store.serialized {
        val prefix = "$CONVERSATION$clip:"
        store.keys(ASSETS).asSequence().filter { it.startsWith(prefix) }.mapNotNull { key ->
            val row = store.read(ASSETS, key)?.let { Json.parseToJsonElement(it) as? JsonObject } ?: return@mapNotNull null
            val id = row.text("id").trim()
            if (id.isEmpty() || row.text("contextKey") != clip || row.text("kind") == "live-text-tool") return@mapNotNull null
            val updated = (row["updatedAt"] as? JsonPrimitive)?.longOrNull ?: (row["createdAt"] as? JsonPrimitive)?.longOrNull
            id to (updated ?: 0L)
        }.maxByOrNull { it.second }?.first
    }

    private fun highlights(data: String?): JsonArray {
        val rows = data?.let { Json.parseToJsonElement(it) as? JsonArray } ?: return JsonArray(emptyList())
        val seen = mutableSetOf<String>()
        return buildJsonArray {
            for (value in rows) {
                val row = value as? JsonObject ?: continue
                val id = row.text("id").trim()
                val text = row.text("text").trim()
                if (id.isEmpty() || text.isEmpty() || !seen.add(id)) continue
                fun number(key: String) = (row[key] as? JsonPrimitive)?.takeUnless { it.isString }
                addJsonObject {
                    put("id", id)
                    put("text", text)
                    put("source", if (row.text("source") == "overview") "overview" else "subtitle")
                    put("from", number("from")?.doubleOrNull?.takeIf { it.isFinite() })
                    put("createdAt", number("createdAt")?.doubleOrNull?.toLong()?.coerceAtLeast(0L)
                        ?: Clock.System.now().toEpochMilliseconds())
                    number("subtitleIndex")?.intOrNull?.takeIf { it >= 0 }?.let { put("subtitleIndex", it) }
                }
            }
        }
    }

    fun loadHighlights(clip: String) = store.serialized { highlights(store.read(ASSETS, HIGHLIGHTS + clip)).toString() }

    fun saveHighlights(clip: String, raw: String) = store.serialized {
        val data = highlights(raw).toString()
        store.persist(ASSETS, listOf(LocalRecord(HIGHLIGHTS + clip, data)))
        data
    }

    fun list(keyword: String) = store.serialized {
        val query = keyword.trim()
        val conversations = store.keys(ASSETS).filter { it.startsWith(CONVERSATION) }
            .mapTo(mutableSetOf()) { it.removePrefix(CONVERSATION).substringBefore(':') }
        val visits = store.metadata().filter { it.family == HISTORY }.sortedWith(byRecency.reversed())
        buildJsonArray {
            for (visit in visits) {
                val record = store.read("cache", visit.key)?.let { Json.parseToJsonElement(it) as? JsonObject } ?: continue
                val overview = store.read("cache", OVERVIEW + visit.clipKey)?.let { Json.parseToJsonElement(it) as? JsonObject }
                val summary = overview?.text("summary").orEmpty()
                if (!summary.contains(query, ignoreCase = true) &&
                    listOf("title", "author", "input").none { record.text(it).contains(query, ignoreCase = true) }) continue
                addJsonObject {
                    record.forEach { (name, value) -> put(name, value) }
                    put("clipKey", visit.clipKey)
                    put("excerpt", summary.take(120))
                    put("hasOverview", overview != null)
                    put("hasChat", visit.clipKey in conversations)
                }
            }
        }.toString()
    }

    fun remove(clip: String) = store.serialized {
        val items = store.metadata().filter { it.clipKey == clip }
        if (items.any { it.family == HISTORY }) store.remove("cache", items.map { it.key })
    }
}
