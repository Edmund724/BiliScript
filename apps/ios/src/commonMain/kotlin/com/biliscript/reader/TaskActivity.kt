package com.biliscript.reader

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlin.uuid.Uuid

interface TaskEntry {
    fun taskHost(): TaskHost
}

@Serializable enum class TaskKind { TRANSCRIPTION, OVERVIEW, VIDEO_CHAT, GENERAL_CHAT }
enum class TaskOutcome { DONE, FAILED, CANCELLED }

@Serializable
data class TaskTarget(val kind: TaskKind, val id: String, val track: String? = null)

interface TaskLease {
    val expired: Boolean
    fun finish(outcome: TaskOutcome, target: TaskTarget?)
}

interface TaskTime {
    fun endTime()
}

// 仅主应用实现。系统回调和阅读器任务的开始、结束都在主线程串行处理。
interface TaskSystem {
    val inBackground: Boolean
    val nowSeconds: Double
    var alertRecords: String?
    fun requestTime(expire: () -> Unit): TaskTime
    fun authorizeAlerts(prompt: Boolean, result: (Boolean) -> Unit)
    fun postAlert(token: String, completed: Boolean, result: (Boolean) -> Unit)
    fun removeAlerts(tokens: List<String>)
}

@Serializable
private data class Ticket(val token: String, val target: TaskTarget, val issued: Double)

private const val MAX_TICKETS = 32
private const val LIFETIME_SECONDS = 7 * 24 * 60 * 60

class TaskHost(private val system: TaskSystem) {
    // 缺少记录表示未启用，已启用但没有可回跳的通知时保存空数组。
    private val tickets = system.alertRecords?.let {
        runCatching { Json.decodeFromString<List<Ticket>>(it) }.getOrNull()
    }?.toMutableList() ?: mutableListOf<Ticket>().also { system.alertRecords = null }
    private var enabled = system.alertRecords != null
    private var revision = 0L
    private val active = mutableSetOf<Lease>()
    private var open: ((TaskTarget) -> Unit)? = null
    private var pending: String? = null

    internal val canStart: Boolean get() = !system.inBackground

    fun beginTask(expire: () -> Unit): TaskLease = Lease(expire).also { it.start() }

    fun readAlerts(result: (Boolean) -> Unit) {
        if (!enabled) return result(false)
        prune()
        authorize(prompt = false, result)
    }

    fun setAlerts(enabled: Boolean, result: (Boolean) -> Unit) {
        revision++
        if (enabled) return authorize(prompt = true, result)
        disable()
        result(false)
    }

    private fun authorize(prompt: Boolean, result: (Boolean) -> Unit) {
        val request = revision
        system.authorizeAlerts(prompt) { allowed ->
            if (request == revision) {
                if (!allowed) disable()
                else if (prompt) {
                    enabled = true
                    save()
                }
            }
            result(enabled)
        }
    }

    private fun disable() {
        revision++
        enabled = false
        pending = null
        remove(tickets.map { it.token })
        system.alertRecords = null
    }

    fun forgetTask(id: String) {
        active.forEach { it.deleted.add(id) }
        remove(tickets.filter { it.target.id == id }.map { it.token })
    }

    internal fun forgetVideoChat(clip: String, track: String) = forgetChat(TaskTarget(TaskKind.VIDEO_CHAT, clip, track))

    internal fun forgetChat(target: TaskTarget) {
        active.forEach { it.deletedChats.add(target) }
        remove(tickets.filter { it.target == target }.map { it.token })
    }

    fun observeTap(open: ((TaskTarget) -> Unit)?) {
        this.open = open
        if (open != null) pending?.let(::handleTap)
    }

    // 冷启动先到通知代理，再到 Compose。只接受本机登记、仍有效且未消费的令牌。
    fun handleTap(token: String) {
        prune()
        if (tickets.none { it.token == token }) return
        pending = token
        if (open == null) return
        readAlerts { authorized ->
            val listener = open ?: return@readAlerts
            if (!authorized || pending != token) return@readAlerts
            val ticket = tickets.firstOrNull { it.token == token } ?: return@readAlerts
            remove(listOf(token))
            listener(ticket.target)
        }
    }

    private fun save() {
        system.alertRecords = if (enabled) Json.encodeToString(tickets.toList()) else null
    }

    private fun remove(tokens: List<String>) {
        if (tokens.isEmpty()) return
        if (pending in tokens) pending = null
        if (tickets.removeAll { it.token in tokens }) save()
        system.removeAlerts(tokens)
    }

    private fun prune() {
        val now = system.nowSeconds
        remove(tickets.filterNot { now - it.issued in 0.0..LIFETIME_SECONDS.toDouble() }.map { it.token })
    }

    private inner class Lease(expire: () -> Unit) : TaskLease {
        private var onExpire: (() -> Unit)? = expire
        private var time: TaskTime? = null
        private val permission = revision
        private var posting: String? = null
        val deleted = mutableSetOf<String>()
        val deletedChats = mutableSetOf<TaskTarget>()
        override var expired = false
            private set

        fun start() {
            active.add(this)
            if (!canStart) return expire()
            val granted = system.requestTime(::expire)
            if (expired) granted.endTime() else time = granted
        }

        private fun expire() {
            if (this !in active) return
            expired = true
            posting?.let { remove(listOf(it)) }
            try {
                onExpire?.invoke()
            } finally {
                release()
            }
        }

        private fun release() {
            active.remove(this)
            onExpire = null
            val current = time
            time = null
            current?.endTime()
        }

        override fun finish(outcome: TaskOutcome, target: TaskTarget?) {
            if (expired || onExpire == null) return
            onExpire = null
            if (outcome == TaskOutcome.CANCELLED || target == null || target.id.isBlank() ||
                target.id.contains("://") || target.track?.contains("://") == true ||
                !enabled || permission != revision || !system.inBackground
            ) return release()

            readAlerts { allowed ->
                if (!allowed || expired || permission != revision || !system.inBackground ||
                    target.id in deleted || target in deletedChats)
                    return@readAlerts release()
                val token = Uuid.random().toString()
                posting = token
                tickets.add(Ticket(token, target, system.nowSeconds))
                remove(tickets.dropLast(MAX_TICKETS).map { it.token })
                save()
                // 等系统受理通知后再归还宽限。过期、删除和关闭通知都可能与受理回调交错。
                system.postAlert(token, outcome == TaskOutcome.DONE) { sent ->
                    if (!sent || expired || tickets.none { it.token == token }) remove(listOf(token))
                    release()
                }
            }
        }
    }
}
