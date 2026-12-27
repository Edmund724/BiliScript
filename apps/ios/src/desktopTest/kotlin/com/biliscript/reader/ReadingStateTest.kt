package com.biliscript.reader

import org.junit.Assert.*
import org.junit.Test

class ReadingStateTest {
    private val saved = mutableMapOf<Pair<String, String>, String>()
    private val archive = object : ReadingArchive {
        override fun visit(clip: String, title: String, author: String, url: String) =
            """[{"track":"en","seconds":9.25},{"track":"zh","seconds":0}]"""
        override fun select(clip: String, track: String, seconds: Double) = Unit
        override fun read(clip: String, track: String) = saved[clip to track]
        override fun save(clip: String, track: String, data: String, preview: String): Boolean {
            saved[clip to track] = data
            return true
        }
    }
    private val en = Transcript("en", listOf(Cue(0.0, 9.25, "First"), Cue(9.25, 15.0, "Second")))
    private val zh = en.copy(code = "zh")
    private val video = Video("part-1", "标题", "作者", "url", listOf(zh, en), 15.0)

    @Test fun restoreByTimeAndSeparateTracksAndParts() {
        val first = ReadingState(archive, video)
        assertEquals("en", first.preferred)
        assertEquals(1, first.selected(en))
        assertEquals(0, first.selected(zh))
        val turns = listOf(Turn("追问", 1, "回答"), Turn("停止", 0, "片段", stopped = true))
        first.notes(en).save(turns)
        first.notes(en).toggle(en.cues.last())
        val reopened = ReadingState(archive, video, "zh")
        assertEquals("zh", reopened.preferred)
        assertEquals(turns, reopened.notes(en).history)
        assertEquals(listOf(9.25), reopened.notes(en).marks)
        assertTrue(reopened.notes(zh).history.isEmpty())
        assertTrue(ReadingState(archive, video.copy(clipKey = "part-2")).notes(en).history.isEmpty())
        val shorter = en.copy(cues = en.cues.take(1))
        assertEquals(0, ReadingState(archive, video).notes(shorter).history.first().index)
    }

    @Test fun unreadableNotesArePreserved() {
        val key = video.clipKey to en.code
        saved[key] = "broken"
        val notes = ReadingState(archive, video).notes(en)
        assertTrue(notes.failed)
        notes.toggle(en.cues.first())
        notes.save(listOf(Turn("新提问", 0)))
        assertEquals("broken", saved[key])
    }
}
