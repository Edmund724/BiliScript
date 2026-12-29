package com.biliscript.reader

import java.io.File
import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

private class StreamFixture {
    private val data = File("../../tests/fixtures/mobile-replay/stream.json").readText().asObject()
    private val request = data.getValue("request").jsonObject
    private val response = data.getValue("response").jsonObject
    private val cuts = response.getValue("cuts").jsonArray.map { it.jsonPrimitive.int }
    val question = request.string("question")
    val track = request.string("track")
    val firstDelta = CompletableDeferred<Unit>()
    val nextRead = CompletableDeferred<Unit>()
    val cancelledRead = CompletableDeferred<Unit>()
    val lateCallback = CompletableDeferred<Unit>()
    private var reads = 0
    var opened = 0
        private set

    fun expected(name: String) = data.getValue("expected").jsonObject
        .getValue(name).jsonArray.map { it.jsonPrimitive.content }

    fun response(url: String, body: ByteArray?): String? {
        if (url != request.string("endpoint")) return null
        val payload = checkNotNull(body).decodeToString().asObject()
        check(payload.string("model") == request.string("model") && payload.getValue("stream").jsonPrimitive.boolean)
        check(question in payload.getValue("messages").jsonArray.last().toString())
        opened++
        return response.string("sse")
    }

    fun split(sse: String): ArrayDeque<ByteArray> {
        val bytes = sse.encodeToByteArray()
        val boundaries = listOf(0) + cuts + bytes.size
        return ArrayDeque(boundaries.zipWithNext { start, end ->
            require(end > start)
            bytes.copyOfRange(start, end)
        })
    }

    // 前两块拼成首个事件。让下一块在取消已经到达 HTTP 层后才返回。
    suspend fun read(reply: Int) {
        if (reply != 1 || ++reads != 3) return
        nextRead.complete(Unit)
        try {
            awaitCancellation()
        } finally {
            cancelledRead.complete(Unit)
            withContext(NonCancellable) { lateCallback.await() }
        }
    }
}

class WorkerReplayTest {
    @Test fun firstDeltaThenCancelDiscardsLateChunkAndRetryCompletesOnce() = runBlocking {
        withTimeout(30_000) {
            val sample = StreamFixture()
            val replay = Replay(::asset, sample::response, splitStream = sample::split, nextFrame = sample::read)
            DesktopSession(replay).use { host ->
                val track = host.reader.open().tracks.single { it.code == sample.track }
                val turn = Turn(sample.question)
                val cancelled = mutableListOf<String>()
                val pending = async {
                    host.reader.ask(turn, track, 0) {
                        assertEquals("token", it.eventType)
                        cancelled += "delta:" + it.data
                        sample.firstDelta.complete(Unit)
                    }
                }
                try {
                    sample.firstDelta.await()
                    sample.nextRead.await()
                    host.reader.stop()
                    sample.cancelledRead.await()
                } finally {
                    sample.lateCallback.complete(Unit)
                }
                assertFalse(pending.await())
                assertEquals(1, replay.interrupted)
                assertTrue(replay.idle)
                val retry = mutableListOf<String>()
                assertTrue(host.reader.ask(turn, track, 0) {
                    assertEquals("token", it.eventType)
                    retry += "delta:" + it.data
                })
                assertEquals(2, sample.opened)
                assertEquals(sample.expected("cancelled"), cancelled + "cancelled")
                assertEquals(sample.expected("retry"), retry + "done")
                assertTrue(replay.idle)
            }
        }
    }
}
