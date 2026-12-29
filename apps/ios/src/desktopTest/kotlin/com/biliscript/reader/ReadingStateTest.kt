package com.biliscript.reader

import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import com.biliscript.mobile.reader.ReadingArchive
import java.util.concurrent.Executors
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class ReadingStateTest {
    private val saved = mutableMapOf<Pair<String, String>, String>()
    private val cache = mutableMapOf<Triple<String, String, String>, String>()
    private var progress = 0.0
    private var latestConversation: String? = null
    private var savedCover: String? = null
    private val archive = object : ReadingArchive {
        override fun visit(clip: String, title: String, author: String, url: String, coverUrl: String): String {
            savedCover = coverUrl
            return """[{"track":"en","seconds":9.25},{"track":"zh","seconds":0}]"""
        }
        override fun select(clip: String, track: String, seconds: Double) { progress = seconds }
        override fun read(clip: String, track: String) = saved[clip to track]
        override fun readOverview(clip: String, track: String, revision: String) = cache[Triple(clip, track, revision)]
        override fun cacheOverview(clip: String, track: String, revision: String, data: String): Boolean {
            cache[Triple(clip, track, revision)] = data
            return true
        }
        override fun save(clip: String, track: String, data: String, preview: String, conversationChanged: Boolean): Boolean {
            if (conversationChanged) latestConversation = track
            saved[clip to track] = data
            return true
        }
    }
    private val en = Transcript("en", listOf(Cue(0.0, 9.25, "First"), Cue(9.25, 15.0, "Second")))
    private val zh = en.copy(code = "zh")
    private val video = Video("part-1", "标题", "作者", "url", listOf(zh, en), 15.0)

    @Test fun restoringFromTheOfflineShelfDoesNotRequestAnAutomaticSummary() = runBlocking {
        val offline = video.copy(offline = true)
        val reading = ReadingState(archive, offline)
        assertFalse(ReaderSessionState(offline, reading, this).allowAutoOverview)
        assertTrue(ReaderSessionState(video, ReadingState(archive, video), this).allowAutoOverview)
    }

    @Test fun videoConversationKeepsItsSubtitleModeAndCommunityEvidenceOnTheOriginalTrack() = runBlocking {
        DesktopSession { yield() }.use { host ->
            val reader = host.reader
            val clip = reader.open()
            val track = clip.tracks.first()
            reader.chatSettings = reader.chatSettings.copy(summaryIncludeDanmaku = true)
            val notes = ReadingState(archive, clip).notes(track)
            val chat = ChatState(reader, this, track, notes) { 0L }
            chat.ask("请总结整个视频", 0)
            chat.awaitReply()
            assertNull(chat.error)
            val digest = checkNotNull(reader.danmaku(track))
            notes.toggle(listOf(1))
            val record = saved.getValue(clip.clipKey to track.code).asObject()
            assertEquals(JsonPrimitive("full"), record["transcriptMode"])
            assertEquals(digest, record["danmakuDigest"])
        }
        DesktopSession { yield() }.use { host ->
            val reader = host.reader
            val clip = reader.open()
            val track = clip.tracks.first()
            val reading = ReadingState(archive, clip)
            val chat = ChatState(reader, this, track, reading.notes(track)) { 0L }
            assertEquals(1, chat.turns.size)
            assertEquals("full", chat.turns.context.transcriptMode)
            assertEquals(2, chat.turns.context.danmakuDigest?.get("totalRawCount")?.jsonPrimitive?.int)
            assertNull(reading.notes(clip.tracks.last()).history.context.danmakuDigest)
            assertTrue(reading.notes(clip.tracks.last()).history.isEmpty())
            reader.chatSettings = reader.chatSettings.copy(summaryIncludeDanmaku = false)
            chat.ask("接着说说 AI", 1)
            chat.awaitReply()
            assertNull(chat.error)
            assertFalse(host.replay.messages.toString().contains("这个样本提醒核对原始资料"))
            val record = saved.getValue(clip.clipKey to track.code).asObject()
            assertEquals(JsonPrimitive("full"), record["transcriptMode"])
            assertNotNull(record["danmakuDigest"])
        }
    }

    @Test fun videoCompressionRestoresTheSummaryForOneTrackWithoutReplacingTheTranscriptOrRawMessages() = runBlocking {
        DesktopSession { yield() }.use { host ->
            val reader = host.reader
            val clip = reader.open()
            val track = clip.tracks.first()
            val notes = ReadingState(archive, clip).notes(track)
            val original = TurnHistory(
                Turn("开头", 0.0, "原始记录要完整显示。".repeat(120)),
                Turn("追问", 9.25, "第二轮内容"),
                Turn("结尾", 9.25, "第三轮内容")
            )
            notes.save(original)
            val chat = ChatState(reader, this, track, notes) { 0L }
            val tools = chat.compaction {}
            assertTrue(tools.available())
            tools.onCompact()
            chat.awaitReply()
            assertNull(chat.error)
            assertFalse(tools.available())
            notes.toggle(listOf(1))
            val reopened = ReadingState(archive, clip)
            val restored = reopened.notes(track)
            assertEquals(original, restored.history)
            assertNotNull(restored.history.context.summaryAnchor)
            assertEquals(1, restored.marks.size)
            assertNull(reopened.notes(clip.tracks.last()).history.context.summaryAnchor)
            val next = ChatState(reader, this, track, restored) { 0L }
            next.ask("AI", 1)
            next.awaitReply()
            assertNull(next.error)
            assertTrue(host.replay.messages.toString().contains("离线样本的前序讨论已归档。"))
            assertFalse(host.replay.messages.toString().contains("原始记录要完整显示。"))
            next.resend(0, "新的开头")
            next.awaitReply()
            assertNull(next.error)
            val edited = ReadingState(archive, clip).notes(track)
            assertNull(edited.history.context.summaryAnchor)
            assertEquals("新的开头", edited.history.single().question)
        }
    }

    @Test fun trackDraftAndEditedTurnKeepTheirOwnAttachmentsAcrossVideoChanges() = runBlocking {
        DesktopSession { yield() }.use { host ->
            val reader = host.reader
            val clip = reader.open()
            val track = clip.tracks.first()
            val file = reader.readTextAttachment("摘录.txt", "text/plain", "分轨附件".encodeToByteArray(), 0)
            val state = ReadingState(archive, clip)
            val first = ChatState(reader, this, track, state.notes(track)) { 0L }
            first.input = first.input.copy(attachments = listOf(file))
            val drafts = ReaderDrafts()
            val page = ReaderSessionState(clip, state, this, drafts)
            page.chats[track.code] = first
            drafts.leave(page)
            val other = ChatState(reader, this, clip.tracks.last(), null) { 0L }
            drafts.restore(clip.clipKey, other)
            assertTrue(other.input.attachments.isEmpty())
            val chat = ChatState(reader, this, track, state.notes(track)) { 0L }
            drafts.restore(clip.clipKey, chat)
            assertEquals(listOf(file), chat.input.attachments)
            chat.ask("AI", 1)
            chat.awaitReply()
            assertFalse(host.replay.messages.toString().contains("分轨附件"))
            assertEquals(listOf(file), chat.input.attachments)
            chat.ask("", 2, fromComposer = true)
            chat.awaitReply()
            assertNull(chat.error)
            assertTrue(host.replay.messages.toString().contains("分轨附件"))
            assertFalse(chat.input.hasPayload)
            val retry = ChatState(reader, this, track, ReadingState(archive, clip).notes(track)) { 0L }
            assertEquals(listOf(file), retry.turns.last().attachments)
            retry.resend(1, "")
            retry.awaitReply()
            assertEquals("请结合视频内容分析我附加的文件或图片。", retry.turns.last().question)
            assertEquals(track.cues[2].from, retry.turns.last().seconds, 0.0)
            assertTrue(host.replay.messages.toString().contains("分轨附件"))
        }
    }

    @OptIn(ExperimentalTestApi::class)
    @Test fun reopenConversationAfterRemovingTheModel() {
        ReadingState(archive, video).notes(en).save(TurnHistory(Turn("已有追问", 9.25, "已有回答")))
        val restored = ReadingState(archive, video, requestedTrack = "en")
        DesktopSession {}.use { host ->
            host.replay.model = null
            var settings = false
            runDesktopComposeUiTest(width = 390, height = 844) {
                setContent {
                    ReaderApp(host.reader, prepared = video, reading = restored, copy = {},
                        onModels = { settings = true })
                }
                onNodeWithTag("chat-tab").assertIsSelected()
                onNodeWithTag("answer-0").assertTextContains("已有回答", substring = true)
                onNodeWithTag("send").assertDoesNotExist()
                onNodeWithTag("setup-chat").performClick()
                assertTrue(settings)
                onNodeWithTag("reader-tab").performClick()
                onNodeWithTag("subtitle_cue_body_1").assertTextContains("Second", substring = true)
                assertEquals(9.25, progress, 0.0)
            }
        }
    }

    @Test fun automaticOverviewRunsOncePerClipOnlyWhenEnabledAndUncached() = runBlocking {
        DesktopSession { yield() }.use { host ->
            val reader = host.reader
            val clip = reader.open()
            val track = clip.tracks.first()
            val drafts = ReaderDrafts()
            val initial = reader.chatSettings
            assertTrue(initial.autoGenerateOverview)
            assertFalse(initial.summaryIncludeDanmaku)
            assertFalse(initial.summaryIncludeComments)
            reader.chatSettings = initial.copy(autoGenerateOverview = false)
            val disabled = ChatState(reader, this, track, null) { 0L }
            drafts.startOverview(clip.clipKey, disabled)
            assertFalse(disabled.summarizing)
            assertNull(disabled.overview)

            reader.chatSettings = initial
            val first = coroutineScope {
                ChatState(reader, this, track, ReadingState(archive, clip).notes(track)) { 0L }.also {
                    drafts.startOverview(clip.clipKey, it)
                }
            }
            assertNull(first.summaryError)
            assertTrue(checkNotNull(first.overview).questions.isNotEmpty())
            val otherTrack = ChatState(reader, this, clip.tracks.last(), null) { 0L }
            drafts.startOverview(clip.clipKey, otherTrack)
            assertFalse(otherTrack.summarizing)

            val reopened = ChatState(reader, this, track, ReadingState(archive, clip).notes(track)) { 0L }
            ReaderDrafts().startOverview(clip.clipKey, reopened)
            assertFalse(reopened.summarizing)
            assertEquals(first.overview?.summary, reopened.overview?.summary)
        }
    }

    private var calls = 0
    private var nextRequest: JsonArray? = null

    private fun respond(url: String, body: ByteArray?): String? {
        if (url != "https://service.test/v1/chat/completions") return null
        val request = checkNotNull(body).decodeToString().asObject()
        if (++calls == 1) {
            check(request.getValue("tools").jsonArray.any {
                it.jsonObject.getValue("function").jsonObject.string("name") == "read_transcript_range"
            })
            return """
                data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"range-1","type":"function","function":{"name":"read_transcript_range","arguments":"{\"from\":0,\"to\":7}"}}]},"finish_reason":"tool_calls"}]}

                data: [DONE]
            """.trimIndent() + "\n\n"
        }
        val messages = request.getValue("messages").jsonArray
        val result = messages.last().jsonObject
        if (calls == 2) check(result.string("role") == "tool" && result.string("content").isNotBlank())
        if (calls == 3) nextRequest = messages
        return """
            data: {"choices":[{"index":0,"delta":{"reasoning_content":"离线思考"},"finish_reason":null}]}

            data: {"choices":[{"index":0,"delta":{"content":"依据原文"},"finish_reason":null}]}

            data: {"choices":[{"index":0,"delta":{"content":"完整回答\n<bs-questions>[\"为什么？\",\"如何验证？\"]"},"finish_reason":"stop"}]}

            data: [DONE]
        """.trimIndent() + "\n\n"
    }

    @OptIn(ExperimentalTestApi::class)
    @Test fun readTranscriptAndRestoreFinalFrame() {
        val replay = Replay(::asset, ::respond) { yield() }
        replay.model = ChatModel("https://service.test/v1", "fixture-model", "test-only-credential")
        Executors.newSingleThreadExecutor().asCoroutineDispatcher().use { dispatcher ->
            val reader = CoreReader(dispatcher, replay, ::installPlatform)
            try {
                val clip = runBlocking { reader.open() }
                val reading = ReadingState(archive, clip, requestedTrack = "zh")
                assertEquals("https://i0.hdslb.com/bfs/archive/offline-sample.jpg", savedCover)
                runDesktopComposeUiTest(width = 390, height = 844) {
                    setContent { ReaderApp(reader, prepared = clip, reading = reading, copy = {}) }
                    onNodeWithTag("example").performClick()
                    waitUntil(timeoutMillis = 15000) {
                        onAllNodesWithTag("answer-0").fetchSemanticsNodes().isNotEmpty()
                    }
                    onNodeWithTag("answer-0").assertTextContains("依据原文完整回答", substring = true)
                    onNodeWithTag("chat_thought_chain_toggle").performClick()
                    onNodeWithText("离线思考", substring = true).assertExists()
                }
                val turn = ReadingState(archive, clip).notes(clip.tracks.first()).history.single()
                assertFalse(turn.stopped)
                assertEquals("依据原文完整回答\n", turn.answer)
                assertEquals(listOf("为什么？", "如何验证？"), turn.suggestions)
                assertEquals("离线思考", turn.thinking)
                assertEquals("read_transcript_range", turn.toolSteps.single().name)
                assertEquals("done", turn.toolSteps.single().status)
                assertNotNull(turn.processElapsedMs)
                assertEquals(2, calls)
                val track = clip.tracks.first()
                val record = saved.getValue(clip.clipKey to track.code)
                assertFalse("test-only-credential" in record)
                assertFalse("https://service.test" in record)
                assertFalse("Authorization" in record)
                runBlocking {
                    val reopened = ChatState(reader, this, track, ReadingState(archive, clip).notes(track)) { 10L }
                    reopened.ask("继续说明", 0)
                    reopened.awaitReply()
                    assertNull(reopened.error)
                }
                val messages = checkNotNull(nextRequest).map { it.jsonObject }
                val result = messages.single { it.string("role") == "tool" }
                assertEquals("range-1", result.string("tool_call_id"))
                assertTrue(result.string("content").isNotBlank())
                assertEquals("继续说明", messages.last().string("content"))
            } finally {
                runBlocking { reader.close() }
            }
        }
    }

    @Test fun restoreByTimeAndSeparateTracksAndParts() {
        val first = ReadingState(archive, video)
        assertEquals("en", first.preferred)
        assertEquals(1, first.selected(en))
        assertEquals(0, first.selected(zh))
        val turns = TurnHistory(Turn("追问", 9.25, "回答"), Turn("停止", 0.0, "片段", stopped = true))
        first.notes(en).save(turns)
        first.notes(en).toggle(listOf(en.cues.lastIndex))
        val reopened = ReadingState(archive, video, "zh")
        assertEquals("zh", reopened.preferred)
        assertEquals(turns, reopened.notes(en).history)
        assertEquals(listOf(9.25), reopened.notes(en).marks)
        assertTrue(reopened.notes(zh).history.isEmpty())
        assertTrue(ReadingState(archive, video.copy(clipKey = "part-2")).notes(en).history.isEmpty())
    }

    @Test fun batchHighlightUsesOriginalTimesAndKeepsUnmatchedMarks() {
        val first = ReadingState(archive, video).notes(en)
        first.toggle(listOf(1))
        first.toggle(listOf(0, 1))
        val shorter = en.copy(cues = en.cues.take(1))
        val reopened = ReadingState(archive, video).notes(shorter)
        assertEquals(setOf(0), reopened.marked.keys)
        reopened.toggle(listOf(0))
        val restored = ReadingState(archive, video).notes(en)
        assertEquals(setOf(1), restored.marked.keys)
        assertEquals(listOf(9.25), restored.marks)
        assertNull(latestConversation)
    }

    @Test fun overviewRestoresOnlyOnItsTrackWithoutMovingTheConversation() {
        val reading = ReadingState(archive, video)
        reading.notes(zh).save(TurnHistory(Turn("问题", 0.0)))
        val result = Overview("""{"summary":"摘要","chapters":[{"from":9.25,"title":"标题","summary":"说明"}],"questions":["问题？"]}""".asObject())
        reading.notes(en).saveOverview(result)
        reading.notes(en).toggle(listOf(0))
        assertEquals("zh", latestConversation)
        val restored = ReadingState(archive, video)
        assertEquals(result.analysis, restored.notes(en).overview?.analysis)
        assertNull(restored.notes(zh).overview)
        assertNull(ReadingState(archive, video).notes(en.copy(cues = en.cues.take(1))).overview)
        cache.clear()
        assertEquals(listOf(0.0), ReadingState(archive, video).notes(en).marks)
        assertNull(ReadingState(archive, video.copy(clipKey = "part-2")).notes(en).overview)
    }

    @Test fun incompleteRefreshKeepsCompleteOverviewAndCache() = runBlocking {
        val complete = Overview("""{"summary":"完整","chapters":[{"from":0,"title":"开始","summary":"说明"}]}""".asObject())
        ReadingState(archive, video).notes(en).saveOverview(complete)
        DesktopSession {}.use { host ->
            val chat = ChatState(host.reader, this, en, ReadingState(archive, video).notes(en)) { 0L }
            chat.updateOverview(Overview("""{"summary":"","summaryFailed":true,"chapters":[]}""".asObject()))
            assertEquals(complete.analysis, chat.overview?.analysis)
            assertEquals(complete.analysis, ReadingState(archive, video).notes(en).overview?.analysis)
            assertNotNull(chat.summaryError)
        }
    }

    @Test fun chapterUsesFirstStartInTheSameSecondWithoutChangingResumePosition() {
        assertEquals(1, en.chapterIndex(9.0))
        assertEquals(0, en.indexAt(9.0))
        assertEquals(0, en.chapterIndex(5.0))
        assertEquals(1, en.chapterIndex(20.0))
        val reading = ReadingState(archive, video)
        reading.select(en, en.chapterIndex(9.0))
        assertEquals(9.25, progress, 0.0)
    }

    @Test fun overlappingChaptersKeepTheirOwnEndTime() {
        val first = Overview("""{"summary":"摘要","chapters":[
            {"from":9,"to":12,"title":"前章","summary":"甲"},
            {"from":9,"to":15,"title":"后章","summary":"乙"}
        ]}""".asObject()).chapters.first()
        ReadingState(archive, video).select(en, en.chapterIndex(first))
        assertEquals(9.25, progress, 0.0)
    }

    @Test fun onlyFinalChapterCanExtendAnEmptyRangeToTheEndOfTheSecond() {
        val result = Overview("""{"summary":"摘要","chapters":[
            {"from":9,"to":9,"title":"前章","summary":"甲"},
            {"from":9,"to":9,"title":"片尾","summary":"乙"}
        ]}""".asObject())
        val reading = ReadingState(archive, video)
        val (first, last) = result.chapters
        reading.select(en, en.chapterIndex(first))
        assertEquals(0.0, progress, 0.0)
        reading.select(en, en.chapterIndex(last))
        assertEquals(9.25, progress, 0.0)
        assertEquals(0, en.chapterIndex(8.0, 9.0))
    }

    @Test fun chapterInGapUsesClosestCueWithoutSkippingIntoNextChapter() {
        val track = en.copy(cues = listOf(Cue(54.0, 59.0, "前"), Cue(120.0, 124.0, "后")))
        assertEquals(0, track.chapterIndex(60.0, 150.0))
        assertEquals(1, track.chapterIndex(115.0, 150.0))
        assertEquals(0, track.chapterIndex(115.0, 120.0))
        val reading = ReadingState(archive, video)
        reading.select(track, track.chapterIndex(60.0, 100.0))
        assertEquals(54.0, progress, 0.0)
    }

    @Test fun missingCueDoesNotMoveProgressOrEarlierTurns() {
        val turns = TurnHistory(Turn("追问", 9.25, stopped = true))
        ReadingState(archive, video).notes(en).save(turns)
        val shorter = en.copy(cues = en.cues.take(1))
        val reading = ReadingState(archive, video)
        reading.activate(shorter)
        assertEquals(0, reading.selected(shorter))
        assertEquals(9.25, progress, 0.0)
        reading.notes(shorter).toggle(listOf(0))
        val restored = ReadingState(archive, video).notes(en).history
        assertEquals(turns, restored)
        assertEquals(1, en.indexAt(restored.first().seconds))
        reading.select(shorter, 0)
        assertEquals(0.0, progress, 0.0)
    }

    @Test fun repeatedQuestionMovesConversationButMarkDoesNot() {
        val reading = ReadingState(archive, video)
        val turn = Turn("同一个问题", 0.0)
        reading.notes(en).save(TurnHistory(turn))
        reading.notes(zh).save(TurnHistory(turn))
        reading.notes(en).toggle(listOf(0))
        assertEquals("zh", latestConversation)
        reading.notes(en).save(TurnHistory(turn, turn))
        assertEquals("en", latestConversation)
    }

    @Test fun unreadableNotesArePreserved() {
        val key = video.clipKey to en.code
        saved[key] = "broken"
        val notes = ReadingState(archive, video).notes(en)
        assertTrue(notes.failed)
        notes.toggle(listOf(0))
        notes.save(TurnHistory(Turn("新提问", 0.0)))
        assertEquals("broken", saved[key])
    }
}
