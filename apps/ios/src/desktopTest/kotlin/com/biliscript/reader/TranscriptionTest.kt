@file:OptIn(ExperimentalUnsignedTypes::class, kotlinx.coroutines.ExperimentalCoroutinesApi::class, kotlinx.coroutines.DelicateCoroutinesApi::class)

package com.biliscript.reader

import com.dokar.quickjs.QuickJs
import com.dokar.quickjs.binding.asyncFunction
import com.dokar.quickjs.binding.function
import com.biliscript.mobile.chat.ChatQuoteAttachment
import java.security.MessageDigest
import kotlinx.coroutines.*
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.*
import org.junit.Test

class TranscriptionTest {
    private val audioUrl = "https://upos-test.bilivideo.com/audio.m4s"
    private val snapshot = RecognitionSnapshot(ChatModel("https://speech.test/v1", "whisper-1", "fixture"), paidConfirmed = true)

    private class Chunks : TranscriptionChunks {
        val stored = mutableMapOf<String, String>()

        override fun readChunks(clip: String) = stored.values.toList()
        override fun saveChunk(clip: String, key: String, data: String) {
            stored[key] = data
        }

        override fun removeChunk(key: String) {
            stored.remove(key)
        }
    }

    private inner class SpeechFixture(private val cid: String = "42393338874") {
        var opened = 0
        var closed = 0
        var uploads = 0
        private var permitted: (String) -> Boolean = { false }
        val authenticated = mutableListOf<String>()
        val chunks = Chunks()
        val firstRead = CompletableDeferred<Unit>()
        val cancelled = CompletableDeferred<Unit>()
        private fun respond(url: String, body: ByteArray?): String? = when {
            "/x/player/playurl?" in url -> {
                check("cid=$cid" in url) { "分 P 错误" }
                """{"code":0,"data":{"dash":{"audio":[{"id":30216,"baseUrl":"$audioUrl"}]}}}"""
            }
            "/x/player/" in url || "/x/v2/dm/" in url -> """{"code":0,"data":{"subtitle":{"subtitles":[]}}}"""
            url == "https://speech.test/v1/audio/transcriptions" -> {
                uploads++
                val content = checkNotNull(body).decodeToString()
                check("RIFF" in content && "whisper-1" in content)
                """{"text":"测试转写。","segments":[{"start":0,"end":1,"text":"测试转写。"}]}"""
            }
            else -> null
        }
        val replay = Replay(::asset, { url, body ->
            if (permitted(url)) authenticated.add(url.substringBefore('?'))
            respond(url, body)
        }) { yield() }
        val transcripts = mutableMapOf<String, String>()
        fun chatTranscript(dispatcher: CoroutineDispatcher): ChatTranscript = { video ->
            if (!video.transcribe) transcripts[video.key] else {
                val engine = CoreReader(dispatcher, source, ::installPlatform)
                try {
                    engine.transcribeLink(video, snapshot, chunks)?.also { transcripts[video.key] = it }
                } finally {
                    engine.close()
                }
            }
        }

        val source: ReaderSource = object : ReaderSource by replay, AccountAwareSource {
            override fun allowBiliSessionWhen(check: (String) -> Boolean) { permitted = check }
            override fun bind(js: QuickJs, generationModel: () -> ChatModel) {
                replay.bind(js, generationModel)
                var consumed = false
                js.asyncFunction("__audioOpen") {
                    check(it.single() == """["$audioUrl"]""")
                    opened++
                    consumed = false
                }
                js.asyncFunction("__audioRead") {
                    if (opened == 1) {
                        firstRead.complete(Unit)
                        cancelled.await()
                    }
                }
                js.function("__audioClose") {
                    closed++
                    cancelled.complete(Unit)
                    Unit
                }
                js.function("__audioTake") {
                    val samples = if (consumed) 0 else 16000
                    consumed = true
                    UByteArray(samples * 4) { if (it % 4 == 3) 62u else 0u }
                }
                js.function("__audioPeak") { 0.125 }
                js.function("__winterSha256") {
                    MessageDigest.getInstance("SHA-256").digest((it.single() as UByteArray).asByteArray()).asUByteArray()
                }
            }
        }
    }

    @Test fun pastedVideoTranscribesBeforeAnswerAndCanStopRetryAndReuse() = runBlocking {
        val fixture = SpeechFixture()
        val general = SpeechFixture()
        val link = general.replay.link
        val question = Turn("这个视频的具体计划是什么？ $link")
        newSingleThreadContext("Chat").use { chat ->
            newSingleThreadContext("LinkedVideo").use { asr ->
                val reader = CoreReader(chat, general.source, ::installPlatform, TestChatArchive())
                reader.chatTranscript = fixture.chatTranscript(asr)
                try {
                    withTimeout(30000) {
                        val quote = ChatQuoteAttachment(link, sourceRole = "assistant")
                        assertTrue(reader.askGeneral("quoted", Turn("整理这段话", quote = quote)) {})
                        assertEquals(0, fixture.opened)
                        val stopped = async { reader.askGeneral("stopped", question) {} }
                        fixture.firstRead.await()
                        reader.stop()
                        assertFalse(stopped.await())
                        assertEquals(0, fixture.uploads)
                        assertTrue(fixture.transcripts.isEmpty())
                        assertTrue(reader.askGeneral("first", question) {})
                        assertTrue(general.replay.messages.toString().contains("测试转写"))
                        assertTrue(general.replay.messages.toString().contains("具体计划是什么"))
                        assertEquals(1, fixture.transcripts.size)
                        assertTrue(reader.askGeneral("again", Turn(link)) {})
                        assertTrue(general.replay.messages.toString().contains("测试转写"))
                        assertEquals(2, fixture.opened)
                        assertEquals(2, fixture.closed)
                        assertEquals(1, fixture.uploads)
                        assertTrue(fixture.authenticated.isEmpty())
                    }
                } finally {
                    reader.close()
                }
            }
        }
    }

    private fun twoPages(url: String, body: ByteArray?) = when {
        "/x/web-interface/view" in url -> """
            {"code":0,"data":{"bvid":"BV1mAam6tEL8","aid":117370433574328,"title":"双分 P 样本",
              "pages":[{"cid":42393338874,"page":1,"part":"原视频","duration":461},
                       {"cid":42393338875,"page":2,"part":"补充材料","duration":12}]}}
        """.trimIndent()
        "cid=42393338875" in url -> """{"code":0,"data":{"subtitle":{"subtitles":[]}}}"""
        else -> null
    }

    @Test fun linkedPageInVideoChatKeepsTheOriginalReaderAndItsTrack() = runBlocking {
        val current = Replay(::asset, ::twoPages) { yield() }
        val speech = SpeechFixture("42393338875")
        speech.cancelled.complete(Unit)
        newSingleThreadContext("Chat").use { chat ->
            newSingleThreadContext("LinkedVideo").use { asr ->
                val reader = CoreReader(chat, current, ::installPlatform)
                reader.chatTranscript = speech.chatTranscript(asr)
                try {
                    val original = reader.open()
                    val track = original.tracks.first()
                    val question = Turn("比较两集 【av42】-哔哩哔哩 " + current.link + "?p=2")
                    assertTrue(reader.ask(question, track, 0) {})
                    assertTrue(current.messages.toString().contains("测试转写"))
                    assertEquals(original.clipKey, reader.clipKey)
                    assertEquals(setOf("bilibili|BV1mAam6tEL8|42393338875"), speech.transcripts.keys)
                    assertTrue(reader.ask(Turn("继续讨论第一集 " + current.link), track, 0) {})
                    assertTrue(current.messages.toString().contains("中文第1段"))
                    assertFalse(current.messages.toString().contains("测试转写"))
                    assertEquals(1, speech.uploads)
                } finally {
                    reader.close()
                }
            }
        }
    }

    @Test fun emptyTrackCanStopRetryAndShare() = runBlocking {
        val fixture = SpeechFixture()
        newSingleThreadContext("ASR").use { dispatcher ->
            val reader = CoreReader(dispatcher, fixture.source, ::installPlatform)
            try {
                withTimeout(30000) {
                    val missing = runCatching { reader.open() }.exceptionOrNull()
                    check(missing is SubtitleUnavailable && missing.asrEligible) { "缺少转写入口 $missing" }
                    assertEquals(0, fixture.opened)
                    fixture.authenticated.clear()
                    val task = async { reader.transcribe(snapshot) {} }
                    fixture.firstRead.await()
                    reader.stop()
                    assertNull(task.await())
                    val frames = mutableListOf<TranscriptionFrame>()
                    val video = checkNotNull(reader.transcribeWithPreview(snapshot, fixture.chunks) { frames.add(it) })
                    assertEquals("https://i0.hdslb.com/bfs/archive/offline-sample.jpg", video.coverUrl)
                    val track = video.tracks.single()
                    assertEquals("语音转写", track.label)
                    assertTrue(track.timestampsReliable)
                    assertTrue(video.summaryText(track).contains("[00:00] 测试转写"))
                    val preview = frames.last()
                    assertTrue(preview.message.contains("已转写"))
                    assertEquals(video.clipKey, preview.attempt.clipKey)
                    assertEquals(video.url, preview.attempt.videoUrl)
                    assertEquals(1, preview.completed)
                    assertEquals(1, preview.total)
                    assertEquals(1.0, checkNotNull(preview.fraction), 0.0)
                    assertTrue(preview.cues.any { it.content.contains("测试转写") })
                    assertEquals(2, fixture.opened)
                    assertEquals(2, fixture.closed)
                    assertEquals(1, fixture.uploads)
                    assertEquals(1, fixture.chunks.stored.size)

                    val playback = "https://api.bilibili.com/x/player/playurl"
                    assertEquals(listOf(playback, playback), fixture.authenticated)

                    // 模拟已写入分片但进程在保存完整字幕前退出。
                    val resumed = CoreReader(dispatcher, fixture.source, ::installPlatform)
                    try {
                        assertTrue(runCatching { resumed.open() }.exceptionOrNull() is SubtitleUnavailable)
                        fixture.authenticated.clear()
                        val unconfirmed = RecognitionSnapshot(snapshot.service)
                        val retried = mutableListOf<TranscriptionFrame>()
                        val recovered = checkNotNull(resumed.transcribeWithPreview(unconfirmed, fixture.chunks) { retried.add(it) })
                        assertNotSame(preview.attempt, retried.last().attempt)
                        assertEquals(preview.cues, retried.last().cues)
                        assertTrue(retried.last().message.contains("已复用 1 片"))
                        assertTrue(fixture.authenticated.isEmpty())
                        assertEquals(track.cues, recovered.tracks.single().cues)
                        assertTrue(recovered.tracks.single().timestampsReliable)
                        assertEquals(1, fixture.chunks.stored.size)
                        assertEquals(1, fixture.uploads)
                    } finally {
                        resumed.close()
                    }
                    val reopened = CoreReader(dispatcher, fixture.source, ::installPlatform)
                    try {
                        assertTrue(runCatching { reopened.open() }.exceptionOrNull() is SubtitleUnavailable)
                        val restored = reopened.restoreTranscription(checkNotNull(reader.transcription))
                        assertEquals(video.summaryText(track), restored.summaryText(restored.tracks.single()))
                        assertTrue(restored.tracks.single().timestampsReliable)
                        assertEquals(video.coverUrl, restored.coverUrl)
                        assertEquals(3, fixture.opened)
                    } finally {
                        reopened.close()
                    }
                    val updated = CoreReader(dispatcher, Replay(::asset) { yield() }, ::installPlatform)
                    try {
                        val publicVideo = updated.open()
                        // 回放服务会检查非中文轨请求中是否带有 EN-1。
                        val data = checkNotNull(reader.transcription).replace("测试转写", "EN-1")
                        val combined = updated.restoreTranscription(data, publicVideo)
                        assertEquals(publicVideo.tracks, combined.tracks.dropLast(1))
                        val old = combined.tracks.single { it.code == track.code }
                        assertTrue(old.timestampsReliable)
                        val overview = checkNotNull(updated.summarize(old) {})
                        assertTrue(updated.ask(Turn("附近的原文"), old, 0, overview = overview) {})
                        val legacy = JsonObject(data.asObject() - "timestampsReliable")
                        val restored = updated.restoreTranscription(legacy.toString(), updated.open())
                        assertFalse(restored.tracks.single { it.code == track.code }.timestampsReliable)
                        assertEquals(1, fixture.uploads)
                    } finally {
                        updated.close()
                    }
                }
            } finally {
                reader.close()
            }
        }
    }
}
