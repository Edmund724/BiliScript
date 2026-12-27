package com.biliscript.reader

import com.biliscript.mobile.reader.formatTimestampSeconds
import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class EngineTest {
    private fun List<Cue>.content() = joinToString("") { it.content }.replace(Regex("\\s+"), "")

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
                val prior = listOf(Turn("AI",0,answer))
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
