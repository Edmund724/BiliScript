@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class, kotlin.experimental.ExperimentalNativeApi::class)

package com.biliscript.harmony

import com.biliscript.mobile.reader.MemoryStorage
import kotlin.time.TimeSource
import kotlin.uuid.Uuid
import kotlinx.cinterop.COpaquePointer
import kotlinx.cinterop.reinterpret
import kotlinx.coroutines.*

@CName("ReplayNetwork")
fun replayNetwork(vm: COpaquePointer, segments: COpaquePointer, worker: String, scenario: String, phase: String): String {
    val asset = ServiceAsset("replay.model")
    var stage = phase
    return try {
        if (phase == "seed") {
            asset.save(sampleService, Uuid.random().toString())
            return "ok seed"
        }
        check(phase == "verify")
        stage = "restore"
        val original = checkNotNull(asset.reference(sampleService))
        val secret = checkNotNull(asset.resolve(sampleService, original))
        check(secret.isNotEmpty() && secret != original)
        val js = JsvmRuntime(vm.reinterpret())
        lateinit var old: RcpCall
        lateinit var late: ByteArray
        runBlocking {
            val http = HarmonyHttp(this, asset)
            try {
                js.nativeFunction("__winterSegments", segments.reinterpret())
                val start = TimeSource.Monotonic.markNow()
                var timer = CompletableDeferred<Unit>()
                var generation = 0
                var delayMs = -1L
                js.function("__winterNow") { start.elapsedNow().inWholeMicroseconds / 1000.0 }
                js.function("__winterSchedule") {
                    timer.complete(Unit)
                    timer = CompletableDeferred()
                    delayMs = (it.first() as Number).toLong()
                    ++generation
                }
                js.asyncFunction("__winterWait") {
                    val token = (it.single() as Number).toInt()
                    if (token == generation) withTimeoutOrNull(delayMs) { timer.await() }
                    token == generation
                }
                var verified = false
                js.define("__network") {
                    function("origin") { sampleOrigin }
                    function("reference") { original }
                    function("stage") { stage = it.single() as String }
                    function("hold") { old = http.pending() }
                    function("late") {
                        late = it.single() as ByteArray
                        check(!old.receive(late))
                    }
                    function("replace") {
                        val other = "$sampleOrigin/v2"
                        val next = asset.save(other, Uuid.random().toString())
                        check(asset.resolve(sampleService, original) == null && asset.resolve(other, original) == null)
                        check(asset.resolve(other, next) != null)
                        asset.remove()
                        check(asset.reference(other) == null && asset.resolve(other, next) == null)
                        val renewed = asset.save(sampleService, Uuid.random().toString())
                        check(renewed != original && asset.resolve(sampleService, original) == null)
                        asset.remove()
                        check(asset.resolve(sampleService, renewed) == null)
                    }
                    function("done") { verified = true }
                }
                http.install(js)
                MemoryStorage().bind(js)
                stage = "load"
                withTimeout(30000) {
                    js.evaluate(scenario, "network.js")
                    js.evaluate(worker, "biliscript-core.js")
                    js.evaluate("void __winterEvaluate(runNetwork).then(__network.done, networkFailure)", "network-test.js")
                }
                check(verified)
                old = http.pending()
            } finally {
                http.close()
                js.close()
            }
        }
        check(js.closed && !old.receive(late))
        "ok verify restored=1 revoked=1 cancelled=1 retry=1 timeout=1 late_dropped=2 live=0"
    } catch (failure: Throwable) {
        // 网络和脚本异常可能包含请求数据，只报告样本步骤与系统码。
        val code = failure.message?.takeIf { it.matches(Regex("(Asset|RCP) [0-9]+")) }.orEmpty()
        "failed $stage $code"
    } finally {
        if (phase == "verify" && runCatching { asset.remove() }.isFailure) return "failed cleanup"
    }
}
