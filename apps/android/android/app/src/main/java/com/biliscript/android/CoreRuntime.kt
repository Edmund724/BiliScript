package com.biliscript.android

import android.content.Context
import com.dokar.quickjs.QuickJs
import com.dokar.quickjs.QuickJsException
import com.dokar.quickjs.binding.asyncFunction
import com.dokar.quickjs.binding.function
import java.util.concurrent.Executors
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
    private val bind: QuickJs.() -> Unit = {}
) {
    private val assets = context.applicationContext.assets
    private val dispatcher = Executors.newSingleThreadExecutor { work ->
        Thread(work, "BiliScript-QuickJS")
    }.asCoroutineDispatcher()
    private val scope = CoroutineScope(dispatcher + SupervisorJob())
    private val mutex = Mutex()
    private var engine: QuickJs? = null
    private var result: String? = null
    @Volatile
    private var closed = false
    private var wake: Job? = null
    private var generation = 0

    suspend fun evaluate(script: String): String {
        check(!closed) { "QuickJS 运行时已关闭" }
        return withContext(dispatcher) {
            mutex.withLock {
                check(!closed) { "QuickJS 运行时已关闭" }
                val js = engine ?: start().also { engine = it }
                try {
                    // quickjs-kt drains jobs but converts the Promise itself to a diagnostic string.
                    js.evaluate<Any?>("void __winterEvaluate(() => (\n$script\n)).then(__winterResolve)")
                    checkNotNull(result) { "QuickJS 表达式未返回字符串" }
                } catch (error: CancellationException) {
                    wake?.cancel()
                    engine = null
                    dispose(js)
                    throw error
                } finally {
                    result = null
                }
            }
        }
    }

    private suspend fun start(): QuickJs {
        val js = QuickJs.create(dispatcher)
        try {
            js.function("__winterResolve") { args -> result = args.single() as? String }
            js.installWinterBindings()
            js.installTimers()
            storage?.bind(js)
            js.bind()
            val worker = assets.open("biliscript-core.js").bufferedReader().use { it.readText() }
            js.evaluate<Any?>(worker, filename = "biliscript-core.js")
            return js
        } catch (error: Throwable) {
            dispose(js)
            throw error
        }
    }

    private fun dispose(js: QuickJs) {
        // 取消 evaluate 会直接销毁引擎，JS 的 finally 此时可能没有机会释放锁。
        storage?.unbind(js)
        js.close()
    }

    private fun QuickJs.installTimers() {
        // quickjs-kt waits for every async binding. Detached timers must wake the idle runtime separately.
        function("__winterSchedule") { args ->
            val milliseconds = (args[0] as Number).toLong()
            val evaluating = args[1] as Boolean
            val token = ++generation
            wake?.cancel()
            wake = if (milliseconds < 0) null else scope.launch {
                delay(milliseconds)
                if (!evaluating && token == generation) {
                    wake = null
                    try {
                        evaluate("__winterTick()")
                    } catch (_: QuickJsException) {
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
