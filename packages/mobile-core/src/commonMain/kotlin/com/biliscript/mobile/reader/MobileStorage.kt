package com.biliscript.mobile.reader

import com.biliscript.mobile.core.JsFunctions
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.*

@Serializable
internal data class CacheMetadata(
    val key: String, val family: String, val clipKey: String,
    val bytes: Long, val updatedAtMs: Long, val lastUsedAtMs: Long
)

internal data class LocalRecord(val key: String, val json: String, val cache: CacheMetadata? = null)

internal val byRecency = compareBy<CacheMetadata>({ it.lastUsedAtMs }, { it.updatedAtMs }, { it.key })

internal abstract class MobileStorage {
    val history = ReadingHistory(this)
    private val leases = mutableMapOf<Any, MutableList<String>>()
    private data class Task(val kind: String, val key: String) {
        val protectsClip get() = kind != "transfer"
    }
    private val tasks = mutableMapOf<Any, MutableMap<Task, String>>()
    private var allowedBudgets = emptyList<Int>()
    private var historyLimits = emptyList<Int>()
    private var defaultBudget = 0
    protected var budget: Long? = null

    internal open fun <T> serialized(action: () -> T): T = action()

    internal abstract fun read(scope: String, key: String): String?
    internal abstract fun keys(scope: String): List<String>
    internal abstract fun remove(scope: String, keys: List<String>)
    internal abstract fun commit(scope: String, rows: List<LocalRecord>, evicted: List<String>)
    internal abstract fun metadata(): List<CacheMetadata>
    internal abstract fun touch(key: String, nowMs: Long)
    abstract fun getCacheTotalBytes(): Long

    private fun setting(name: String): Int? {
        val config = read("local", CONFIG)?.let { Json.parseToJsonElement(it) as? JsonObject }
        val settings = config?.get("settings") as? JsonObject
        return (settings?.get(name) as? JsonPrimitive)?.intOrNull
    }

    private fun cacheBudget(): Long {
        budget?.let { return it }
        val saved = setting("videoCacheMaxMb")
        val mb = saved?.takeIf { it in allowedBudgets } ?: defaultBudget
        check(mb > 0)
        return (mb * 1024L * 1024L).also { budget = it }
    }

    private fun active() = buildSet {
        leases.values.forEach { addAll(it) }
        tasks.values.forEach { rows -> rows.keys.forEach { if (it.protectsClip) add(it.key) } }
    }

    private fun eviction(index: Collection<CacheMetadata>, limit: Long): List<String> {
        var excess = index.sumOf { it.bytes } - limit
        if (excess <= 0) return emptyList()
        val protected = active()
        val evicted = mutableListOf<String>()
        for (row in index.sortedWith(byRecency)) {
            // 同一 BV 的公共缓存与活跃分 P 一起保护。
            if (row.clipKey in protected || protected.any { it.startsWith("bilibili|${row.clipKey}|") }) continue
            evicted.add(row.key)
            excess -= row.bytes
            if (excess <= 0) break
        }
        return evicted
    }

    private fun evict(limit: Long): JsonObject {
        val before = getCacheTotalBytes()
        val removed = if (before > limit) eviction(metadata(), limit) else emptyList()
        if (removed.isNotEmpty()) remove("cache", removed)
        val after = if (removed.isEmpty()) before else getCacheTotalBytes()
        return buildJsonObject {
            put("evictedKeys", Json.encodeToJsonElement(removed))
            put("freedBytes", before - after)
            put("remainingBytes", after)
            put("protectedClipKeys", Json.encodeToJsonElement(active().sorted()))
        }
    }

    private fun trim() {
        val limit = cacheBudget()
        if (getCacheTotalBytes() > limit) evict(limit)
    }

    internal fun persist(scope: String, rows: List<LocalRecord>): List<String> {
        val removed = if (scope == "cache") {
            val index = metadata().associateByTo(mutableMapOf()) { it.key }
            for (row in rows) index[row.key] = checkNotNull(row.cache)
            eviction(index.values, cacheBudget())
        } else emptyList()
        commit(scope, rows.filterNot { it.key in removed }, removed)
        if (scope == "local" && rows.any { it.key == CONFIG }) {
            budget = null
            trim()
        }
        return removed
    }

    private fun parseRows(scope: String, json: String): List<LocalRecord> =
        Json.parseToJsonElement(json).jsonArray.map {
            val row = it.jsonObject
            val key = row.getValue("key").jsonPrimitive.content
            val entry = if (scope == "cache") Json.decodeFromJsonElement<CacheMetadata>(JsonObject(row - "json")) else null
            LocalRecord(key, row.getValue("json").jsonPrimitive.content, entry)
        }

    // 绑定抛错会中断整个 QuickJS 求值，写失败交给领域调用方决定是否允许继续。
    private fun mutation(action: () -> List<String>): String = try {
        Json.encodeToString(serialized(action))
    } catch (_: Exception) {
        "本机存储更新失败，请检查设备存储空间和系统密钥状态。"
    }

    fun unbind(owner: Any) = serialized {
        leases.remove(owner)
        tasks.remove(owner)
        Unit
    }

    fun assertIdle() { check(active().isEmpty()) { "未释放阅读或缓存锁" } }

    fun acquire(owner: Any, clip: String) = serialized {
        leases.getOrPut(owner) { mutableListOf() } += clip
    }

    fun release(owner: Any, clip: String) = serialized {
        val held = leases.getValue(owner)
        check(held.remove(clip))
        if (held.isEmpty()) leases.remove(owner)
        trim()
    }

    protected fun install(owner: Any, host: JsFunctions) = with(host) {
        function("configure") { args ->
            serialized {
                defaultBudget = (args[0] as Number).toInt()
                allowedBudgets = Json.decodeFromString<List<Int>>(args[1] as String)
                historyLimits = Json.decodeFromString<List<Int>>(args[2] as String)
                trim()
            }
        }
        function("assertIdle") { assertIdle() }
        function("acquireClip") { args -> acquire(owner, args[0] as String) }
        function("releaseClip") { args -> release(owner, args[0] as String) }
        function("saveConversation") { args ->
            mutation {
                val limit = setting("chatHistoryMaxCount")?.takeIf { it in historyLimits } ?: 0
                history.saveConversation(args[0] as String, args[1] as String, limit)
            }
        }
        function("activeClips") { serialized { Json.encodeToString(active()) } }
        function("pending") { args ->
            serialized { tasks[owner]?.get(Task(args[0] as String, args[1] as String)) }
        }
        function("stage") { args ->
            serialized { tasks.getOrPut(owner) { mutableMapOf() }[Task(args[0] as String, args[1] as String)] = args[2] as String }
        }
        function("finish") { args ->
            serialized {
                val task = Task(args[0] as String, args[1] as String)
                val rows = tasks[owner] ?: return@serialized
                rows.remove(task)
                if (rows.isEmpty()) tasks.remove(owner)
                if (task.protectsClip) trim()
            }
        }
        function("read") { args -> serialized { read(args[0] as String, args[1] as String) } }
        function("keys") { args -> serialized { Json.encodeToString(keys(args[0] as String)) } }
        function("write") { args ->
            mutation {
                val scope = args[0] as String
                persist(scope, parseRows(scope, args[1] as String))
            }
        }
        function("remove") { args ->
            mutation {
                val scope = args[0] as String
                val names = Json.decodeFromString<List<String>>(args[1] as String)
                remove(scope, names)
                if (scope == "local" && CONFIG in names) {
                    budget = null
                    trim()
                }
                emptyList()
            }
        }
        function("evict") { args -> serialized { evict((args[0] as? Number)?.toLong() ?: cacheBudget()).toString() } }
        function("metadata") { args ->
            val family = args[0] as String
            serialized {
                Json.encodeToString(metadata().filter { family.isEmpty() || it.family == family }.sortedWith(byRecency.reversed()))
            }
        }
        function("touch") { args -> serialized { touch(args[0] as String, (args[1] as Number).toLong()) } }
        function("totalBytes") { getCacheTotalBytes().toDouble() }
    }

    companion object {
        const val CONFIG = "androidConfig"
    }
}
