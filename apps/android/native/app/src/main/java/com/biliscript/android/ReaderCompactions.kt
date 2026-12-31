package com.biliscript.android

import android.content.Context
import android.util.LruCache
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.encodeToJsonElement

internal class ReaderCompactions(
    context: Context,
    storage: NativeStorage,
    private val http: NativeHttp,
    private val scope: CoroutineScope,
    private val access: Mutex,
    private val evaluate: suspend (String, String, String) -> String
) {
    private class Pending(val network: NativeHttp, val result: Deferred<Boolean>, val manual: Boolean)

    // 每轮生成都会重建 QuickJS 模块，跨轮仅保留共享核心返回的用量校准数据。
    private val budgets = LruCache<String, JsonObject>(64)
    private val pending = ConcurrentHashMap<Pair<String, String?>, Pending>()
    private val runtimes = TaskRuntimes<NativeHttp>(context, storage) { current ->
        NativeHttp.bind(this, current)
    }

    suspend fun prepare(task: Generation) {
        val id = task.conversationId ?: return
        if (task.activeSegmentId == null) waitForSummary(task)
        task.setBudgetState(budgets.get(id) ?: JsonObject(emptyMap()))
    }

    suspend fun waitForSummary(task: Generation) {
        val id = task.conversationId ?: return
        val job = pending[id to task.activeSegmentId] ?: return
        select<Unit> {
            job.result.onJoin {}
            task.finished.onAwait {}
        }
    }

    fun rememberBudget(id: String, json: String) {
        budgets.put(id, parseWorkerObject(json))
    }

    suspend fun awaitBackground(input: CompactionInput): Boolean {
        val target = input.conversationId to input.activeSegmentId
        val job = pending[target]?.takeUnless { it.manual } ?: return false
        val compressed = job.result.await()
        pending.remove(target, job)
        return compressed
    }

    suspend fun patch(input: CompactionInput, anchor: JsonObject): Boolean = access.withLock {
        evaluate(
            WorkerScript.call("biliscriptCore.reader.history.patchSummaryAnchor"),
            "无法保存对话摘要，请检查设备存储空间后重试。",
            buildJsonArray {
                add(JsonPrimitive(input.clipKey))
                add(JsonPrimitive(input.conversationId))
                add(anchor)
                input.activeSegmentId?.let { add(JsonPrimitive(it)) }
            }.toJsonText()
        ) == "true"
    }

    // 由持有 runtimeAccess 的调用方登记。网络请求在独立引擎执行，不占用历史读写锁。
    fun schedule(input: CompactionInput, manual: Boolean): Deferred<Boolean> {
        val id = input.conversationId
        val target = id to input.activeSegmentId
        pending[target]?.let { return it.result }
        val key = input.clipKey
        val task = CompactionTask(
            clipKey = key,
            conversationId = id,
            activeSegmentId = input.activeSegmentId,
            providerId = input.providerId,
            model = input.model,
            budgetState = budgets.get(id) ?: JsonObject(emptyMap())
        )
        val network = http.fork()
        val result = scope.async(start = CoroutineStart.LAZY) {
            val raw = runtimes.evaluate(network, """
                (async () => {
                    const [task, mode] = JSON.parse(__winterInput());
                    const config = await biliscriptCore.generationConfig(task);
                    const anchor = await biliscriptCore.compactConversation(task, config, mode);
                    return JSON.stringify(anchor);
                })()
            """, buildJsonArray {
                add(workerJson.encodeToJsonElement(task))
                add(JsonPrimitive(if (manual) "manual" else "background"))
            }.toJsonText())
            val anchor = parseWorkerElement(raw)
            anchor is JsonObject && patch(input, anchor)
        }
        val job = Pending(network, result, manual)
        pending[target] = job
        result.invokeOnCompletion {
            pending.remove(target, job)
            network.close()
        }
        result.start()
        return result
    }

    fun cancel() {
        pending.values.forEach {
            it.network.close()
            it.result.cancel()
        }
    }

    suspend fun close() = runtimes.close()
}
