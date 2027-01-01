package com.biliscript.reader

import com.biliscript.mobile.reader.VideoTopic
import com.biliscript.mobile.core.replayWorkerRound
import java.io.File
import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Test

private fun streamFixture() = StreamFixture(File("../../tests/fixtures/mobile-replay/stream.json").readText().asObject())

private fun failFirstLoad(): (String) -> String {
    var loads = 0
    return { name ->
        if (name == "biliscript-core.js" && ++loads == 1) "throw new Error('broken-worker')" else asset(name)
    }
}

class WorkerReplayTest {
    @OptIn(DelicateCoroutinesApi::class, ExperimentalCoroutinesApi::class)
    @Test fun sharedRuntimeReopensIndependentVideoAndGeneralSessions() = runBlocking {
        val worker = asset("biliscript-core.js")
        val scenario = File("build/replay.js").readText()
        newSingleThreadContext("BiliScript-Engines").use { thread ->
            withContext(thread) {
                fun create() = createJsRuntime(thread).also(::installPlatform)
                val first = replayWorkerRound(worker, scenario, 1, ::create)
                val second = replayWorkerRound(worker, scenario, 2, ::create)
                val report = File("build/reports/engine-replay.txt")
                report.parentFile.mkdirs()
                report.writeText("$first\n$second\n")
                println(first)
                println(second)
            }
        }
    }

    @Test fun firstDeltaThenCancelDiscardsLateChunkAndRetryCompletesOnce() = runBlocking {
        verifyStreamReplay(streamFixture(), ::asset, ::installPlatform)
    }

    @Test fun cancelPartSearchThenRetry() = runBlocking {
        verifyPartSearchCancellation(::asset, ::installPlatform)
    }

    @Test fun byteViewsTimersAndScriptErrorsSurviveAsyncCallbacks() = runBlocking {
        verifyRuntimeBindings(::asset, ::installPlatform)
    }

    @Test fun stoppingInsideTheFirstEventSuppressesTheRestOfTheSameChunk() = runBlocking {
        val sample = streamFixture()
        val replay = Replay(::asset, sample::response, splitStream = { ArrayDeque(listOf(it.encodeToByteArray())) }) {}
        DesktopSession(replay).use { host ->
            val track = host.reader.open().tracks.single { it.code == sample.track }
            val received = mutableListOf<String>()
            assertFalse(host.reader.ask(Turn(sample.question), track, 0) {
                received += "delta:" + it.data
                host.reader.stop(VideoTopic(host.reader.clipKey, track.code).id)
            })
            assertEquals(sample.expected("cancelled"), received + "cancelled")
            assertTrue(replay.idle)
        }
    }

    @Test fun aFailedWorkerLoadCanBeRetriedInTheSameSession() = runBlocking {
        val replay = Replay(failFirstLoad()) {}
        DesktopSession(replay).use { host ->
            val error = runCatching { host.reader.open() }.exceptionOrNull()
            assertTrue(error.toString(), "broken-worker" in error.toString())
            assertEquals(69, host.reader.open().tracks.first().cues.size)
        }
    }

    @Test fun closeDuringBlockedReadReleasesTheRequestAndPreventsReopening() = runBlocking {
        withTimeout(30_000) {
            val reading = CompletableDeferred<Unit>()
            DesktopSession {
                reading.complete(Unit)
                awaitCancellation()
            }.use { host ->
                val track = host.reader.open().tracks.first()
                val pending = async { host.reader.ask(Turn("AI"), track, 0) { fail("关闭后收到回答") } }
                reading.await()
                host.reader.close()
                assertFalse(pending.await())
                assertEquals(1, host.replay.interrupted)
                assertTrue(host.replay.idle)
                val failure = runCatching { host.reader.open() }.exceptionOrNull()
                assertEquals("阅读会话已关闭。", failure?.message)
            }
        }
    }
}
