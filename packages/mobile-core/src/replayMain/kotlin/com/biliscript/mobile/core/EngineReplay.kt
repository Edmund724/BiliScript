package com.biliscript.mobile.core

import com.biliscript.mobile.reader.MemoryStorage
import kotlinx.coroutines.*
import kotlin.time.TimeSource

private class ReplaySession(val id: String, engine: JsRuntimePort) {
    private var runtime: JsRuntimePort? = engine
    private val blocked = CompletableDeferred<String>()
    private val cancelled = CompletableDeferred<String>()
    private var output: String? = null
    private var failure: String? = null
    private var delayMs = -1L

    private fun install(js: JsRuntimePort) {
        val storage = MemoryStorage()
        storage.bind(js)
        val start = TimeSource.Monotonic.markNow()
        var generation = 0
        var changed = CompletableDeferred<Unit>()
        js.function("__winterNow") { start.elapsedNow().inWholeMicroseconds / 1000.0 }
        js.function("__winterSchedule") { args ->
            changed.complete(Unit)
            changed = CompletableDeferred()
            delayMs = (args.first() as Number).toLong()
            ++generation
        }
        js.asyncFunction("__winterWait") { args ->
            val token = (args.single() as Number).toInt()
            if (token == generation) withTimeoutOrNull(delayMs) { changed.await() }
            token == generation
        }
        js.define("__replay") {
            function("id") { id }
            function("cacheEmpty") { storage.metadata().isEmpty() }
            function("echo") { it.single() as ByteArray }
            function("resolve") { output = it.single() as String }
            function("reject") { failure = it.single() as String }
            function("cancel") { check(cancelled.complete(it.single() as String)) }
        }
        js.asyncFunction("__replayRead") { args ->
            val bytes = args[1] as ByteArray
            if (args[2] == true) {
                val request = args[0] as String
                check(blocked.complete(request))
                check(cancelled.await() == request)
            }
            bytes
        }
        js.asyncFunction("__replayBlocked") { blocked.await() }
        js.asyncFunction("__replayFail") {
            yield()
            error("host-error")
        }
    }

    private suspend fun evaluate(expression: String): String {
        output = null
        failure = null
        checkNotNull(runtime).evaluate("""
            void __winterEvaluate(async () => { $expression })
              .then(__replay.resolve, error => __replay.reject(String(error)))
        """, "session.js")
        failure?.let { error(it) }
        return checkNotNull(output) { "$id 未完成回放" }
    }

    suspend fun run(worker: String, scenario: String, round: Int): String {
        val js = checkNotNull(runtime)
        install(js)
        js.evaluate(scenario, "replay.js")
        js.evaluate(worker, "biliscript-core.js")
        val scriptError = runCatching { js.evaluate("throw new Error('replay-error')", "error.js") }.exceptionOrNull()
        check("replay-error" in scriptError?.message.orEmpty()) { "$id 脚本错误为 $scriptError" }
        val rejected = runCatching { evaluate("await __replayFail()") }.exceptionOrNull()
        check("host-error" in rejected?.message.orEmpty()) { "$id 异步错误为 $rejected" }
        val kind = id.substringBefore('-')
        val summary = evaluate("return startReplay('$kind', $round)")
        check(summary.startsWith("ok id=$id ") && blocked.isCompleted && cancelled.isCompleted && delayMs < 0)
        return "$summary timers=0 errors=replay-error,host-error"
    }

    suspend fun readId(): String? = runtime?.evaluate("__replay.id()", "session-id.js")

    fun close() {
        runtime?.close()
        runtime = null
    }
}

internal suspend fun replayWorkerRound(
    worker: String, scenario: String, round: Int, create: () -> JsRuntimePort
): String = withTimeout(30_000) {
    val video = ReplaySession("video-$round", create())
    val first: String
    val second: String
    val general: ReplaySession
    try {
        general = ReplaySession("general-$round", create())
        try {
            val pending = async { video.run(worker, scenario, round) }
            second = general.run(worker, scenario, round)
            first = pending.await()
            check(video.readId() == video.id && general.readId() == general.id)
        } finally {
            general.close()
        }
        check(video.readId() == video.id)
    } finally {
        video.close()
    }
    val dropped = listOf(video, general).count { it.readId() == null }
    check(dropped == 2) { "已关闭的会话仍交付了回调" }
    "late_dropped=$dropped video=[$first] general=[$second]"
}
