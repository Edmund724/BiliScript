package com.biliscript.reader

import org.junit.Assert.*
import org.junit.Test
import java.util.UUID

class TaskActivityTest {
    private val video = TaskTarget(TaskKind.VIDEO_CHAT, "bilibili|BV1AbCdEfGhI|1337", "ai-zh")
    private val general = TaskTarget(TaskKind.GENERAL_CHAT, UUID.randomUUID().toString())

    internal class Time(val expire: () -> Unit) : TaskTime {
        var ends = 0
        override fun endTime() { ends++ }
    }

    internal class Device : TaskSystem {
        override var inBackground = false
        override var nowSeconds = 1_800_000_000.0
        override var alertRecords: String? = null
        val grants = mutableListOf<Time>()
        val notifications = mutableMapOf<String, Boolean>()
        val requests = mutableListOf<Boolean>()
        val authorizations = ArrayDeque<(Boolean) -> Unit>()
        val posts = ArrayDeque<(Boolean) -> Unit>()
        val host = TaskHost(this)

        override fun requestTime(expire: () -> Unit) = Time(expire).also { grants.add(it) }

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

    @Test fun defaultOffAndDeniedNeverPromptFromAJob() {
        val device = Device()
        val host = device.host
        host.readAlerts { assertFalse(it) }
        val first = host.beginTask { fail() }
        device.inBackground = true
        first.finish(TaskOutcome.DONE, video)
        assertEquals(1, device.grants.single().ends)
        assertTrue(device.requests.isEmpty())
        device.inBackground = false
        host.setAlerts(true) { assertFalse(it) }
        device.authorizations.removeFirst()(false)
        val second = host.beginTask { fail() }
        device.inBackground = true
        second.finish(TaskOutcome.FAILED, general)
        assertEquals(listOf(true), device.requests)
        assertTrue(device.posts.isEmpty())
        assertNull(device.alertRecords)
    }

    @Test fun expiredGrantStopsOnlyItsOwnJobAndCannotReportLateSuccess() {
        val device = Device()
        device.enable()
        var expired = 0
        lateinit var first: TaskLease
        first = device.host.beginTask {
            expired++
            first.finish(TaskOutcome.DONE, video)
        }
        val second = device.host.beginTask { fail() }
        device.inBackground = true
        device.grants.first().expire()
        device.grants.first().expire()
        first.finish(TaskOutcome.DONE, video)
        assertTrue(first.expired)
        assertEquals(1, expired)
        assertEquals(1, device.grants.first().ends)
        assertEquals(0, device.grants.last().ends)
        second.finish(TaskOutcome.CANCELLED, general)
        second.finish(TaskOutcome.DONE, general)
        assertEquals(1, device.grants.last().ends)
        assertTrue(device.authorizations.isEmpty())
        assertTrue(device.posts.isEmpty())
    }

    @Test fun foregroundCompletionAndAttemptsToContinueAQueueInBackgroundStaySilent() {
        val device = Device()
        device.enable()
        device.host.beginTask { fail() }.finish(TaskOutcome.DONE, video)
        assertEquals(1, device.grants.single().ends)
        device.inBackground = true
        var cancelled = false
        val next = device.host.beginTask { cancelled = true }
        assertTrue(next.expired)
        assertTrue(cancelled)
        next.finish(TaskOutcome.DONE, general)
        assertEquals(1, device.grants.size)
        assertTrue(device.authorizations.isEmpty())
        assertTrue(device.notifications.isEmpty())
    }

    @Test fun coldTapDeliversOnlyOnceAndPreservesTrackAcrossRestart() {
        val device = Device()
        device.enable()
        val token = device.deliver(video)
        assertEquals(token, UUID.fromString(token).toString())
        assertEquals(mapOf(token to true), device.notifications)
        assertEquals(1, device.grants.single().ends)
        device.inBackground = false
        val launched = TaskHost(device)
        val opened = mutableListOf<TaskTarget>()
        launched.handleTap(token)
        launched.handleTap("unregistered")
        launched.observeTap { opened.add(it) }
        device.authorizations.removeFirst()(true)
        launched.handleTap(token)
        assertEquals(listOf(video), opened)
        assertTrue(device.notifications.isEmpty())
        val reopened = TaskHost(device)
        reopened.observeTap { fail() }
        reopened.handleTap(token)
        assertTrue(device.authorizations.isEmpty())
    }

    @Test fun deletingOnlyOneVideoChatKeepsTheOverviewAndOtherLanguageAlerts() {
        val device = Device()
        device.enable()
        val english = TaskTarget(TaskKind.VIDEO_CHAT, "part", "en")
        val removed = device.deliver(english)
        val chinese = device.deliver(english.copy(track = "zh"))
        val summary = device.deliver(english.copy(kind = TaskKind.OVERVIEW))
        device.inBackground = false
        val pending = device.host.beginTask { fail() }
        device.inBackground = true
        pending.finish(TaskOutcome.DONE, english)
        device.host.forgetVideoChat("part", "en")
        device.authorizations.removeFirst()(true)
        assertTrue(device.posts.isEmpty())
        assertFalse(removed in device.notifications)
        assertEquals(setOf(chinese, summary), device.notifications.keys)
    }

    @Test fun deletingVideoRevokesEveryTrackButRetainsAnUnrelatedFailedConversation() {
        val device = Device()
        device.enable()
        val original = device.deliver(video)
        val summary = device.deliver(video.copy(kind = TaskKind.OVERVIEW, track = "en"))
        val other = device.deliver(general, TaskOutcome.FAILED)
        device.host.forgetTask(video.id)
        assertEquals(mapOf(other to false), device.notifications)
        val launched = TaskHost(device)
        val opened = mutableListOf<TaskTarget>()
        launched.observeTap { opened.add(it) }
        launched.handleTap(original)
        launched.handleTap(summary)
        launched.handleTap(other)
        device.authorizations.removeFirst()(true)
        assertEquals(listOf(general), opened)
        assertTrue(device.authorizations.isEmpty())
    }

    @Test fun systemPermissionRevocationDiscardsPendingTapAndStoredTargets() {
        val device = Device()
        device.enable()
        val token = device.deliver(general)
        val launched = TaskHost(device)
        launched.handleTap(token)
        launched.observeTap { fail() }
        device.authorizations.removeFirst()(false)
        assertNull(device.alertRecords)
        assertTrue(device.notifications.isEmpty())
        launched.readAlerts { assertFalse(it) }
        assertEquals(listOf(true, false, false), device.requests)
    }

    @Test fun expiredTicketsAreRemovedBeforeRouting() {
        val device = Device()
        device.enable()
        val token = device.deliver(video.copy(kind = TaskKind.TRANSCRIPTION, track = null))
        device.nowSeconds += 8 * 24 * 60 * 60
        val launched = TaskHost(device)
        launched.observeTap { fail() }
        launched.handleTap(token)
        assertTrue(device.authorizations.isEmpty())
        assertTrue(device.notifications.isEmpty())
    }

    @Test fun disableWinsAgainstBothLateAuthorizationAndLateDelivery() {
        val device = Device()
        device.host.setAlerts(true) { assertFalse(it) }
        device.host.setAlerts(false) { assertFalse(it) }
        device.authorizations.removeFirst()(true)
        assertNull(device.alertRecords)
        device.enable()
        val lease = device.host.beginTask { fail() }
        device.inBackground = true
        lease.finish(TaskOutcome.DONE, video)
        device.authorizations.removeFirst()(true)
        device.host.setAlerts(false) { assertFalse(it) }
        device.posts.removeFirst()(true)
        assertTrue(device.notifications.isEmpty())
        assertNull(device.alertRecords)
        assertEquals(1, device.grants.single().ends)
    }

    @Test fun expiryWhileSubmittingANoticeWithdrawsItWithoutStoppingAnAlreadyCompletedJob() {
        val device = Device()
        device.enable()
        val lease = device.host.beginTask { fail() }
        device.inBackground = true
        lease.finish(TaskOutcome.DONE, video)
        device.authorizations.removeFirst()(true)
        device.grants.single().expire()
        device.posts.removeFirst()(true)
        assertEquals(1, device.grants.single().ends)
        assertTrue(device.notifications.isEmpty())
    }

    @Test fun aRejectedPostCannotLeaveATargetForANewLaunch() {
        val device = Device()
        device.enable()
        val previous = device.alertRecords
        val lease = device.host.beginTask { fail() }
        device.inBackground = true
        lease.finish(TaskOutcome.FAILED, general)
        device.authorizations.removeFirst()(true)
        device.posts.removeFirst()(false)
        assertEquals(previous, device.alertRecords)
        assertEquals(1, device.grants.single().ends)
        assertTrue(device.notifications.isEmpty())
    }

    @Test fun deletionDuringGenerationAndForegroundReturnDuringPermissionCheckStopDelivery() {
        val device = Device()
        device.enable()
        val deleted = device.host.beginTask { fail() }
        val other = device.host.beginTask { fail() }
        device.host.forgetTask(video.id)
        device.inBackground = true
        deleted.finish(TaskOutcome.DONE, video)
        other.finish(TaskOutcome.DONE, general)
        device.authorizations.removeFirst()(true)
        device.inBackground = false
        device.authorizations.removeFirst()(true)
        assertTrue(device.posts.isEmpty())
        assertEquals(1, device.grants.first().ends)
        assertEquals(1, device.grants.last().ends)
    }
}
