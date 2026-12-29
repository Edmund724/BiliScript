package com.biliscript.mobile.reader

import com.biliscript.mobile.core.JsRuntimePort
import kotlinx.serialization.json.*

internal class MemoryStorage(private val chat: GeneralChatArchive? = null) : MobileStorage() {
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
    fun speechSettings() = settings("androidSpeech")

    fun replaceSettings(config: JsonObject?, speech: JsonObject?): Pair<JsonObject?, JsonObject?> {
        val original = settings(CONFIG) to speechSettings()
        val local = table("local")
        if (config == null) local.remove(CONFIG) else local[CONFIG] = config.toString()
        if (speech == null) local.remove("androidSpeech") else local["androidSpeech"] = speech.toString()
        budget = null
        return original
    }

    override fun read(scope: String, key: String) =
        if (scope == "user-asset" && chat != null) chat.readChatAsset(key) else table(scope)[key]

    override fun keys(scope: String): List<String> =
        if (scope == "user-asset" && chat != null) Json.decodeFromString(checkNotNull(chat.chatAssetKeys()))
        else table(scope).keys.sorted()

    override fun remove(scope: String, keys: List<String>) {
        if (scope == "user-asset" && chat != null) {
            check(chat.removeChatAssets(Json.encodeToString(keys)))
            return
        }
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
        for (row in rows) {
            table(scope)[row.key] = row.json
            val entry = row.cache ?: continue
            entries[row.key] = entry
            if (entry.family == "asr-chunk") {
                val data = Json.encodeToJsonElement(entry).jsonObject + ("json" to JsonPrimitive(row.json))
                chunks?.saveChunk(entry.clipKey, row.key, JsonObject(data).toString())
            }
        }
        remove("cache", evicted)
    }

    override fun metadata() = entries.values.toList()
    override fun getCacheTotalBytes() = entries.values.sumOf { it.bytes }

    override fun touch(key: String, nowMs: Long) {
        val row = entries[key] ?: return
        entries[key] = row.copy(lastUsedAtMs = maxOf(nowMs, row.lastUsedAtMs))
    }

    fun bind(js: JsRuntimePort) = js.define("__bsStorage") { install(js, this) }
}
