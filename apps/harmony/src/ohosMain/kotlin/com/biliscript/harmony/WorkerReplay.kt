@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class, kotlin.experimental.ExperimentalNativeApi::class)

package com.biliscript.harmony

import com.biliscript.mobile.core.replayWorkerRound
import kotlinx.cinterop.COpaquePointer
import kotlinx.cinterop.reinterpret
import kotlinx.coroutines.runBlocking

@CName("ReplayWorkerRound")
fun replayRound(vm: COpaquePointer, segments: COpaquePointer, worker: String, scenario: String, round: Int): String = try {
    runBlocking {
        val environments = mutableListOf<JsvmRuntime>()
        val result = replayWorkerRound(worker, scenario, round) {
            val js = JsvmRuntime(vm.reinterpret())
            try {
                js.nativeFunction("__winterSegments", segments.reinterpret())
                environments += js
                js
            } catch (error: Throwable) {
                js.close()
                throw error
            }
        }
        val live = environments.count { !it.closed }
        check(environments.size == 2 && live == 0) { "创建了 ${environments.size} 个 JSVM 环境，仍有 $live 个未释放" }
        "ok live=$live $result"
    }
} catch (error: Throwable) {
    "failed ${error.message}"
}
