package com.biliscript.reader

import com.biliscript.mobile.chat.ChatQuoteAttachment
import com.biliscript.mobile.chat.ChatTextAttachment
import com.biliscript.mobile.reader.VideoConversation
import com.biliscript.mobile.reader.VideoConversationArchive
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class VideoConversationTest {
    private val track = Transcript("en", listOf(Cue(1.5, 3.0, "First"), Cue(3.0, 5.0, "Second")))
    private val other = track.copy(code = "zh")
    private val video = Video("clip", "样本", "作者", "url", listOf(track, other), 5.0)
    private val legacy = """{"marks":[1.5],"turns":[{"at":1.5,"question":"旧问题","answer":"答复"}]}"""
    private val rows = mutableMapOf(track.code to legacy, other.code to legacy)
    private val previews = mutableMapOf<String, String>()
    private val archive = object : VideoConversationArchive {
        override fun listVideoConversations(): List<VideoConversation> = rows.map { (code, _) ->
            VideoConversation(video.clipKey, code, previews[code] ?: "旧问题", 1.0, 2)
        }
        override fun deleteVideoConversation(clip: String, track: String): Boolean {
            if (clip != video.clipKey || track !in rows) return false
            rows[track] = """{"marks":[1.5],"turns":[],"conversationEpoch":"after-delete"}"""
            return true
        }
        override fun visit(clip: String, title: String, author: String, url: String, coverUrl: String) =
            """[{"track":"en","seconds":3.0}]"""
        override fun select(clip: String, track: String, seconds: Double) = Unit
        override fun read(clip: String, track: String) = rows[track]
        override fun readOverview(clip: String, track: String, revision: String) =
            """{"summary":"保留概览","chapters":[]}"""
        override fun cacheOverview(clip: String, track: String, revision: String, data: String) = true
        override fun save(clip: String, track: String, data: String, preview: String, conversationChanged: Boolean): Boolean {
            rows[track] = data
            previews[track] = preview
            return true
        }
    }

    private fun search(block: suspend CoreReader.() -> Unit) = runBlocking {
        withConfigurationWorker({ asset("biliscript-core.js") }, ::installPlatform, block)
    }

    @Test fun emptyQueryUsesMetadataAndReadFailureIsNotReportedAsNoMatches() = search {
        rows[track.code] = ""
        val metadata = checkNotNull(videoConversations(archive, "  "))
        assertEquals(listOf("en", "zh"), metadata.map { it.track })
        assertEquals(listOf("旧问题", "旧问题"), metadata.map { it.preview })
        assertNull(videoConversations(archive, "答复"))
        val unavailable = object : VideoConversationArchive by archive {
            override fun listVideoConversations(): List<VideoConversation>? = null
        }
        assertNull(videoConversations(unavailable, "答复"))
    }

    @Test fun legacyTracksKeepTheirOwnResultsAndDeletedTurnsCannotReappear() = search {
        val original = checkNotNull(videoConversations(archive, " 答复 "))
        assertEquals(listOf("答复", "答复"), original.map { it.preview })
        assertEquals(listOf("答复", "答复"), original.map { it.matchedQuery })
        assertNotEquals(original.first().id, original.last().id)
        assertTrue(archive.deleteVideoConversation(video.clipKey, track.code))
        val retained = checkNotNull(videoConversations(archive, "答复")).single()
        assertEquals(original.last().id, retained.id)
        assertEquals("zh", retained.track)
        assertEquals(legacy, rows.getValue(other.code))
    }

    @Test fun earlierQuestionsFollowUpsAndAnswerLinksAreSearchableWithoutPrivateFields() = search {
        val messages = listOf(
            """{"role":"assistant","content":"内部步骤","tool_calls":[{"id":"one","type":"function","function":{"name":"lookup","arguments":"内部参数"}}]}""".asObject(),
            """{"role":"tool","tool_call_id":"one","content":"内部结果"}""".asObject(),
            followUpMessage("第一个追问"), followUpMessage("第二个   追问")
        )
        val question = Turn(
            question = "第一轮问题", answer = "<think>内部推理</think>参见 https://docs.example/Page",
            quote = ChatQuoteAttachment("内部引用"), thinking = "内部思考",
            attachments = listOf(ChatTextAttachment("one", "内部文件", "text/plain", 12, "内部内容"))
        )
        val history = TurnHistory(
            listOf(StoredTurn(question, messages), StoredTurn(Turn("最后一问", answer = "最后一答"))),
            VideoChatContext(summaryAnchor = """{"text":"内部摘要"}""".asObject())
        )
        TrackNotes(archive, video.clipKey, track).save(history)
        val earlier = checkNotNull(videoConversations(archive, "第一轮")).first()
        assertEquals("第一轮问题", earlier.preview)
        val followUp = checkNotNull(videoConversations(archive, " 第二个   追问 ")).first()
        assertEquals("第二个 追问", followUp.preview)
        assertEquals("第二个   追问", followUp.matchedQuery)
        val url = checkNotNull(videoConversations(archive, "https://docs.example/page")).first()
        assertEquals("参见 https://docs.example/Page", url.preview)
        assertEquals(earlier.id, url.id)
        val hidden = checkNotNull(videoConversations(archive, "内部"))
        assertEquals(listOf(null, null), hidden.map { it.matchedQuery })
        assertEquals("最后一问", hidden.first().preview)
        assertEquals("最后一问", checkNotNull(videoConversations(archive, "")).first().preview)
    }

    @Test fun longQueryRetainsTheFullMatchEvenWhenTheCoreTruncatesItsExcerpt() = search {
        val keyword = "长词".repeat(75)
        TrackNotes(archive, video.clipKey, track).save(TurnHistory(Turn("开头".repeat(50) + keyword)))
        val matches = checkNotNull(videoConversations(archive, keyword))
        assertEquals(keyword, matches.first().matchedQuery)
        assertFalse(matches.first().preview.contains(keyword))
        assertTrue(matches.first().preview.endsWith("…"))
        assertNull(matches.last().matchedQuery)
    }

    private fun shelf() = object : VideoConversationArchive by archive {
        override fun listVideoConversations() = List(35) {
            VideoConversation("clip-$it", "en", "视频问答", (100 - it).toDouble(), 2)
        }
        override fun read(clip: String, track: String) = when (clip) {
            "clip-0" -> null
            "clip-9" -> """{"marks":[],"turns":[]}"""
            "clip-32" -> """{"marks":[],"turns":[{"at":1,"question":"问题","answer":"目标回答",
                "toolMessages":[{"role":"assistant","content":null,"credentialRef":"内部引用"}]}]}"""
            else -> legacy
        }
    }

    @Test fun missingRowsCannotShiftMatchesOntoAnotherVideoWithTheSameTrack() = search {
        val records = checkNotNull(videoConversations(shelf(), "目标"))
        assertEquals(33, records.size)
        assertEquals("clip-1", records.first().clip)
        assertEquals("clip-34", records.last().clip)
        val hit = records.single { it.matchedQuery != null }
        assertEquals("clip-32", hit.clip)
        assertEquals("目标回答", hit.preview)
        assertEquals(68.0, hit.updated, 0.0)
    }

    @Test fun cancellingDuringOneTrackStopsTheNextRead() = search {
        val started = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        val reads = AtomicInteger()
        val storage = object : VideoConversationArchive by archive {
            override fun read(clip: String, track: String): String? {
                reads.incrementAndGet()
                started.complete(Unit)
                runBlocking { release.await() }
                return archive.read(clip, track)
            }
        }
        coroutineScope {
            val job = launch { videoConversations(storage, "答复") }
            job.invokeOnCompletion { started.cancel() }
            try {
                started.await()
                job.cancel()
            } finally {
                release.complete(Unit)
            }
            job.join()
            assertTrue(job.isCancelled)
        }
        assertEquals(1, reads.get())
    }

    @Test fun deletionDropsOnlyTheMatchingLiveConversationAndPausedDraft() = runBlocking {
        DesktopSession {}.use { host ->
            val drafts = ReaderDrafts()
            val reading = ReadingState(archive, video)
            val page = ReaderSessionState(video, reading, this, drafts)
            fun open(t: Transcript) = ChatState(host.reader, this, t, reading.notes(t)) { 0L }
            val english = open(track).also { it.draft = "英文草稿" }
            val chinese = open(other).also { it.draft = "中文草稿" }
            page.chats[track.code] = english
            page.chats[other.code] = chinese
            page.query.value = "检索"
            drafts.leave(page)
            val missing = VideoConversation("missing", track.code, "", 0.0, 0)
            assertFalse(missing.deleteFrom(archive, page, drafts))
            assertSame(english, page.chats[track.code])
            val selected = archive.listVideoConversations().single { it.track == track.code }
            assertTrue(selected.deleteFrom(archive, page, drafts))
            assertNull(page.chats[track.code])
            assertSame(chinese, page.chats[other.code])
            val reopened = open(track)
            drafts.restore(video.clipKey, reopened)
            assertEquals("", reopened.draft)
            assertTrue(reopened.turns.isEmpty())
            assertEquals(listOf(1.5), reading.notes(track).marks)
            assertEquals("检索", drafts.takeSearch(video.clipKey))
            val retained = open(other)
            drafts.restore(video.clipKey, retained)
            assertEquals("中文草稿", retained.draft)
            assertEquals("旧问题", retained.turns.single().question)
        }
    }

    @Test fun olderTrackCanSaveMarksAndContinueItsConversationWithoutASyntheticVersion() {
        val notes = ReadingState(archive, video).notes(track)
        notes.toggle(listOf(1))
        val updated = TrackNotes(archive, video.clipKey, track)
        assertEquals(listOf(1.5, 3.0), updated.marks.sorted())
        assertEquals("旧问题", updated.history.single().question)
        assertFalse(rows.getValue(track.code).asObject().containsKey("conversationEpoch"))
    }

    @Test fun deletingOneConversationReloadsOnlyItsTrackAndCarriesTheNewVersionIntoFutureSaves() {
        val page = ReadingState(archive, video)
        val chinese = page.notes(other)
        assertEquals("旧问题", page.notes(track).history.single().question)
        rows[track.code] = """{"marks":[1.5],"turns":[],"conversationEpoch":"after-delete"}"""
        page.forgetConversation(track.code)

        val active = page.notes(track)
        assertTrue(active.history.isEmpty())
        assertEquals(listOf(1.5), active.marks)
        assertEquals("保留概览", active.overview?.summary)
        assertEquals(1, page.selected(track))
        assertSame(chinese, page.notes(other))
        assertEquals("旧问题", chinese.history.single().question)

        active.toggle(listOf(1))
        assertEquals("after-delete", rows.getValue(track.code).asObject().string("conversationEpoch"))
        active.save(TurnHistory(Turn("再问", 3.0, "新答复")))
        assertEquals("after-delete", rows.getValue(track.code).asObject().string("conversationEpoch"))
        val reopened = ReadingState(archive, video).notes(track)
        assertEquals("再问", reopened.history.single().question)
        assertEquals(listOf(1.5, 3.0), reopened.marks.sorted())
    }
}
