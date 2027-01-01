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
    internal val settings = MobileSettings()
    val history = ReadingHistory(this)
    private val leases = mutableMapOf<Any, MutableList<String>>()
    private data class Task(val kind: String, val key: String, val requestId: String? = null) {
        val protectsClip get() = kind != "transfer"
    }
    private val tasks = mutableMapOf<Any, MutableMap<Task, String>>()
    private var allowedBudgets = emptyList<Int>()
    private var historyLimits = emptyList<Int>()
    internal var artifactFamilies = emptySet<String>()
        private set
    private var defaultBudget = 0
    protected var budget: Long? = null

    internal open fun <T> serialized(action: () -> T): T = action()

    internal abstract fun read(scope: String, key: String): String?
    internal abstract fun keys(scope: String): List<String>
    internal open fun contains(scope: String, key: String) = read(scope, key) != null
    internal abstract fun remove(scope: String, keys: List<String>)
    internal abstract fun commit(scope: String, rows: List<LocalRecord>, evicted: List<String>)
    internal open val generalStream: GeneralStreamStorage? get() = null
    internal open fun generalMessagesSaved(messages: JsonArray) = Unit
    internal open fun invalidateReading(key: String, wholeVideo: Boolean) {
        remove("cache", readingKeys(key, wholeVideo) { keys("cache") })
    }

    protected fun readingKeys(key: String, wholeVideo: Boolean, all: () -> List<String>): List<String> {
        if (!wholeVideo) return listOf(key)
        val video = key.substringBefore('?')
        return all().filter { it.substringBefore('?') == video }
    }

    internal abstract fun metadata(): List<CacheMetadata>
    internal open fun matchesArtifact(key: String, family: String, clip: String) =
        metadata().any { it.key == key && it.family == family && it.clipKey == clip }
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

    internal fun active() = buildSet {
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

    internal fun evict(limit: Long): JsonObject {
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

    internal fun configure(defaultMb: Int, choices: List<Int>, limits: List<Int>) = serialized {
        defaultBudget = defaultMb
        allowedBudgets = choices
        historyLimits = limits
        trim()
    }

    internal fun historyLimit(): Int = setting("chatHistoryMaxCount")?.takeIf { it in historyLimits } ?: 0

    internal fun chatTask(owner: Any, clip: String, requestId: String?) = tasks[owner]?.get(Task("chat", clip, requestId))

    internal fun activeChatTasks(clip: String?) = tasks.values.asSequence()
        .flatMap { it.asSequence() }
        .filter { (task, _) -> task.kind == "chat" && (clip == null || task.key == clip) }
        .map { it.value }

    internal fun updateChatTask(owner: Any, clip: String, requestId: String, data: String) {
        tasks.getValue(owner)[Task("chat", clip, requestId)] = data
    }

    internal fun updateChatTasks(edit: (String) -> String) {
        for (rows in tasks.values) {
            for ((task, data) in rows) if (task.kind == "chat") rows[task] = edit(data)
        }
    }

    // 绑定抛错会中断整个 QuickJS 求值，写失败交给领域调用方决定是否允许继续。
    internal fun mutation(action: () -> List<String>): String = try {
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
        installSettings(host)
        installArtifacts(host)
        history.installConversations(owner, host)
        function("configure") { args ->
            serialized { artifactFamilies = Json.decodeFromString<Set<String>>(args[3] as String) }
            configure(
                (args[0] as Number).toInt(),
                Json.decodeFromString(args[1] as String),
                Json.decodeFromString(args[2] as String)
            )
        }
        function("assertIdle") { assertIdle() }
        function("acquireClip") { args -> acquire(owner, args[0] as String) }
        function("releaseClip") { args -> release(owner, args[0] as String) }
        function("pending") { args ->
            serialized { tasks[owner]?.get(Task(args[0] as String, args[1] as String)) }
        }
        function("pendingChats") { args ->
            serialized {
                val clip = args.single() as String
                tasks[owner].orEmpty().asSequence().filter { (task, _) -> task.kind == "chat" && task.key == clip }
                    .joinToString(prefix = "[", postfix = "]") { it.value }
            }
        }
        function("stage") { args ->
            serialized {
                val task = Task(args[0] as String, args[1] as String, args.getOrNull(3) as? String)
                tasks.getOrPut(owner) { mutableMapOf() }[task] = args[2] as String
            }
        }
        function("finish") { args ->
            serialized {
                val task = Task(args[0] as String, args[1] as String, args.getOrNull(2) as? String)
                val rows = tasks[owner] ?: return@serialized
                rows.remove(task)
                if (rows.isEmpty()) tasks.remove(owner)
                if (task.protectsClip) trim()
            }
        }
    }

    companion object {
        const val CONFIG = "androidConfig"
    }
}
