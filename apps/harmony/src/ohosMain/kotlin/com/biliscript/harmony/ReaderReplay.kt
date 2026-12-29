@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class, kotlin.experimental.ExperimentalNativeApi::class)

package com.biliscript.harmony

import kotlinx.cinterop.COpaquePointer
import kotlinx.coroutines.runBlocking

@CName("ReplayReader")
fun replayReader(
    segments: COpaquePointer,
    worker: String,
    directory: String,
    bundle: String,
    scenario: String,
    phase: String
): String = try {
    harmonyRegisterSegments(segments)
    require(phase == "seed" || phase == "verify")
    runBlocking {
        when (scenario) {
            "Analysis" -> replayAnalysis(worker, directory, bundle)
            "Chat" -> replayHarmonyChat(worker, directory, bundle, phase)
            "Settings" -> replayHarmonySettings(directory, bundle, worker, phase)
            "Transcription" -> replayTranscription(segments, worker, directory, bundle, phase)
            else -> error("未知阅读器回放")
        }
    }
} catch (failure: Throwable) {
    // 异常消息可能包含第三方响应或请求参数，日志只记录类型和出错位置。
    val frame = failure.getStackTrace().firstOrNull { "com.biliscript.harmony" in it }
    "failed $phase ${failure::class.simpleName} ${frame.orEmpty().take(180)}"
}
