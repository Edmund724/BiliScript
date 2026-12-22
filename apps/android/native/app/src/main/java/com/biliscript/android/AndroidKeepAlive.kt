package com.biliscript.android

import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.PowerManager
import android.util.Log
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import org.json.JSONObject

internal interface KeepAlivePort {
    fun acquire(task: JSONObject, clip: JSONObject, cancel: () -> Unit): KeepAliveLease
}

internal interface KeepAliveLease {
    fun update(message: String)
    fun release(terminal: ReaderEvent? = null)
}

private const val WAKE_LIMIT_MS = 6 * 60 * 60 * 1000L

internal class AndroidKeepAlive(private val app: ReaderApplication) : KeepAlivePort {
    private val notifications = ReaderTaskNotifications(app)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val active = linkedMapOf<String, Lease>()
    private val watching = mutableMapOf<Any, String>()
    private var visible = 0
    private var starting = false
    private var service: ReaderTaskService? = null
    private var wakeLock: PowerManager.WakeLock? = null

    @Synchronized fun started() { visible++ }
    @Synchronized fun stopped() { visible-- }

    @Synchronized
    fun watch(owner: Any, clipKey: String?) {
        if (clipKey == null) watching.remove(owner) else watching[owner] = clipKey
    }

    @Synchronized
    fun refreshNotifications() {
        if (service == null) return
        active.values.forEachIndexed { index, lease -> notifications.update(lease.notice, index == 0) }
    }

    private fun observed(notice: TaskNotice) = visible > 0 && notice.clipKey in watching.values

    @Synchronized
    override fun acquire(task: JSONObject, clip: JSONObject, cancel: () -> Unit): KeepAliveLease {
        check(visible > 0) { "应用已切到后台，请返回阅读器重新发起任务。" }
        val notice = TaskNotice(task, clip)
        if (active.isEmpty()) {
            try {
                val power = app.getSystemService(PowerManager::class.java)!!
                wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "BiliScript:ReaderTask").apply {
                    setReferenceCounted(false)
                    acquire(WAKE_LIMIT_MS)
                }
                if (!starting) {
                    notifications.createChannel()
                    checkNotNull(app.startForegroundService(Intent(app, ReaderTaskService::class.java)))
                    starting = true
                }
            } catch (_: RuntimeException) {
                unlock()
                error("系统未能启动阅读器后台服务，请保持应用在前台后重试。")
            }
        }
        val lease = Lease(notice, cancel)
        active[notice.token] = lease
        if (service != null) notifications.update(notice, false)
        return lease
    }

    @Synchronized
    fun attach(owner: ReaderTaskService) {
        starting = false
        service = owner
        val first = active.values.firstOrNull()
        try {
            // 任务即使先于 onStartCommand 结束，系统仍要求服务在限时内调用 startForeground。
            val notification = first?.let { notifications.progress(it.notice) } ?: notifications.idle()
            owner.startForeground(PROGRESS_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        } catch (_: RuntimeException) {
            interrupt(owner, "未能启动后台服务，请返回阅读器重试")
            return
        }
        if (first == null) stop() else active.values.drop(1).forEach { notifications.update(it.notice, false) }
    }

    @Synchronized
    fun cancel(token: String) {
        active[token]?.cancel()
    }

    @Synchronized
    fun interrupt(owner: ReaderTaskService, reason: String) {
        if (service !== owner) return
        stop()
        active.values.forEach {
            it.cancel()
            notifications.remove(it.notice)
            if (!observed(it.notice)) notifications.finish(it.notice, reason)
        }
        active.clear()
    }

    private fun stop() {
        val owner = service
        service = null
        try {
            try {
                owner?.stopForeground(Service.STOP_FOREGROUND_REMOVE)
            } finally {
                owner?.stopSelf()
            }
        } catch (_: RuntimeException) {
            Log.w("BiliScript", "系统未能正常停止阅读器后台服务。")
        }
        unlock()
    }

    private fun unlock() {
        val lock = wakeLock ?: return
        wakeLock = null
        if (lock.isHeld) lock.release()
    }

    private inner class Lease(val notice: TaskNotice, private val onCancel: () -> Unit) : KeepAliveLease {
        private var cancelling = false

        fun cancel() {
            if (cancelling) return
            cancelling = true
            scope.launch {
                try {
                    onCancel()
                } catch (_: Exception) {
                    Log.w("BiliScript", "无法取消阅读器任务，请返回阅读器重试。")
                }
            }
        }

        override fun update(message: String): Unit = synchronized(this@AndroidKeepAlive) {
            if (notice.token !in active || cancelling) return
            val line = message.lineSequence().first().trim()
            if (line.isEmpty() || line == notice.progress) return
            notice.progress = line
            if (service != null) notifications.update(notice, active.values.first() === this)
        }

        override fun release(terminal: ReaderEvent?): Unit = synchronized(this@AndroidKeepAlive) {
            val primary = active.values.firstOrNull() === this
            if (active.remove(notice.token) == null) return
            when {
                active.isEmpty() -> stop()
                !primary -> notifications.remove(notice)
                service != null -> {
                    val next = active.values.first().notice
                    notifications.update(next, true)
                    notifications.remove(next)
                }
            }
            if (observed(notice) || terminal?.type == "cancelled") return
            val result = when (terminal?.type) {
                "asr-ready", "ocr-ready", "overview-ready", "chat" -> "已完成"
                else -> "失败，请返回阅读器重试"
            }
            notifications.finish(notice, result)
        }
    }
}
