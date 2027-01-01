package com.biliscript.mobile.reader

import com.biliscript.mobile.core.JsFunctions
import kotlin.time.Clock
import kotlinx.serialization.json.*

internal class ReadingHistory(private val store: MobileStorage) {
    private companion object {
        const val HISTORY = "androidHistory:"
        const val OVERVIEW = "androidOverview:"
        const val HIGHLIGHTS = "androidHighlights:"
        const val ASSETS = "user-asset"
    }

    private val conversations = ConversationHistory(store)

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

    fun installConversations(owner: Any, host: JsFunctions) = conversations.install(owner, host)

    fun latestConversation(clip: String) = conversations.latest(clip)

    fun listConversations(clip: String?, keyword: String = "") = conversations.list(clip, keyword)

    fun loadGeneralSegment(segmentId: String?) = conversations.loadGeneralSegment(segmentId)

    fun loadConversation(clip: String, id: String) = conversations.load(clip, id)

    fun conversationText(clip: String, id: String) = conversations.transcript(clip, id)

    fun deleteConversation(clip: String, id: String) = conversations.remove(clip, id)

    fun loadQuiz(clip: String, id: String, card: String) = conversations.loadQuiz(clip, id, card)

    fun saveQuiz(clip: String, id: String, card: String, value: JsonObject?) = conversations.saveQuiz(clip, id, card, value)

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

    fun highlightClips() = store.serialized {
        store.keys(ASSETS).filter { it.startsWith(HIGHLIGHTS) }.map { it.removePrefix(HIGHLIGHTS) }
    }

    fun saveHighlights(clip: String, raw: String) = store.serialized {
        val data = highlights(raw).toString()
        store.persist(ASSETS, listOf(LocalRecord(HIGHLIGHTS + clip, data)))
        data
    }

    fun visits() = store.serialized {
        store.metadata().filter { it.family == HISTORY }.sortedWith(byRecency.reversed()).mapNotNull { visit ->
            val record = store.read("cache", visit.key)?.let { Json.parseToJsonElement(it) as? JsonObject }
            record?.let { visit to it }
        }
    }

    fun list(keyword: String) = store.serialized {
        val query = keyword.trim()
        val chatClips = conversations.clips()
        buildJsonArray {
            for ((visit, record) in visits()) {
                val overview = store.read("cache", OVERVIEW + visit.clipKey)?.let { Json.parseToJsonElement(it) as? JsonObject }
                val summary = overview?.text("summary").orEmpty()
                if (!summary.contains(query, ignoreCase = true) &&
                    listOf("title", "author", "input").none { record.text(it).contains(query, ignoreCase = true) }) continue
                addJsonObject {
                    record.forEach { (name, value) -> put(name, value) }
                    put("clipKey", visit.clipKey)
                    put("excerpt", summary.take(120))
                    put("hasOverview", overview != null)
                    put("hasChat", visit.clipKey in chatClips)
                }
            }
        }.toString()
    }

    fun remove(clip: String) = store.serialized {
        val items = store.metadata().filter { it.clipKey == clip }
        if (items.any { it.family == HISTORY }) store.remove("cache", items.map { it.key })
    }
}
