@file:OptIn(ExperimentalUnsignedTypes::class, kotlinx.coroutines.ExperimentalCoroutinesApi::class, kotlinx.coroutines.DelicateCoroutinesApi::class)

package com.biliscript.reader

import com.dokar.quickjs.QuickJs
import com.dokar.quickjs.binding.asyncFunction
import com.dokar.quickjs.binding.function
import java.security.MessageDigest
import kotlin.io.encoding.Base64
import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Test

class TranscriptionTest {
    private val audioUrl = "https://upos-test.bilivideo.com/audio.m4s"
    private val service = ChatModel("https://speech.test/v1", "whisper-1", "fixture")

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

    @Test fun emptyTrackCanStopRetryAndShare() = runBlocking {
        val replay = Replay(::asset) { yield() }
        var opened = 0
        var closed = 0
        var uploads = 0
        val chunks = Chunks()
        val firstRead = CompletableDeferred<Unit>()
        val cancelled = CompletableDeferred<Unit>()
        val source = object : ReaderSource by replay {
            override fun loadSource() = replay.loadSource() + """
                ;(() => {
                    const {http} = biliscriptCore;
                    const request = http.request;
                    const json = value => ({ok:true, status:200, json:async () => value,
                        text:async () => JSON.stringify(value), cancel:async () => {}});
                    http.request = async options => {
                        const {url, body} = options;
                        if (url.includes("/x/player/playurl?")) {
                            if (!url.includes("cid=42393338874")) throw new Error("分 P 错误");
                            return json({code:0, data:{dash:{audio:[{id:30216, baseUrl:"$audioUrl"}]}}});
                        }
                        if (url.includes("/x/player/") || url.includes("/x/v2/dm/"))
                            return json({code:0,data:{subtitle:{subtitles:[]}}});
                        if (url === "https://speech.test/v1/audio/transcriptions") {
                            recordUpload();
                            const text = new TextDecoder().decode(body);
                            if (!text.includes("RIFF") || !text.includes("whisper-1"))
                                throw new Error("转写请求缺少 WAV 或模型");
                            return json({text:"测试转写。",segments:[{start:0,end:1,text:"测试转写。"}]});
                        }
                        return request(options);
                    };
                })();
            """.trimIndent()

            override fun bind(js: QuickJs, generationModel: () -> ChatModel) {
                replay.bind(js, generationModel)
                js.function("recordUpload") { uploads++; Unit }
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
                js.function("__winterBase64") { Base64.encode((it.single() as UByteArray).asByteArray()) }
            }
        }
        newSingleThreadContext("ASR").use { dispatcher ->
            val reader = CoreReader(dispatcher, source, ::installPlatform)
            try {
                withTimeout(30000) {
                    val missing = runCatching { reader.open() }.exceptionOrNull()
                    check(missing is SubtitleUnavailable && missing.asrEligible) { "缺少转写入口 $missing" }
                    assertEquals(0, opened)
                    val task = async { reader.transcribe(service) {} }
                    firstRead.await()
                    reader.stop()
                    assertNull(task.await())
                    val messages = mutableListOf<String>()
                    val video = checkNotNull(reader.transcribe(service, chunks) { messages.add(it) })
                    val track = video.tracks.single()
                    assertEquals("语音转写", track.label)
                    assertTrue(video.summaryText(track).contains("[00:00] 测试转写"))
                    assertTrue(messages.any { it.contains("已转写") })
                    assertEquals(2, opened)
                    assertEquals(2, closed)
                    assertEquals(1, uploads)
                    assertEquals(1, chunks.stored.size)

                    // 模拟已写入分片但进程在保存完整字幕前退出。
                    val resumed = CoreReader(dispatcher, source, ::installPlatform)
                    try {
                        assertTrue(runCatching { resumed.open() }.exceptionOrNull() is SubtitleUnavailable)
                        val recovered = checkNotNull(resumed.transcribe(service, chunks) {})
                        assertEquals(track.cues, recovered.tracks.single().cues)
                        assertEquals(1, chunks.stored.size)
                        assertEquals(1, uploads)
                    } finally {
                        resumed.close()
                    }
                    val reopened = CoreReader(dispatcher, source, ::installPlatform)
                    try {
                        assertTrue(runCatching { reopened.open() }.exceptionOrNull() is SubtitleUnavailable)
                        val restored = reopened.restoreTranscription(checkNotNull(reader.transcription))
                        assertEquals(video.summaryText(track), restored.summaryText(restored.tracks.single()))
                        assertEquals(3, opened)
                    } finally {
                        reopened.close()
                    }
                    val updated = CoreReader(dispatcher, replay, ::installPlatform)
                    try {
                        val publicVideo = updated.open()
                        // 回放服务会检查非中文轨请求中是否带有 EN-1。
                        val data = checkNotNull(reader.transcription).replace("测试转写", "EN-1")
                        val combined = updated.restoreTranscription(data, publicVideo)
                        assertEquals(publicVideo.tracks, combined.tracks.dropLast(1))
                        val old = combined.tracks.single { it.code == track.code }
                        val overview = checkNotNull(updated.summarize(old) {})
                        assertTrue(updated.ask("附近的原文", old, 0, emptyList(), overview) {})
                        assertEquals(1, uploads)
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
