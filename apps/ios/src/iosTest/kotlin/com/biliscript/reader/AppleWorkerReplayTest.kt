@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.biliscript.reader

import kotlinx.coroutines.runBlocking
import kotlin.test.Test
import platform.Foundation.*

class AppleWorkerReplayTest {
    private val root = checkNotNull(NSProcessInfo.processInfo.environment["BILISCRIPT_IOS_DIR"] as? String)
    private fun read(path: String) = checkNotNull(
        NSString.stringWithContentsOfFile("$root/$path", encoding = NSUTF8StringEncoding, error = null)
    ) { "无法读取离线回放文件 $path" }
    private fun asset(name: String) = read("sample/$name")

    @Test fun firstDeltaThenCancelDiscardsLateChunkAndRetryCompletesOnce() = runBlocking {
        val sample = StreamFixture(read("../../tests/fixtures/mobile-replay/stream.json").asObject())
        verifyStreamReplay(sample, ::asset, ::installAppleBindings)
    }

    @Test fun cancelPartSearchThenRetry() = runBlocking {
        verifyPartSearchCancellation(::asset, ::installAppleBindings)
    }

    @Test fun byteViewsTimersAndScriptErrorsSurviveAsyncCallbacks() = runBlocking {
        verifyRuntimeBindings(::asset, ::installAppleBindings)
    }
}
