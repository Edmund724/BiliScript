package com.biliscript.reader

import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class EngineTest {
    @Test fun overviewUsesSelectedTrackAndFeedsChapterContextToChat() = runBlocking {
        withTimeout(30000) {
            DesktopSession { yield() }.use { host ->
                for (track in host.reader.open().tracks) {
                    val previews = mutableListOf<String>()
                    val result = checkNotNull(host.reader.summarize(track) { previews.add(it) })
                    assertTrue(previews.any { it.isNotEmpty() })
                    assertEquals("离线样本讨论了 AI 幻觉与核实信息的方法。", result.summary)
                    assertEquals(listOf(0.0, 60.0), result.chapters.map { it.seconds })
                    assertEquals(listOf("如何识别幻觉？", "如何核实来源？"), result.questions)
                    assertTrue(host.reader.ask(result.questions.first(), track, 0, overview = result) {})
                    assertTrue(host.replay.messages.toString().contains("核实信息"))
                    assertTrue(host.replay.idle)
                }
            }
        }
    }

    @Test fun costConsentAppliesOnlyToOneTaskAndStopClosesPrompt() = runBlocking {
        val guarded = """
            const run = biliscriptCore.generate.bind(biliscriptCore);
            biliscriptCore.generate = async (task, clip, config) => {
                if (!config.settings.enableCostGuard) throw new Error("护栏未开启");
                if (!task.costConfirmed) throw new Error("费用确认：预计 12 次调用");
                return run(task, clip, config);
            };
        """.trimIndent()
        withTimeout(30000) {
            DesktopSession({ yield() }) { name ->
                if (name == "biliscript-core.js") asset(name) + "\n" + guarded else asset(name)
            }.use { host ->
                val reader = host.reader
                host.replay.model = ChatModel("https://service.test/v1", "fixture-model", "fixture", true)
                val track = reader.open().tracks.first()
                suspend fun prompt(): CostPrompt {
                    while (reader.costPrompt == null) delay(5)
                    return checkNotNull(reader.costPrompt).also { assertEquals("预计 12 次调用", it.message) }
                }
                val declined = async { reader.ask("AI", track, 0) {} }
                prompt().decision.complete(false)
                assertFalse(declined.await())
                val original = checkNotNull(host.replay.model)
                val replacement = ChatModel(original.baseUrl, original.name, "changed", enableCostGuard = true)
                for (model in listOf(replacement, null)) {
                    val stale = async { reader.ask("AI", track, 0) {} }
                    val pending = prompt()
                    host.replay.model = model
                    pending.decision.complete(true)
                    assertFalse(stale.await())
                    assertNull(reader.costPrompt)
                    host.replay.model = original
                }
                assertTrue(host.replay.messages.isEmpty())
                val summary = async { reader.summarize(track) {} }
                prompt().decision.complete(true)
                assertNotNull(summary.await())
                val cancelled = async { reader.summarize(track) {} }
                prompt()
                reader.stop()
                assertNull(cancelled.await())
                assertNull(reader.costPrompt)
                val chat = async { reader.ask("AI", track, 0) {} }
                prompt().decision.complete(true)
                assertTrue(chat.await())
            }
        }
    }

    private fun List<Cue>.content() = joinToString("") { it.text }.replace(Regex("\\s+"), "")

    @Test fun translationFollowsTheSelectedTrack() = runBlocking {
        withTimeout(30000) {
            DesktopSession { yield() }.use { host ->
                for (track in host.reader.open().tracks) {
                    val target = if (track.code == "zh") "en" else "zh"
                    var count = 0
                    val translated = checkNotNull(host.reader.translate(track, target) { count = it })
                    assertEquals(track.cues.size, translated.size)
                    assertEquals(track.cues.size, count)
                    assertTrue(translated.all { it.startsWith("示例译文 ") })
                    assertTrue(host.replay.idle)
                }
            }
        }
    }

    @Test fun translationConsentStopAndAccountChanges() = runBlocking {
        withTimeout(30000) {
            DesktopSession { yield() }.use { host ->
                val reader = host.reader
                val track = reader.open().tracks.first()
                val original = checkNotNull(host.replay.model)
                val guarded = ChatModel(original.baseUrl, original.name, "guarded", true)
                host.replay.model = guarded
                suspend fun prompt(): CostPrompt {
                    while (reader.costPrompt == null) delay(5)
                    return checkNotNull(reader.costPrompt)
                }
                val declined = async { reader.translate(track, "en") {} }
                prompt().decision.complete(false)
                assertNull(declined.await())
                val stale = async { reader.translate(track, "en") {} }
                val pending = prompt()
                host.replay.model = ChatModel(guarded.baseUrl, guarded.name, "replacement", true)
                pending.decision.complete(true)
                assertNull(stale.await())
                assertTrue(host.replay.messages.isEmpty())
                host.replay.model = guarded
                val stopped = async { reader.translate(track, "en") { reader.stop() } }
                prompt().decision.complete(true)
                assertNull(stopped.await())
                assertTrue(host.replay.idle)
                val retry = async { reader.translate(track, "en") {} }
                prompt().decision.complete(true)
                assertEquals(track.cues.size, retry.await()?.size)
                assertNull(reader.costPrompt)
                assertTrue(host.replay.idle)
            }
        }
    }

    @Test fun modelProbeUsesWorkerWithoutOpeningVideo() = runBlocking {
        withTimeout(30000) {
            DesktopSession { yield() }.use { host ->
                assertEquals(setOf("model-a", "model-b"), host.reader.probe(listModels = true).toSet())
                assertTrue(host.reader.probe(listModels = false).isEmpty())
                host.replay.model = ChatModel("https://service.test/v1", "gpt-5.1", "fixture")
                assertTrue(host.reader.probe(listModels = false).isEmpty())
                host.replay.model = ChatModel("https://service.test/v1beta/openai", "", "fixture")
                assertEquals(listOf("model-a", "model-b"), host.reader.probe(listModels = true))
                for (bad in listOf("html-page", "error-page")) {
                    host.replay.model = ChatModel("https://service.test/v1", bad, "fixture")
                    assertTrue(runCatching { host.reader.probe(listModels = false) }.isFailure)
                }
                assertTrue(host.replay.idle)
            }
        }
    }

    @Test fun generationRequiresTheOriginalAccount() {
        val model = ChatModel("https://service.test/v1", "model", "first")
        assertTrue(model.matches(ChatModel(model.baseUrl, model.name, "first")))
        assertFalse(model.matches(ChatModel(model.baseUrl, model.name, "second")))
        assertFalse(model.matches(ChatModel(model.baseUrl, "other", "first")))
        assertFalse(model.matches(null))
    }

    @Test fun cancelSummaryAndGenerateAgain() = runBlocking {
        withTimeout(30000) {
            DesktopSession { yield() }.use { host ->
                val track = host.reader.open().tracks.first()
                assertNull(host.reader.summarize(track) { host.reader.stop() })
                assertTrue(host.replay.idle)
                assertNotNull(host.reader.summarize(track) {})
            }
        }
    }

    @Test fun retryDoesNotInheritFirstReplyPause() = runBlocking {
        withTimeout(30000) {
            DesktopSession(pauseAfterFirstEvent()).use { host ->
                val track = host.reader.open().tracks.first()
                assertFalse(host.reader.ask("AI", track, 0) { host.reader.stop() })
                assertEquals(1, host.replay.interrupted)
                val answer = StringBuilder()
                assertTrue(host.reader.ask("AI", track, 0) { answer.append(it) })
                assertTrue(track.cues.first().text in answer)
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
                for (track in video.tracks) {
                    val text = video.summaryText(track)
                    assertTrue(text.startsWith("视频标题：${video.title}\nUP 主：BiliScript\n视频链接：https://www.bilibili.com/video/$id"))
                    val rows = text.lines().filter { it.startsWith("[") }
                    assertEquals(track.cues.map { "[${clock(it.start).padStart(5, '0')}] ${it.text.trim()}" }, rows)
                    assertTrue(text.substringAfter(rows.last()).contains("请根据以上视频字幕，用中文总结视频内容。"))
                }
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
                val excerpt = hits.take(3).joinToString("\n\n") { clock(it.value.start) + "  " + it.value.text }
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
                assertTrue(parts.joinToString("").contains(english.cues[2].text))
                assertTrue(host.replay.idle)
                println("Aborted a pending HTTP read and completed the next request")
            }
        }
    }
}
