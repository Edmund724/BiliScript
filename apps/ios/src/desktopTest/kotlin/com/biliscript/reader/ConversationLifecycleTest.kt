package com.biliscript.reader

import androidx.compose.runtime.*
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import com.biliscript.mobile.reader.ConversationSession
import com.biliscript.mobile.reader.VideoConversation
import com.biliscript.mobile.reader.VideoConversationArchive
import com.biliscript.mobile.sample.SampleTheme
import java.util.concurrent.Executors
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class ConversationLifecycleTest {
    private val shelf = object : VideoConversationArchive {
        private val records = mutableMapOf<Pair<String, String>, String>()
        override fun visit(clip: String, title: String, author: String, url: String, coverUrl: String) = null
        override fun select(clip: String, track: String, seconds: Double) = Unit
        override fun read(clip: String, track: String) = records[clip to track]
        override fun readOverview(clip: String, track: String, revision: String) = null
        override fun cacheOverview(clip: String, track: String, revision: String, data: String) = true
        override fun save(clip: String, track: String, data: String, preview: String, conversationChanged: Boolean): Boolean {
            records[clip to track] = data
            return true
        }
        override fun listVideoConversations() = records.keys.map { (clip, track) ->
            VideoConversation(clip, track, "提问", 1.0, 2)
        }
        override fun deleteVideoConversation(clip: String, track: String) = records.remove(clip to track) != null
    }

    private suspend fun stopAndRetry(chat: ConversationState, panel: @Composable () -> Unit) {
        val job = checkNotNull(chat.reply)
        val frame = checkNotNull(chat.frames.first { !it?.partialText.isNullOrEmpty() })
        chat.draft = "尚未发送的追问"
        chat.followUps().submit(false)
        chat.draft = "留在原会话"
        runDesktopComposeUiTest(width = 390, height = 844) {
            var shown by mutableStateOf(true)
            setContent { SampleTheme { if (shown) panel() } }
            onNodeWithTag("question").assertTextContains("留在原会话")
            runOnIdle { shown = false }
            onNodeWithTag("reader_chat_panel").assertDoesNotExist()
            runOnIdle { shown = true }
            onNodeWithTag("question").assertTextContains("留在原会话")
            onNodeWithTag("chat_follow_ups").assertIsDisplayed()
        }
        val resumed = checkNotNull(chat.frames.value)
        println("切页前 requestId=${frame.requestId}，切页后 requestId=${resumed.requestId}")
        assertSame(job, chat.reply)
        assertEquals(frame.requestId, resumed.requestId)
        chat.stop()
        chat.awaitReply()
        assertTrue(chat.turns.single().stopped)
        assertTrue(chat.followUps().items.single().paused)
        chat.resend(0)
        assertNotSame(job, chat.reply)
        chat.awaitReply()
        assertFalse(chat.turns.single().stopped)
        assertTrue(chat.turns.single().answer.isNotEmpty())
        assertEquals("留在原会话", chat.draft)
        assertEquals("尚未发送的追问", chat.followUps().items.single().draft.text)
    }

    private suspend fun deliverLateActions(chat: ConversationState) {
        val oldCount = chat.turns.size
        chat.followUps().resume()
        chat.awaitReply()
        chat.resend(0)
        chat.awaitReply()
        assertEquals(oldCount, chat.turns.size)
    }

    @Test fun synchronousHandoffKeepsTheNextReplyCancellable() = runBlocking {
        withTimeout(30_000) {
            val stop = CompletableDeferred<Unit>()
            val session = ConversationSession(this, { stop.complete(Unit) }, {})
            session.launchReply {
                session.launchReply { stop.await() }
            }
            assertTrue(checkNotNull(session.reply).isActive)
            session.stop()
            session.awaitReply()
            assertTrue(stop.isCompleted)
        }
    }

    @Test fun failedVideoDeletionLeavesTheExistingConversationUsable() = runBlocking {
        DesktopSession { yield() }.use { host ->
            val video = host.reader.open()
            val track = video.tracks.first()
            val reading = ReadingState(shelf, video)
            val page = ReaderSessionState(video, reading, this)
            val chat = ChatState(host.reader, this, track, reading.notes(track)) { 0L }
            page.chats[track.code] = chat
            chat.ask("原问题", 0)
            chat.awaitReply()
            val unavailable = object : VideoConversationArchive by shelf {
                override fun deleteVideoConversation(clip: String, track: String) = false
            }
            val thread = shelf.listVideoConversations().single()
            assertFalse(thread.deleteFrom(unavailable, page, ReaderDrafts()))
            assertSame(chat, page.chats[track.code])
            chat.resend(0, "修改后的问题")
            chat.awaitReply()
            assertEquals("修改后的问题", ReadingState(shelf, video).notes(track).history.single().question)
        }
    }

    @Test fun clearingOnePartLeavesTheSameTrackOnAnotherPartUntouched() = runBlocking {
        DesktopSession { yield() }.use { host ->
            val first = host.reader.open()
            val second = first.copy(clipKey = first.clipKey + "-other", pageIndex = 2)
            val track = first.tracks.first()
            val drafts = ReaderDrafts()
            fun open(video: Video): ReaderSessionState {
                val page = ReaderSessionState(video, null, this, drafts)
                val chat = ChatState(host.reader, this, track, null) { 0L }
                drafts.restore(video.clipKey, chat)
                page.chats[track.code] = chat
                return page
            }
            val original = open(first)
            original.chats.getValue(track.code).draft = "第一集"
            drafts.leave(original)
            val next = open(second)
            assertEquals("", next.chats.getValue(track.code).draft)
            next.chats.getValue(track.code).draft = "第二集"
            drafts.leave(next)
            drafts.forget(second.clipKey)
            assertEquals("第一集", open(first).chats.getValue(track.code).draft)
            assertEquals("", open(second).chats.getValue(track.code).draft)
        }
    }

    @Test fun unsentTopicSurvivesLeavingTheVideoAndDoesNotReplaceTheOriginalDraft() = runBlocking {
        DesktopSession { yield() }.use { host ->
            val video = host.reader.open()
            val track = video.tracks.first()
            val drafts = ReaderDrafts()
            val reading = ReadingState(shelf, video)
            reading.notes(track).save(TurnHistory(Turn("原话题", answer = "回答")))
            val page = ReaderSessionState(video, reading, this, drafts)
            val original = page.chat(host.reader) { 0L }
            original.draft = "原话题的追问"
            page.newConversation()
            val fresh = checkNotNull(page.pendingVisit?.topic)
            page.selectTopic(fresh)
            page.chat(host.reader) { 0L }.draft = "新话题的首问"
            page.selectTopic(original.topic)
            drafts.leave(page)
            val returned = ReaderSessionState(video, ReadingState(shelf, video), this, drafts)
            assertEquals("原话题的追问", returned.chat(host.reader) { 0L }.draft)
            returned.newConversation()
            val requested = checkNotNull(returned.pendingVisit?.topic)
            assertEquals(fresh, requested)
            returned.selectTopic(requested)
            assertEquals("新话题的首问", returned.chat(host.reader) { 0L }.draft)
        }
    }

    @Test fun newCommandCanSendAnotherTopicOnTheSameTrackWhileTheFirstStreams() {
        DesktopSession(pauseAfterFirstEvent()).use { host ->
            val video = runBlocking { host.reader.open() }
            val track = video.tracks.first()
            val reading = ReadingState(shelf, video)
            val drafts = ReaderDrafts()
            runDesktopComposeUiTest(width = 390, height = 844) {
                lateinit var page: ReaderSessionState
                setContent {
                    val scope = rememberCoroutineScope()
                    page = remember { ReaderSessionState(video, reading, scope, drafts) }
                    ReaderApp(reader = host.reader, copy = {}, retained = page)
                }
                onNodeWithTag("chat-tab").performClick()
                val first = runOnIdle {
                    reading.notes(track).toggle(listOf(0))
                    page.chat(host.reader) { 0L }.also { it.ask("AI", 0) }
                }
                waitUntil(timeoutMillis = 15_000) { first.turns.single().answer.isNotBlank() }
                onNodeWithTag("question").performTextInput("/new")
                onNodeWithTag("send").performClick()
                waitUntil(timeoutMillis = 15_000) { page.activeTopic != first.topic }
                val second = runOnIdle { page.chat(host.reader) { 0L } }
                assertSame(track, second.track)
                assertSame(first.translation, second.translation)
                assertTrue(second.turns.isEmpty())
                assertTrue(first.busy)
                onNodeWithTag("question").performTextInput("幻觉")
                onNodeWithTag("send").performClick()
                waitUntil(timeoutMillis = 15_000) { second.turns.isNotEmpty() && !second.busy }
                assertFalse(second.turns.single().stopped)
                assertTrue(first.busy)
                onNodeWithTag("question").performTextInput("第二个话题的草稿")
                runOnIdle {
                    assertEquals(setOf(first.topic.id, second.topic.id), page.liveConversations().map { it.id }.toSet())
                    page.visit(first.topic.visit())
                }
                onNodeWithTag("question").assert(!hasText("第二个话题的草稿"))
                runOnIdle {
                    assertSame(first, page.chat(host.reader) { 0L })
                    first.stop()
                }
                waitUntil(timeoutMillis = 15_000) { !first.busy }
                assertTrue(first.turns.single().stopped)
                val target = TaskTarget(TaskKind.VIDEO_CHAT, video.clipKey, second.topic.storageTrack)
                runOnIdle { page.visit(checkNotNull(target.readerVisit())) }
                onNodeWithTag("question").assertTextContains("第二个话题的草稿")
                val stored = ReadingState(shelf, video)
                assertEquals("AI", stored.notes(track).history.single().question)
                assertEquals("幻觉", stored.notes(track, second.topic).history.single().question)
                assertEquals(listOf(track.cues.first().from), stored.notes(track).marks)
                val record = shelf.listVideoConversations().single { it.id == second.topic.id }
                assertTrue(runBlocking { record.deleteFrom(shelf, page, drafts) })
                assertEquals(first.topic.id, page.activeTopic.id)
                assertEquals("AI", reading.notes(track).history.single().question)
                assertEquals(listOf(track.cues.first().from), reading.notes(track).marks)
            }
        }
    }

    @Test fun forgottenVideoTrackRejectsDelayedQueueAndRetryCallbacks() = runBlocking {
        withTimeout(30_000) {
            DesktopSession(pauseAfterFirstEvent()).use { host ->
                val video = host.reader.open()
                val track = video.tracks.first()
                val reading = ReadingState(shelf, video)
                val drafts = ReaderDrafts()
                val page = ReaderSessionState(video, reading, this, drafts)
                val chat = ChatState(host.reader, this, track, reading.notes(track)) { 0L }
                page.chats[track.code] = chat
                chat.ask("AI", 0)
                stopAndRetry(chat) { page.chats.getValue(track.code).Chat(0, video.title, video.duration, null, null) {} }
                assertEquals(chat.turns, ReadingState(shelf, video).notes(track).history)
                val thread = shelf.listVideoConversations().single()
                assertTrue(thread.deleteFrom(shelf, page, drafts))
                deliverLateActions(chat)
                assertTrue(shelf.listVideoConversations().isEmpty())
            }
        }
    }

    private fun withGeneral(
        nextFrame: suspend (Int) -> Unit = pauseAfterFirstEvent(), block: suspend CoroutineScope.(CoreReader) -> Unit
    ) = runBlocking {
        withTimeout(30_000) {
            Executors.newSingleThreadExecutor().asCoroutineDispatcher().use { thread ->
                val source = Replay(::asset, nextFrame = nextFrame)
                val reader = CoreReader(thread, source, ::installPlatform, TestChatArchive())
                try {
                    block(reader)
                } finally {
                    reader.close()
                }
            }
        }
    }

    @Test fun migratedMessageIdsSurviveFollowUpEditAndRetryWithoutChangingAdjacentSegments() = withGeneral({ yield() }) { reader ->
        val old = StoredTurn(Turn("旧问题", answer = "旧回答", segmentId = "lesson", createdAtMs = 1L),
            userId = "lesson-user-1", assistantId = "imported-answer")
        reader.saveGeneral(GENERAL_MAIN_STREAM_ID, TurnHistory(listOf(old)))
        val other = Turn("相邻话题", answer = "保留这一轮", segmentId = "other", createdAtMs = 2L)
        reader.saveGeneral(GENERAL_MAIN_STREAM_ID, TurnHistory(other))
        val chats = GeneralConversations(reader, this) { 0L }
        chats.selectSegment("lesson")
        chats.submit("继续原话题")
        chats.current.awaitReply()
        assertNull(chats.current.error)
        val continued = checkNotNull(reader.loadSegment("lesson"))
        assertEquals(listOf("旧问题", "继续原话题"), continued.map { it.question })
        assertEquals("lesson-user-1", continued.rows.first().userId)
        assertNotEquals("lesson-user-1", continued.rows.last().userId)
        chats.current.resend(0, "修订旧问题")
        chats.current.awaitReply()
        assertNull(chats.current.error)
        chats.current.resend(0)
        chats.current.awaitReply()
        assertNull(chats.current.error)
        val edited = checkNotNull(reader.loadSegment("lesson")).rows.single()
        assertEquals("修订旧问题", edited.turn.question)
        assertEquals("lesson-user-1", edited.userId)
        assertEquals("imported-answer", edited.assistantId)
        chats.delete("lesson")
        assertNull(reader.loadSegment("lesson"))
        assertEquals(other, reader.loadSegment("other")?.single())
    }

    @Test fun mainSegmentsCanFinishInReverseOrderAndReturnToTheOriginalStream() = withGeneral { reader ->
        val sessions = GeneralConversations(reader, this) { 0L }
        sessions.ensureMainStreamLoaded()
        val first = sessions.current
        sessions.submit("第一段")
        first.frames.first { !it?.partialText.isNullOrEmpty() }
        first.draft = "第一段的草稿"
        sessions.newConversation()
        val second = sessions.current
        assertNotEquals(first.entryId, second.entryId)
        sessions.submit("第二段")
        second.awaitReply()
        assertFalse(second.turns.single().stopped)
        assertTrue(first.busy)
        assertEquals(setOf(first.entryId, second.entryId), sessions.entries { "2027-01-01" }.map { it.id }.toSet())
        second.draft = "第二段的草稿"
        sessions.selectSegment(first.entryId)
        assertSame(first, sessions.current)
        assertEquals("第一段的草稿", sessions.current.draft)
        first.stop()
        first.awaitReply()
        assertTrue(first.turns.single().stopped)
        sessions.selectSegment(second.entryId)
        assertEquals("第二段的草稿", sessions.current.draft)
        assertEquals(second.turns, sessions.current.turns)
        val restored = checkNotNull(reader.loadGeneral(GENERAL_MAIN_STREAM_ID))
        assertEquals(setOf(first.entryId, second.entryId), restored.map { it.segmentId }.toSet())
        sessions.delete(first.entryId)
        assertEquals(second.turns, reader.loadGeneral(GENERAL_MAIN_STREAM_ID))
    }

    @Test fun forgottenGeneralConversationRejectsDelayedQueueAndRetryCallbacks() = withGeneral { reader ->
        val sessions = GeneralConversations(reader, this) { 0L }
        val chat = sessions.current
        chat.ask("AI")
        stopAndRetry(chat) { sessions.ChatPanel(onModels = {}, sendAnki = { _, _ -> }) }
        assertEquals(chat.turns, reader.loadGeneral(chat.id))
        sessions.delete(chat.entryId)
        deliverLateActions(chat)
        assertNull(reader.loadGeneral(chat.id))
        assertTrue(sessions.current.turns.isEmpty())
    }

    @Test fun switchingGeneralConversationsIsolatesTheUnsavedDraftAndItsCallbacks() = withGeneral { reader ->
        val sessions = GeneralConversations(reader, this) { 0L }
        val blank = sessions.current
        blank.draft = "未发出的草稿"
        reader.saveGeneral("saved", TurnHistory(Turn("已保存", 0.0, "回答")))
        sessions.open("saved")
        blank.ask("旧页面迟到的发送")
        assertFalse(blank.busy)
        assertEquals("未发出的草稿", blank.draft)
        assertNull(reader.loadGeneral(blank.id))
        sessions.newConversation()
        assertNotSame(blank, sessions.current)
        assertEquals("未发出的草稿", sessions.current.draft)
    }
}
