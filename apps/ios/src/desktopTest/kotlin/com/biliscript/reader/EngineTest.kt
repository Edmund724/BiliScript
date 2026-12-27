package com.biliscript.reader

import com.biliscript.mobile.reader.formatTimestampSeconds
import java.util.concurrent.Executors
import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class EngineTest {
    private fun List<Cue>.content() = joinToString("") { it.content }.replace(Regex("\\s+"), "")

    @Test fun publicVideoLoadsOnlyTheChosenTrackByItsPlatformId() = runBlocking {
        withTimeout(30_000) {
            val replay = Replay(::asset) { yield() }
            val source = object : ReaderSource by replay {
                override val model: ChatModel? = null
            }
            Executors.newSingleThreadExecutor().asCoroutineDispatcher().use { dispatcher ->
                val reader = CoreReader(dispatcher, source, ::installPlatform)
                try {
                    val clip = reader.open()
                    assertFalse(reader.configured)
                    assertEquals(69, clip.tracks.first().cues.size)
                    val english = clip.tracks.single { it.code == replay.englishId }
                    assertTrue(english.cues.isEmpty())
                    val loaded = english.copy(cues = reader.loadTrack(english.code))
                    assertEquals(51, loaded.cues.size)
                    assertTrue(clip.summaryText(loaded).contains("EN-5"))
                    assertTrue(replay.idle)
                } finally {
                    reader.close()
                }
            }
        }
    }

    @Test fun stoppingOnFirstDeltaDoesNotPauseTheRetry() = runBlocking {
        withTimeout(30_000) {
            DesktopSession(pauseAfterFirstEvent()).use { host ->
                val track = host.reader.open().tracks.first()
                assertFalse(host.reader.ask("AI", track, 0) { host.reader.stop() })
                assertEquals(1, host.replay.interrupted)
                val answer = StringBuilder()
                assertTrue(host.reader.ask("AI", track, 0) { answer.append(it) })
                assertTrue(track.cues.first().content in answer)
                assertTrue(host.replay.idle)
            }
        }
    }

    @Test fun sharedSubtitlesUseHoursAcrossTheTrackAndSkipBlankCues() {
        val track = Transcript("zh", listOf(
            Cue(2.4, 3.0, " 开头 "),
            Cue(11.0, 12.0, "  "),
            Cue(3661.2, 3662.0, "结尾")
        ))
        val video = Video("sample", "长视频", "", "", listOf(track), 3662.0)
        val rows = video.summaryText(track).lines().filter { it.startsWith("[") }
        assertEquals(listOf("[00:00:02] 开头", "[01:01:01] 结尾"), rows)
    }

    private fun checkShare(video: Video, track: Transcript, id: String) {
        val text = video.summaryText(track)
        assertTrue(text.startsWith("视频标题：${video.title}\nUP 主：BiliScript\n视频链接：https://www.bilibili.com/video/$id"))
        val rows = text.lines().filter { it.startsWith("[") }
        assertEquals(track.cues.map { "[${formatTimestampSeconds(it.from).padStart(5, '0')}] ${it.content.trim()}" }, rows)
        assertTrue(text.substringAfter(rows.last()).contains("请根据以上视频字幕，用中文总结视频内容。"))
    }

    @Test fun workerReadsBothTracksAndStreamsSelectedSubtitles() = runBlocking {
        withTimeout(30000) {
            DesktopSession { yield() }.use { host ->
                val video = host.reader.open()
                val meta = asset("meta.json").asObject()
                val id = meta.string("sampleBvid")
                assertEquals("bilibili|" + id + "|" + meta.string("sampleCid"), video.clipKey)
                val raw = asset("bodies.json").asObject()
                val zh = raw.getValue(id + "-zh").jsonObject.getValue("body").cues()
                val en = raw.getValue(id + "-en").jsonObject.getValue("body").cues()
                val main = video.tracks.first()
                val english = video.tracks.last()
                assertEquals(meta.getValue("zhSegments").jsonPrimitive.int, zh.size)
                assertEquals(meta.getValue("translationSegments").jsonPrimitive.int, en.size)
                assertEquals(zh.content(),main.cues.content())
                assertEquals(en.content(),english.cues.content())
                checkShare(video, main, id)
                checkShare(video, english, id)
                val expected = Json.parseToJsonElement(asset("search-expectations.json")).jsonArray.first()
                    .jsonObject.getValue("hits").jsonArray.first().jsonObject
                val hits = main.cues.matching(expected.string("token"))
                assertEquals(expected.getValue("main").jsonPrimitive.int,hits.size)
                println("ZH " + zh.size + " -> " + main.cues.size + ", EN " + en.size + " -> " + english.cues.size + ", AI hits " + hits.size)
                val parts = mutableListOf<String>()
                val mid = mutableListOf<Boolean>()
                assertTrue(host.reader.ask("AI",main,0) {
                    parts += it
                    mid += host.replay.streaming
                })
                assertTrue(host.replay.messages.toString().contains("中文第1段"))
                assertTrue(parts.size > 1 && mid.first())
                val answer = parts.joinToString("")
                val excerpt = hits.take(3).joinToString("\n\n") { formatTimestampSeconds(it.value.from) + "  " + it.value.content }
                assertEquals("这条字幕轨中有 20 个阅读段包含「AI」。\n\n" + excerpt,answer)
                assertTrue(host.replay.idle)
                println("QuickJS SSE deltas " + parts.size + ", early token, terminal done")
                val prior = listOf(Turn("AI", 0.0, answer))
                assertTrue(host.reader.ask("幻觉",main,1,prior) {})
                val assistant = host.replay.messages.map { it.jsonObject }.last { it.string("role") == "assistant" }
                assertEquals(answer,assistant.string("content"))
                println("Next chat request contains the complete assistant turn")
            }
        }
    }

    @Test fun cancelBlockedReadAndAskAgain() = runBlocking {
        withTimeout(30000) {
            val entered = CompletableDeferred<Unit>()
            val gate = CompletableDeferred<Unit>()
            DesktopSession {
                entered.complete(Unit)
                gate.await()
            }.use { host ->
                val video = host.reader.open()
                val parts = mutableListOf<String>()
                val pending = async { host.reader.ask("AI",video.tracks.first(),0) { parts.add(it) } }
                entered.await()
                host.reader.stop()
                assertFalse(pending.await())
                assertTrue(parts.isEmpty())
                assertEquals(1,host.replay.interrupted)
                assertTrue(host.replay.idle)
                gate.complete(Unit)
                val english = video.tracks.last()
                assertTrue(host.reader.ask("查看上下文",english,2) { parts.add(it) })
                assertTrue(host.replay.messages.toString().contains("EN-1"))
                assertTrue(parts.joinToString("").contains(english.cues[2].content))
                assertTrue(host.replay.idle)
                println("Aborted a pending HTTP read and completed the next request")
            }
        }
    }
}
