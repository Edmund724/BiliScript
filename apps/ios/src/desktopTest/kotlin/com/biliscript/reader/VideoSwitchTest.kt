package com.biliscript.reader

import androidx.compose.runtime.*
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import com.biliscript.mobile.chat.OverviewFrame
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.settings.VideoOpenMode
import java.io.IOException
import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class VideoSwitchTest {
    private class ReaderWindow(
        val host: DesktopSession, clip: Video, val scope: CoroutineScope,
        val release: CompletableDeferred<Unit>, val nextReply: CompletableDeferred<Unit>
    ) {
        val switch = VideoSwitch()
        val drafts = ReaderDrafts()
        val page = ReaderSessionState(clip, null, scope + SupervisorJob(scope.coroutineContext.job), drafts)
        val chat = ChatState(host.reader, page.scope, clip.tracks.first(), null, System::currentTimeMillis)
        var opened: Video? = null
        var failure: String? = null
        var current = true

        init {
            page.chats[chat.track.code] = chat
            chat.ask("原来的视频", 0)
            chat.draft = "留在原视频的草稿"
        }

        private fun leave() {
            drafts.leave(page)
            host.reader.stop()
            page.scope.cancel()
        }

        fun open(
            destination: VideoOpenMode = VideoOpenMode.READER, prepare: suspend () -> Video?
        ) = scope.launch {
            try {
                switch.open(page, destination, { current }, prepare) {
                    if (it == null || destination == VideoOpenMode.READER) leave()
                    opened = it
                }
            } catch (e: IOException) {
                failure = e.message
            }
        }

        fun queue() {
            chat.draft = "排在后面"
            chat.followUps().submit(false)
            chat.draft = "新草稿"
        }
    }

    private fun reading(test: ComposeUiTest.(ReaderWindow) -> Unit) {
        val paused = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        val nextReply = CompletableDeferred<Unit>()
        val reads = mutableMapOf<Int, Int>()
        DesktopSession { reply ->
            val count = 1 + (reads[reply] ?: 0)
            reads[reply] = count
            if (count == 3) {
                if (reply == 1) {
                    paused.complete(Unit)
                    release.await()
                } else {
                    nextReply.complete(Unit)
                    awaitCancellation()
                }
            }
        }.use { host ->
            val clip = runBlocking { host.reader.open() }
            runDesktopComposeUiTest(width = 430, height = 900) {
                lateinit var reader: ReaderWindow
                setContent {
                    val scope = rememberCoroutineScope()
                    reader = remember { ReaderWindow(host, clip, scope, release, nextReply) }
                    SampleTheme { reader.switch.Dialog() }
                }
                waitUntil(timeoutMillis = 15_000) { paused.isCompleted }
                try {
                    test(reader)
                } finally {
                    host.reader.stop()
                }
            }
        }
    }

    @Test fun failedReadLeavesThePreviousReplyAndDraftRunning() = reading { reader ->
        val request = runOnIdle { reader.open { throw IOException("无法读取视频") } }
        waitUntil(timeoutMillis = 15_000) { request.isCompleted }
        assertEquals("无法读取视频", reader.failure)
        assertTrue(reader.page.scope.isActive)
        assertTrue(reader.chat.busy)
        assertEquals("留在原视频的草稿", reader.chat.draft)
        assertNull(reader.opened)
    }

    @Test fun cancellingTheReadOrDecliningKeepsThePreviousTaskAndQueue() = reading { reader ->
        val waiting = runOnIdle {
            reader.queue()
            reader.open { awaitCancellation() }
        }
        runOnIdle { waiting.cancel() }
        val request = runOnIdle { reader.open { reader.page.video.copy(clipKey = "other") } }
        onNodeWithText("取消").performClick()
        waitUntil(timeoutMillis = 15_000) { request.isCompleted }
        assertNull(reader.opened)
        assertTrue(reader.chat.busy)
        assertTrue(reader.chat.queue.hasItems)
        assertEquals("新草稿", reader.chat.draft)
    }

    @Test fun explicitSwitchWaitsForStopAndRetainsDraftAndQueuedMessage() = reading { reader ->
        val target = reader.page.video.copy(clipKey = "other")
        val request = runOnIdle {
            reader.queue()
            reader.open { target }
        }
        onNodeWithText("停止并切换").performClick()
        waitUntil(timeoutMillis = 15_000) { request.isCompleted }
        assertSame(target, reader.opened)
        assertTrue(reader.chat.turns.single().stopped)
        assertTrue(reader.host.replay.idle)
        val restored = ChatState(reader.host.reader, reader.scope, reader.chat.track, null, System::currentTimeMillis)
        reader.drafts.restore(reader.page.video.clipKey, restored)
        assertTrue(restored.queue.hasItems)
        assertEquals("新草稿", restored.draft)
        assertFalse(restored.busy)
    }

    @Test fun confirmationForThePreviousReplyCannotStopTheNextQueuedReply() = reading { reader ->
        val request = runOnIdle {
            reader.queue()
            reader.open { reader.page.video.copy(clipKey = "other") }
        }
        onNodeWithText("停止并切换").assertIsDisplayed()
        reader.release.complete(Unit)
        waitUntil(timeoutMillis = 15_000) { reader.nextReply.isCompleted }
        onNodeWithText("停止并切换").performClick()
        waitUntil(timeoutMillis = 15_000) { request.isCompleted }
        assertNull(reader.opened)
        assertEquals("排在后面", reader.chat.turns.last().question)
        assertTrue(reader.chat.busy)
        assertEquals("新草稿", reader.chat.draft)
    }

    @Test fun staleConfirmationCannotStopOrReplaceADifferentSession() = reading { reader ->
        val request = runOnIdle { reader.open { null } }
        onNodeWithText("目标视频暂无可用字幕。", substring = true).assertIsDisplayed()
        runOnIdle { reader.current = false }
        onNodeWithText("停止并切换").performClick()
        waitUntil(timeoutMillis = 15_000) { request.isCompleted }
        assertTrue(reader.page.scope.isActive)
        assertTrue(reader.chat.busy)
    }

    @Test fun sharingAnotherVideoDoesNotStopOrReplaceTheReader() = reading { reader ->
        val target = reader.page.video.copy(clipKey = "other")
        val request = runOnIdle { reader.open(VideoOpenMode.SHARE) { target } }
        waitUntil(timeoutMillis = 15_000) { request.isCompleted }
        assertSame(target, reader.opened)
        assertTrue(reader.page.scope.isActive)
        assertTrue(reader.chat.busy)
        onNodeWithText("停止并切换").assertDoesNotExist()
    }

    @Test fun generatingWithoutAssignedOperationAbortsSwitchWithoutDialog() {
        DesktopSession { yield() }.use { host ->
            val clip = runBlocking { host.reader.open() }
            val target = clip.copy(clipKey = "other")
            runDesktopComposeUiTest(width = 430, height = 900) {
                val switch = VideoSwitch()
                lateinit var page: ReaderSessionState
                lateinit var chat: ChatState
                var opened: Video? = null
                var switchReturned = false
                var checkedDuringStart = false
                setContent {
                    val scope = rememberCoroutineScope()
                    val probeReader = remember(host) {
                        object : Reader by host.reader {
                            override suspend fun summarize(
                                track: Transcript, forceRefresh: Boolean, deep: Boolean, emit: (OverviewFrame) -> Unit
                            ): Overview? {
                                assertTrue(chat.generating)
                                val active = page.activeSessionTask()
                                assertTrue(active != null && active.identity == null)
                                checkedDuringStart = true
                                switch.open(page, VideoOpenMode.READER, { true }, { target }) { opened = it }
                                switchReturned = true
                                return null
                            }
                        }
                    }
                    page = remember {
                        ReaderSessionState(clip, null, scope + SupervisorJob(scope.coroutineContext.job))
                    }
                    chat = remember(page) {
                        ChatState(probeReader, page.scope, clip.tracks.first(), null, System::currentTimeMillis).also {
                            page.chats[it.track.code] = it
                        }
                    }
                    SampleTheme { switch.Dialog() }
                }
                runOnIdle { chat.summarize() }
                waitUntil(timeoutMillis = 15_000) { checkedDuringStart && switchReturned && !chat.generating }
                assertNull(opened)
                assertFalse(switch.confirming)
                onNodeWithText("停止并切换").assertDoesNotExist()
            }
        }
    }
}
