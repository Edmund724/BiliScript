package com.biliscript.harmony

import com.biliscript.mobile.core.verifyReadingFlowReplay
import kotlin.experimental.ExperimentalNativeApi
import kotlinx.coroutines.runBlocking

// 回放在 N-API 后台线程执行，不能让 Kotlin 异常穿过 C 边界。
@OptIn(ExperimentalNativeApi::class)
@CName("ReplayReadingFlow")
fun replayReadingFlow(): String = try {
    runBlocking { "ok " + verifyReadingFlowReplay() }
} catch (error: Throwable) {
    "failed " + error.message
}
