package com.biliscript.reader

import com.biliscript.mobile.reader.VideoTopic
import com.biliscript.mobile.chat.ChatFrame
import com.biliscript.mobile.reader.formatTimestampSeconds
import com.biliscript.mobile.richmedia.RichMediaKind
import com.biliscript.mobile.richmedia.RichMediaSegment
import com.biliscript.mobile.richmedia.splitRichMediaSegments
import com.biliscript.mobile.widgets.NativeWidgetKind
import com.biliscript.mobile.widgets.NativeWidgetResult
import java.io.File
import java.util.concurrent.Executors
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class EngineTest {
    private fun List<Cue>.content() = joinToString("") { it.content }.replace(Regex("\\s+"), "")

    @Test fun quickJsDeliversCompleteFormulaAndDiagramBlocks() = runBlocking {
        val source = Replay(::asset, richMedia = true) { yield() }
        Executors.newSingleThreadExecutor().asCoroutineDispatcher().use { dispatcher ->
            val reader = CoreReader(dispatcher, source, ::installPlatform)
            try {
                val track = reader.open().tracks.first()
                val frames = mutableListOf<ChatFrame>()
                assertTrue(reader.ask(Turn("查找 AI"), track, 0) { frames.add(it) })
                val answer = frames.filter { it.eventType == "token" }.joinToString("") { it.data }
                val blocks = splitRichMediaSegments(answer, isStreaming = false)
                    .filterIsInstance<RichMediaSegment.Block>()
                assertEquals(listOf(RichMediaKind.MATH, RichMediaKind.MERMAID), blocks.map { it.spec.kind })
                assertTrue(blocks.all { it.spec.closed })
                assertTrue(blocks.first().spec.source.contains("\\frac{1}{2}"))
                assertTrue(blocks.last().spec.source.contains("A[原文] --> B[译文]"))
                assertTrue(source.idle)
            } finally {
                reader.close()
            }
        }
    }

    @Test fun supplementaryCharactersSurviveSubtitleExportAndStreamedReplies() = runBlocking {
        val phrase = "📚𠮷 📚𠮷"
        val fixture = mapOf("bodies.json" to asset("bodies.json").replace("EN-1 hallucination AI", "EN-1 $phrase"))
        val source = Replay({ name -> fixture.getOrElse(name) { asset(name) } }) { yield() }
        Executors.newSingleThreadExecutor().asCoroutineDispatcher().use { dispatcher ->
            val reader = CoreReader(dispatcher, source, ::installPlatform)
            try {
                val english = reader.open().tracks.last()
                assertTrue(english.cues.first().content, english.cues.first().content.contains(phrase))
                assertTrue(reader.subtitleFile(english, "vtt").text.contains(phrase))
                val frames = mutableListOf<ChatFrame>()
                assertTrue(reader.ask(Turn(phrase), english, 0) { frames.add(it) })
                assertTrue(source.messages.last().jsonObject.string("content").contains(phrase))
                val answer = frames.filter { it.eventType == "token" }.joinToString("") { it.data }
                assertTrue(answer, answer.contains("EN-1 $phrase"))
                assertTrue(source.idle)
            } finally {
                reader.close()
            }
        }
    }

    @Test fun webVttPreservesLiteralMarkupInTheEnglishTrack() = runBlocking {
        val bodies = asset("bodies.json").replace("EN-1 hallucination AI", "EN-1 List<String> &lt; A --> B")
        val fixture = mapOf("bodies.json" to bodies)
        val replay = Replay({ name -> fixture.getOrElse(name) { asset(name) } }) { yield() }
        Executors.newSingleThreadExecutor().asCoroutineDispatcher().use { dispatcher ->
            val reader = CoreReader(dispatcher, replay, ::installPlatform)
            try {
                val english = reader.open().tracks.last()
                assertTrue(english.cues.first().content.contains("List<String> &lt; A --> B"))
                val vtt = reader.subtitleFile(english, "vtt").text
                assertTrue(vtt.contains("List&lt;String&gt; &amp;lt; A --&gt; B"))
                assertEquals(english.cues.size, vtt.lines().count { " --> " in it })
            } finally {
                reader.close()
            }
        }
    }

    @Test fun exportFullTrackUsingWorkerFormats() = runBlocking {
        DesktopSession { yield() }.use { host ->
            suspend fun checkFormat(track: Transcript, extension: String): String {
                val file = host.reader.subtitleFile(track, extension)
                assertTrue(file.name.endsWith(".$extension"))
                assertTrue(file.text.contains(track.cues.first().content))
                assertTrue(file.text.endsWith(track.cues.last().content.trim()))
                return file.text
            }
            suspend fun checkTrack(track: Transcript) {
                val srt = checkFormat(track, "srt")
                val vtt = checkFormat(track, "vtt")
                val text = checkFormat(track, "txt")
                assertEquals(track.cues.size, text.lines().size)
                assertEquals(track.cues.size, srt.lines().count { " --> " in it })
                assertEquals(track.cues.size, vtt.lines().count { " --> " in it })
                assertTrue(srt.startsWith("1\n"))
                assertTrue(vtt.startsWith("WEBVTT\n\n"))
            }
            val tracks = host.reader.open().tracks
            checkTrack(tracks.first())
            checkTrack(tracks.last())
        }
    }

    @Test fun plainTextExportCanOmitDatesAndTimesWithoutChangingSrtTiming() = runBlocking {
        DesktopSession { yield() }.use { host ->
            val track = host.reader.open().tracks.first()
            val settings = SubtitlePreferences(includeDateInFilename = false, includeTimestampInBody = false)
            val regular = host.reader.subtitleFile(track, "txt")
            val plain = host.reader.subtitleFile(track, "txt", settings)
            assertNotEquals(regular.name, plain.name)
            assertTrue(regular.name.endsWith(plain.name))
            assertEquals(track.cues.joinToString("\n") { it.content.trim() }, plain.text)
            assertNotEquals(regular.text, plain.text)
            assertEquals(host.reader.subtitleFile(track, "srt").text, host.reader.subtitleFile(track, "srt", settings).text)
        }
    }

    @Test fun translationFollowsTheSelectedTrack() = runBlocking {
        withTimeout(30_000) {
            DesktopSession { yield() }.use { host ->
                val video = host.reader.open()
                suspend fun checkTrack(track: Transcript, expected: String) {
                    val options = host.reader.translationTargets(track)
                    assertEquals(expected, options.default)
                    assertTrue(expected in options.options)
                    assertFalse(track.code in options.options)
                    var count = 0
                    val translated = checkNotNull(host.reader.translate(track, expected) { count = it })
                    assertEquals(track.cues.size, translated.size)
                    assertEquals(track.cues.size, count)
                    assertTrue(translated.all { it.startsWith("示例译文 ") })
                    val display = track.translated(expected, translated)
                    val text = host.reader.subtitleFile(display, "srt").text
                    assertTrue(text.contains(translated.first()))
                    assertFalse(text.contains(track.cues.first().content))
                    assertTrue(host.replay.idle)
                }
                checkTrack(video.tracks.first(), "en")
                checkTrack(video.tracks.last(), "zh")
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
                suspend fun prompt() = reader.costPrompt.filterNotNull().first()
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
                val progress = mutableListOf<Int>()
                val stopped = async {
                    reader.translate(track, "en") {
                        progress += it
                        reader.stop()
                    }
                }
                prompt().decision.complete(true)
                assertNull(stopped.await())
                assertEquals(listOf(1), progress)
                assertTrue(host.replay.idle)
                val retry = async { reader.translate(track, "en") {} }
                prompt().decision.complete(true)
                assertEquals(track.cues.size, retry.await()?.size)
                assertNull(reader.costPrompt.value)
                assertTrue(host.replay.idle)
            }
        }
    }

    @Test fun nativeWidgetPayloadUsesTheMobileWorker() = runBlocking {
        val fixture = File("../../tests/fixtures/native-widgets/widget-contract.json").readText().asObject()
        DesktopSession { yield() }.use { host ->
            val widgets = ReaderWidgets(host.reader)
            val clips = widgets.parse(NativeWidgetKind.CLIPS, fixture.string("clips")) as NativeWidgetResult.Clips
            val item = clips.data.clips.single()
            assertEquals("精华", item.title)
            assertEquals(70.0, item.from, 0.001)
            assertEquals(125.0, item.to, 0.001)
            val invalid = widgets.parse(NativeWidgetKind.QUIZ, fixture.string("invalid")) as NativeWidgetResult.Invalid
            assertTrue(invalid.lines.isNotEmpty())
            val cards = widgets.parse(NativeWidgetKind.CARDS, fixture.string("cards")) as NativeWidgetResult.Cards
            val export = widgets.ankiFile(cards.data, "离线双语样本")
            assertEquals(fixture.string("filename"), export.name)
            assertEquals(fixture.string("content"), export.text)
        }
    }

    @Test fun overviewUsesSelectedTrackAndFeedsChapterContextToChat() = runBlocking {
        withTimeout(30_000) {
            DesktopSession { yield() }.use { host ->
                suspend fun checkTrack(track: Transcript) {
                    val previews = mutableListOf<String>()
                    val result = checkNotNull(host.reader.summarize(track) { previews.add(it.text) })
                    assertTrue(previews.any { it.isNotEmpty() })
                    assertEquals("离线样本讨论了 AI 幻觉与核实信息的方法。", result.summary)
                    assertEquals(listOf(0.0, 60.0), result.chapters.map { it.timeSec })
                    assertEquals(listOf("如何识别幻觉？", "如何核实来源？"), result.questions)
                    assertTrue(host.reader.ask(Turn(result.questions.first()), track, 0, overview = result) {})
                    assertTrue(host.replay.messages.toString().contains("核实信息"))
                    assertTrue(host.replay.idle)
                }
                val tracks = host.reader.open().tracks
                checkTrack(tracks.first())
                checkTrack(tracks.last())
            }
        }
    }

    @Test fun costConsentAppliesOnlyToOneTaskAndStopClosesPrompt() = runBlocking {
        withTimeout(45_000) {
            DesktopSession { yield() }.use { host ->
                val reader = host.reader
                val original = ChatModel("https://service.test/v1", "fixture-model", "fixture", true)
                host.replay.model = original
                val track = reader.open().tracks.first()
                val question = "AI " + "书".repeat(950_000)
                suspend fun prompt() = reader.costPrompt.filterNotNull().first()
                val declined = async { reader.ask(Turn(question), track, 0) {} }
                prompt().decision.complete(false)
                assertFalse(declined.await())
                suspend fun changeAccount(model: ChatModel?) {
                    val stale = async { reader.ask(Turn(question), track, 0) {} }
                    val pending = prompt()
                    host.replay.model = model
                    pending.decision.complete(true)
                    assertFalse(stale.await())
                    assertNull(reader.costPrompt.value)
                    host.replay.model = original
                }
                changeAccount(ChatModel(original.baseUrl, original.name, "replacement", true))
                changeAccount(null)
                assertTrue(host.replay.messages.isEmpty())
                val cancelled = async { reader.ask(Turn(question), track, 0) {} }
                prompt()
                reader.stop(VideoTopic(reader.clipKey, track.code).id)
                assertFalse(cancelled.await())
                assertNull(reader.costPrompt.value)
                val accepted = async { reader.ask(Turn(question), track, 0) {} }
                prompt().decision.complete(true)
                assertTrue(accepted.await())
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
                host.replay.model = ChatModel("https://service.test/v1", "html-page", "fixture")
                assertTrue(runCatching { host.reader.probe(listModels = false) }.isFailure)
                host.replay.model = ChatModel("https://service.test/v1", "error-page", "fixture")
                assertTrue(runCatching { host.reader.probe(listModels = false) }.isFailure)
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
                    assertTrue(clip.tracks.first().timestampsReliable)
                    val english = clip.tracks.single { it.code == replay.englishId }
                    assertTrue(english.cues.isEmpty())
                    assertFalse(english.timestampsReliable)
                    val loaded = reader.loadTrack(english)
                    assertTrue(loaded.timestampsReliable)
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
                assertFalse(host.reader.ask(Turn("AI"), track, 0) {
                    host.reader.stop(VideoTopic(host.reader.clipKey, track.code).id)
                })
                assertEquals(1, host.replay.interrupted)
                val answer = StringBuilder()
                assertTrue(host.reader.ask(Turn("AI"), track, 0) { answer.append(it.data) })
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
                assertTrue(host.reader.ask(Turn("AI"),main,0) {
                    parts += it.data
                    mid += host.replay.streaming
                })
                assertTrue(host.replay.messages.toString().contains("中文第1段"))
                assertTrue(parts.size > 1 && mid.first())
                val answer = parts.joinToString("")
                val excerpt = hits.take(3).joinToString("\n\n") { formatTimestampSeconds(it.value.from) + "  " + it.value.content }
                assertEquals("这条字幕轨中有 20 个阅读段包含「AI」。\n\n" + excerpt,answer)
                assertTrue(host.replay.idle)
                println("QuickJS SSE deltas " + parts.size + ", early token, terminal done")
                val prior = TurnHistory(Turn("AI", 0.0, answer))
                assertTrue(host.reader.ask(Turn("幻觉"),main,1,prior) {})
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
                val pending = async { host.reader.ask(Turn("AI"),video.tracks.first(),0) { parts.add(it.data) } }
                entered.await()
                host.reader.stop(VideoTopic(video.clipKey, video.tracks.first().code).id)
                assertFalse(pending.await())
                assertTrue(parts.isEmpty())
                assertEquals(1,host.replay.interrupted)
                assertTrue(host.replay.idle)
                gate.complete(Unit)
                val english = video.tracks.last()
                assertTrue(host.reader.ask(Turn("查看上下文"),english,2) { parts.add(it.data) })
                assertTrue(host.replay.messages.toString().contains("EN-1"))
                assertTrue(parts.joinToString("").contains(english.cues[2].content))
                assertTrue(host.replay.idle)
                println("Aborted a pending HTTP read and completed the next request")
            }
        }
    }
}
