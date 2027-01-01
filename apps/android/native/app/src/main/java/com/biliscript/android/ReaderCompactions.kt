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

    private val CompactionInput.target get() = Triple(clipKey, conversationId, activeSegmentId)
    private val budgets = LruCache<Triple<String, String, String?>, JsonObject>(64)
    private val limits = LruCache<Pair<String, String>, JsonObject>(32)
    private val pending = ConcurrentHashMap<Triple<String, String, String?>, Pending>()
    private val runtimes = TaskRuntimes<NativeHttp>(context, storage) { current ->
        NativeHttp.bind(this, current)
    }

    fun prepare(task: Generation) {
        if (task.conversationId != null) task.setBudgetState(budget(task.compactionInput()))
    }

    suspend fun waitForSummary(task: Generation) {
        val job = pending[task.compactionInput().target] ?: return
        select<Unit> {
            job.result.onJoin {}
            task.finished.onAwait {}
        }
    }

    private fun budget(input: CompactionInput): JsonObject {
        val local = budgets.get(input.target)
        val limit = limits.get(input.clipKey to input.conversationId)
        if (local == null) return limit ?: JsonObject(emptyMap())
        if (limit == null || local["scope"] != limit["scope"]) return local
        return JsonObject(local + limit)
    }

    fun rememberBudget(input: CompactionInput, json: String) {
        val state = parseWorkerObject(json)
        budgets.put(input.target, state)
        if (input.activeSegmentId != null && "ceiling" in state) {
            limits.put(input.clipKey to input.conversationId, JsonObject(state.filterKeys { it == "scope" || it == "ceiling" }))
        }
    }

    suspend fun awaitBackground(input: CompactionInput): Boolean {
        val target = input.target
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
        val target = input.target
        pending[target]?.let { return it.result }
        val key = input.clipKey
        val task = CompactionTask(
            clipKey = key,
            conversationId = id,
            activeSegmentId = input.activeSegmentId,
            providerId = input.providerId,
            model = input.model,
            budgetState = budget(input)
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
