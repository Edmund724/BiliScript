package com.biliscript.harmony

import com.biliscript.mobile.core.verifyMobileProtocols
import kotlin.experimental.ExperimentalNativeApi

// 回放在 N-API 后台线程执行，不能让 Kotlin 异常穿过 C 边界。
@OptIn(ExperimentalNativeApi::class)
@CName("ReplayMobileProtocols")
fun replayMobileProtocols(): String = try {
    "ok " + verifyMobileProtocols()
} catch (error: Exception) {
    "failed " + error.message
}
