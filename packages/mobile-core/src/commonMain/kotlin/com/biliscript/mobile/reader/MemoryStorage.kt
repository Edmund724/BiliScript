package com.biliscript.mobile.reader

import com.biliscript.mobile.core.JsRuntimePort
import kotlinx.serialization.json.*

internal class MemoryStorage(
    private val chat: GeneralChatArchive? = null,
    private val cache: DerivedCacheArchive? = chat as? DerivedCacheArchive,
    private var deferCacheWrites: Boolean = false,
    private val invalidation: DerivedCacheArchive? = cache,
    private val recall: GeneralRecallIndex? = null,
    val historyIndex: GeneralRecallIndex = recall ?: GeneralRecallIndex()
) : MobileStorage() {
    private var indexed = false

    fun forTopic(general: Boolean) = if (general) {
        MemoryStorage(chat, cache, historyIndex = historyIndex)
    } else MemoryStorage(cache = cache, recall = historyIndex)

    override fun generalMessagesSaved(messages: JsonArray) {
        // 隔离运行时只暂存当前段，共用的索引由持有完整历史的宿主维护。
        if (recall != null) return
        historyIndex.replaceStream(messages)
        indexed = true
    }

    private val touched = mutableMapOf<String, Long>()
    private val removed = mutableSetOf<String>()
    private val CacheMetadata.derived get() = family != "asr-chunk" && family != "asr-preview"

    private fun updateCache(rows: List<LocalRecord>, deleted: List<String>) {
        if (cache == null || rows.isEmpty() && deleted.isEmpty()) return
        val values = buildJsonArray {
            for (row in rows) add(JsonObject(Json.encodeToJsonElement(checkNotNull(row.cache)).jsonObject +
                ("json" to JsonPrimitive(row.json))))
        }
        check(cache.updateDerived(values.toString(), Json.encodeToString(deleted)))
    }

    // 打开视频期间先读取旧缓存，书架确认接纳本次阅读后才能写入。
    fun flushDerived() {
        if (!deferCacheWrites || cache == null) return
        val values = table("cache")
        val rows = entries.values.filter { it.derived }.map { LocalRecord(it.key, values.getValue(it.key), it) }
        updateCache(rows, removed.toList())
        for (row in rows) {
            values.remove(row.key)
            entries.remove(row.key)
        }
        for ((key, now) in touched) if (key !in removed) cache.touchDerived(key, now)
        touched.clear()
        removed.clear()
        deferCacheWrites = false
    }

    private var chunks: TranscriptionChunks? = null
    private val scopes = mutableMapOf<String, MutableMap<String, String>>()
    private val entries = mutableMapOf<String, CacheMetadata>()

    // 完整转写已交给宿主，磁盘分片须等成稿归档成功才能清理。
    fun detachChunks() {
        chunks = null
    }

    fun resumeChunks(clip: String, archive: TranscriptionChunks?) {
        chunks = archive ?: return
        for (data in archive.readChunks(clip)) {
            val row = runCatching { Json.parseToJsonElement(data).jsonObject }.getOrNull() ?: continue
            val entry = runCatching { Json.decodeFromJsonElement<CacheMetadata>(JsonObject(row - "json")) }.getOrNull() ?: continue
            if (!entry.key.startsWith("asr-chunk:$clip:") || entry.clipKey != clip || entry.family != "asr-chunk") continue
            val json = (row["json"] as? JsonPrimitive)?.content ?: continue
            if (runCatching { Json.parseToJsonElement(json).jsonObject }.isFailure) continue
            table("cache")[entry.key] = json
            entries[entry.key] = entry
        }
    }

    private fun table(scope: String) = scopes.getOrPut(scope) { mutableMapOf() }

    private fun settings(key: String) = table("local")[key]?.let { Json.parseToJsonElement(it).jsonObject }
    fun configuration() = settings(CONFIG) ?: JsonObject(emptyMap())
    fun speechSettings() = settings(MobileSettings.SPEECH)

    fun replaceSettings(config: JsonObject?, speech: JsonObject?): Pair<JsonObject?, JsonObject?> {
        val original = settings(CONFIG) to speechSettings()
        val local = table("local")
        if (config == null) local.remove(CONFIG) else local[CONFIG] = config.toString()
        if (speech == null) local.remove(MobileSettings.SPEECH) else local[MobileSettings.SPEECH] = speech.toString()
        settings.replaced()
        budget = null
        return original
    }

    override fun read(scope: String, key: String): String? = when {
        scope == "user-asset" && chat != null -> chat.readChatAsset(key)
        scope == "cache" && cache != null && key !in removed -> table(scope)[key] ?: cache.readDerived(key)
        else -> table(scope)[key]
    }

    override fun keys(scope: String): List<String> = when {
        scope == "user-asset" && chat != null -> Json.decodeFromString(checkNotNull(chat.chatAssetKeys()))
        scope == "cache" && cache != null -> metadata().map { it.key }.sorted()
        else -> table(scope).keys.sorted()
    }

    override fun remove(scope: String, keys: List<String>) {
        if (scope == "user-asset" && chat != null) {
            check(chat.removeChatAssets(Json.encodeToString(keys)))
            return
        }
        if (scope == "cache") deleteDerived(keys)
        removeLocal(scope, keys)
    }

    // 访问资格失效时不会进入阅读页，不能等到建档时才移除离线目录。
    override fun invalidateReading(key: String, wholeVideo: Boolean) {
        val keys = readingKeys(key, wholeVideo) {
            val saved = invalidation?.let { Json.decodeFromString<List<CacheMetadata>>(checkNotNull(it.derivedMetadata())) }
            entries.keys.toList() + saved.orEmpty().map { it.key }
        }
        if (invalidation != null && keys.isNotEmpty()) check(invalidation.updateDerived("[]", Json.encodeToString(keys)))
        removeLocal("cache", keys)
        keys.forEach(touched::remove)
    }

    private fun deleteDerived(keys: List<String>) {
        if (cache == null) return
        val deleted = keys.filter { entries[it]?.derived != false }
        if (deferCacheWrites) removed.addAll(deleted) else updateCache(emptyList(), deleted)
    }

    private fun removeLocal(scope: String, keys: List<String>) {
        for (key in keys) {
            table(scope).remove(key)
            if (scope == "cache" && entries.remove(key)?.family == "asr-chunk") chunks?.removeChunk(key)
        }
    }

    override fun commit(scope: String, rows: List<LocalRecord>, evicted: List<String>) {
        if (scope == "user-asset" && chat != null) {
            val data = buildJsonArray {
                rows.forEach { row -> addJsonObject { put("key", row.key); put("json", row.json) } }
            }
            check(chat.writeChatAssets(data.toString()))
            return
        }
        val durable = scope == "cache" && cache != null
        if (durable) {
            if (deferCacheWrites) {
                deleteDerived(evicted)
                rows.forEach { removed.remove(it.key) }
            } else {
                updateCache(rows.filter { it.cache?.derived == true }, evicted.filter { entries[it]?.derived != false })
            }
        }
        for (row in rows) {
            if (durable && !deferCacheWrites && row.cache?.derived == true) continue
            table(scope)[row.key] = row.json
            val entry = row.cache ?: continue
            entries[row.key] = entry
            if (entry.family == "asr-chunk") {
                val data = Json.encodeToJsonElement(entry).jsonObject + ("json" to JsonPrimitive(row.json))
                chunks?.saveChunk(entry.clipKey, row.key, JsonObject(data).toString())
            }
        }
        removeLocal("cache", evicted)
    }

    override fun metadata(): List<CacheMetadata> {
        if (cache == null) return entries.values.toList()
        val saved = Json.decodeFromString<List<CacheMetadata>>(checkNotNull(cache.derivedMetadata()))
        return saved.mapNotNull { row ->
            if (row.key in entries || row.key in removed) return@mapNotNull null
            val now = touched[row.key] ?: return@mapNotNull row
            row.copy(lastUsedAtMs = maxOf(now, row.lastUsedAtMs))
        } + entries.values
    }

    override fun getCacheTotalBytes() = metadata().sumOf { it.bytes }

    override fun touch(key: String, nowMs: Long) {
        val row = entries[key]
        if (row == null) {
            if (deferCacheWrites) touched[key] = nowMs else cache?.touchDerived(key, nowMs)
            return
        }
        entries[key] = row.copy(lastUsedAtMs = maxOf(nowMs, row.lastUsedAtMs))
    }

    fun bind(js: JsRuntimePort) = js.define("__bsStorage") {
        install(js, this)
        historyIndex.install(this) {
            if (recall == null && !indexed) {
                val data = read("user-asset", GENERAL_MAIN_KEY)
                val messages = data?.let { Json.parseToJsonElement(it).jsonObject["messages"] as? JsonArray }
                generalMessagesSaved(messages ?: JsonArray(emptyList()))
            }
        }
    }
}
