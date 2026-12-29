package com.biliscript.reader

import org.junit.Assert.*

internal class TestTaskTime(val expire: () -> Unit) : TaskTime {
    var ends = 0
    override fun endTime() { ends++ }
}

internal class TaskDevice : TaskSystem {
    override var inBackground = false
    override var nowSeconds = 1_800_000_000.0
    override var alertRecords: String? = null
    val grants = mutableListOf<TestTaskTime>()
    val notifications = mutableMapOf<String, Boolean>()
    val requests = mutableListOf<Boolean>()
    val authorizations = ArrayDeque<(Boolean) -> Unit>()
    val posts = ArrayDeque<(Boolean) -> Unit>()
    val host = TaskHost(this)

    override fun requestTime(expire: () -> Unit) = TestTaskTime(expire).also { grants.add(it) }

    override fun authorizeAlerts(prompt: Boolean, result: (Boolean) -> Unit) {
        requests += prompt
        authorizations.addLast(result)
    }

    override fun postAlert(token: String, completed: Boolean, result: (Boolean) -> Unit) {
        posts.addLast { success ->
            if (success) notifications[token] = completed
            result(success)
        }
    }

    override fun removeAlerts(tokens: List<String>) { notifications.keys.removeAll(tokens.toSet()) }

    fun enable() {
        host.setAlerts(true) { assertTrue(it) }
        authorizations.removeFirst()(true)
    }

    fun deliver(target: TaskTarget, outcome: TaskOutcome = TaskOutcome.DONE): String {
        inBackground = false
        val lease = host.beginTask { fail() }
        inBackground = true
        lease.finish(outcome, target)
        authorizations.removeFirst()(true)
        posts.removeFirst()(true)
        return notifications.keys.last()
    }
}
