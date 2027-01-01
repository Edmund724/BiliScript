package com.biliscript.mobile.reader

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.isActive
import kotlinx.coroutines.job
import kotlinx.coroutines.launch

// 分 P 的键包含字幕轨。普通对话没有分 P，使用独立会话 ID。
internal class ConversationDrafts<T> {
    private val entries = mutableMapOf<Pair<String?, String>, T>()

    operator fun get(clip: String?, thread: String) = entries[clip to thread]

    fun getOrPut(clip: String?, thread: String, create: () -> T) = entries.getOrPut(clip to thread, create)

    operator fun set(clip: String?, thread: String, draft: T) {
        entries[clip to thread] = draft
    }

    fun take(clip: String?, thread: String) = entries.remove(clip to thread)

    fun forgetVideo(clip: String) {
        entries.keys.removeAll { it.first == clip }
    }
}

// 每条视频字幕轨或普通对话独占一份。切页保留会话，离开后只转交暂停的队列和草稿。
internal class ConversationSession(
    private val scope: CoroutineScope, private val abort: () -> Unit, private val pauseQueue: () -> Unit
) {
    private var attached = true
    val available get() = attached && scope.isActive
    var reply: Job? = null
        private set
    var stopping = false
        private set

    fun launchReply(block: suspend CoroutineScope.() -> Unit) {
        check(available)
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            // 本轮可能同步完成并启动下一条，返回后再赋值会覆盖下一条的句柄。
            reply = coroutineContext.job
            stopping = false
            block()
        }
    }

    fun stop() {
        pauseQueue()
        if (reply?.isActive != true || stopping) return
        stopping = true
        abort()
    }

    suspend fun awaitReply() {
        do {
            val current = reply
            current?.join()
        } while (current !== reply)
    }

    suspend fun delete(remove: suspend () -> Boolean): Boolean {
        attached = false
        var removed = false
        try {
            stop()
            awaitReply()
            removed = remove()
            return removed
        } finally {
            attached = !removed
        }
    }

    fun detach() {
        attached = false
    }

    fun attach() {
        attached = true
    }
}
