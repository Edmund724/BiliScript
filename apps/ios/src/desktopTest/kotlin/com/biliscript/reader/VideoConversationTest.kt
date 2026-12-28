package com.biliscript.reader

import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class VideoConversationTest {
    private val track = Transcript("en", listOf(Cue(1.5, 3.0, "First"), Cue(3.0, 5.0, "Second")))
    private val other = track.copy(code = "zh")
    private val video = Video("clip", "样本", "作者", "url", listOf(track, other), 5.0)
    private val legacy = """{"marks":[1.5],"turns":[{"at":1.5,"question":"旧问题","answer":"答复"}]}"""
    private val rows = mutableMapOf(track.code to legacy, other.code to legacy)
    private val archive = object : ReadingArchive, VideoConversationArchive {
        override fun listVideoConversations(): List<VideoConversation> = rows.map { (code, _) ->
            VideoConversation(video.clipKey, code, "旧问题", 1.0, 2)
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
            return true
        }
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
