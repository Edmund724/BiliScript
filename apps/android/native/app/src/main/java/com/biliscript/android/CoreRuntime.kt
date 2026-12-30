package com.biliscript.android

import android.content.Context
import android.content.res.AssetManager
import com.biliscript.mobile.core.JsRuntimePort
import com.biliscript.mobile.reader.matchPartSubtitles
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

internal class CoreRuntime(
    context: Context,
    private val storage: NativeStorage? = null,
    private val isolatedTasks: Boolean = false,
    private val session: Session? = null,
    private val bind: JsRuntimePort.() -> Unit = {}
) {
    class Session(val http: NativeHttp, val invalidate: () -> Unit)

    private companion object {
        private var source: String? = null

        @Synchronized
        fun worker(assets: AssetManager): String = source ?: assets.open("biliscript-core.js").bufferedReader().use {
            // 每个引擎只编译一次。重新执行打包的 IIFE 可隔离任务间的模块缓存和定时器。
            "globalThis.__winterStart = () => {\n${it.readText()}\n};\n__winterStart()"
        }.also { source = it }
    }

    private val assets = context.applicationContext.assets
    private var input: String? = null
    private val dispatcher = Executors.newSingleThreadExecutor { work ->
        Thread(work, "BiliScript-QuickJS")
    }.asCoroutineDispatcher()
    private val scope = CoroutineScope(dispatcher + SupervisorJob())
    private val mutex = Mutex()
    private var engine: JsRuntimePort? = null
    private var result: String? = null
    @Volatile
    private var closed = false
    private var wake: Job? = null
    private var generation = 0

    suspend fun evaluate(script: String, json: String? = null): String {
        check(!closed) { "QuickJS 运行时已关闭" }
        return withContext(dispatcher) {
            mutex.withLock {
                check(!closed) { "QuickJS 运行时已关闭" }
                if (session == null) execute(script, json)
                else session.http.runSessionCommand {
                    // 共享引擎取消时仍需执行 JS 的 finally；独立检索引擎可直接销毁。
                    withContext(NonCancellable) { execute(script, json) }
                }
            }
        }
    }

    private suspend fun execute(script: String, json: String?): String {
        val js = engine ?: start().also { engine = it }
        try {
            input = json
            // quickjs-kt drains jobs but converts the Promise itself to a diagnostic string.
            js.evaluate("void __winterEvaluate(() => (\n$script\n)).then(__winterResolve)", "evaluate.js")
            if (isolatedTasks) {
                storage?.unbind(js)
                js.evaluate("__winterStart()", "biliscript-core.js")
            }
            return checkNotNull(result) { "QuickJS 表达式未返回字符串" }
        } catch (error: CancellationException) {
            wake?.cancel()
            engine = null
            session?.invalidate?.invoke()
            dispose(js)
            throw error
        } finally {
            input = null
            result = null
        }
    }

    private suspend fun start(): JsRuntimePort {
        val js = createJsRuntime(dispatcher)
        try {
            js.function("__winterResolve") { args -> result = args.single() as? String }
            js.function("__winterInput") { checkNotNull(input) }
            js.asyncFunction("__matchPartSubtitles") { args -> matchPartSubtitles(args.single() as String) }
            js.installWinterBindings()
            js.installTimers()
            storage?.bind(js)
            session?.http?.bind(js)
            js.bind()
            js.evaluate(worker(assets), "biliscript-core.js")
            return js
        } catch (error: Throwable) {
            dispose(js)
            throw error
        }
    }

    private fun dispose(js: JsRuntimePort) {
        // 取消 evaluate 会直接销毁引擎，JS 的 finally 此时可能没有机会释放锁。
        storage?.unbind(js)
        js.close()
    }

    private fun JsRuntimePort.installTimers() {
        // quickjs-kt waits for every async binding. Detached timers must wake the idle runtime separately.
        function("__winterSchedule") { args ->
            val milliseconds = (args[0] as Number).toLong()
            val evaluating = args[1] as Boolean
            val token = ++generation
            wake?.cancel()
            wake = if (milliseconds < 0 || (isolatedTasks && !evaluating)) null else scope.launch {
                delay(milliseconds)
                if (!evaluating && token == generation) {
                    wake = null
                    try {
                        this@installTimers.evaluate("__winterTick()", "timer.js")
                    } catch (cancelled: CancellationException) {
                        throw cancelled
                    } catch (_: Exception) {
                        // Detached callbacks have no caller. Raw JS exceptions may contain input or credentials.
                    }
                }
            }
            token
        }
        asyncFunction("__winterWait") { args ->
            val token = (args[0] as Number).toInt()
            if (token == generation) wake?.join()
            token == generation
        }
    }

    suspend fun close() = withContext(NonCancellable) {
        mutex.withLock {
            if (closed) return@withLock
            closed = true
            try {
                withContext(dispatcher) {
                    scope.cancel()
                    engine?.let(::dispose)
                    engine = null
                }
            } finally {
                dispatcher.close()
            }
        }
    }
}

// 仅保留一个空闲引擎。不同视频可并发执行，任务取消或异常时不回收其引擎。
internal class TaskRuntimes<T : Any>(
    private val context: Context,
    private val storage: NativeStorage?,
    private val bind: JsRuntimePort.(() -> T) -> Unit
) {
    private inner class Worker {
        var task: T? = null
        val runtime = CoreRuntime(context, storage, isolatedTasks = true) {
            this@TaskRuntimes.bind(this) { checkNotNull(task) }
        }
    }

    private val idle = AtomicReference<Worker?>()

    suspend fun evaluate(task: T, script: String, json: String): String {
        val worker = idle.getAndSet(null) ?: Worker()
        worker.task = task
        var completed = false
        try {
            return worker.runtime.evaluate(script, json).also { completed = true }
        } finally {
            worker.task = null
            if (!completed || !idle.compareAndSet(null, worker)) worker.runtime.close()
        }
    }

    suspend fun close() {
        idle.getAndSet(null)?.runtime?.close()
    }
}
