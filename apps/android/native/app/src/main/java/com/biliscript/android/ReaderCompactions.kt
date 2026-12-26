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
import org.json.JSONArray
import org.json.JSONObject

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
    private val budgets = LruCache<String, JSONObject>(64)
    private val pending = ConcurrentHashMap<String, Pending>()
    private val runtimes = TaskRuntimes<NativeHttp>(context, storage) { current ->
        NativeHttp.bind(this, current)
    }

    suspend fun prepare(task: Generation) {
        val id = task.conversationId ?: return
        pending[id]?.let { job ->
            select<Unit> {
                job.result.onJoin {}
                task.finished.onAwait {}
            }
        }
        task.input.put("budgetState", budgets.get(id) ?: JSONObject())
    }

    fun rememberBudget(id: String, json: String) {
        budgets.put(id, JSONObject(json))
    }

    suspend fun awaitBackground(id: String): Boolean {
        val job = pending[id]?.takeUnless { it.manual } ?: return false
        val compressed = job.result.await()
        pending.remove(id, job)
        return compressed
    }

    suspend fun patch(key: String, id: String, anchor: JSONObject): Boolean = access.withLock {
        evaluate(
            "biliscriptCore.reader.history.patchSummaryAnchor(...JSON.parse(__winterInput())).then(JSON.stringify)",
            "无法保存对话摘要，请检查设备存储空间后重试。",
            JSONArray().put(key).put(id).put(anchor).toString()
        ) == "true"
    }

    // 由持有 runtimeAccess 的调用方登记。网络请求在独立引擎执行，不占用历史读写锁。
    fun schedule(input: JSONObject, manual: Boolean): Deferred<Boolean> {
        val id = input.getString("conversationId")
        pending[id]?.let { return it.result }
        val key = input.getString("clipKey")
        val task = JSONObject()
            .put("kind", "chat").put("clipKey", key).put("conversationId", id)
            .put("providerId", input.opt("providerId")).put("model", input.opt("model"))
            .put("budgetState", budgets.get(id) ?: JSONObject())
        val network = http.fork()
        val result = scope.async(start = CoroutineStart.LAZY) {
            val raw = runtimes.evaluate(network, """
                (async () => {
                    const [task, mode] = JSON.parse(__winterInput());
                    const config = await biliscriptCore.generationConfig(task);
                    const anchor = await biliscriptCore.compactConversation(task, config, mode);
                    return JSON.stringify(anchor);
                })()
            """, JSONArray().put(task).put(if (manual) "manual" else "background").toString())
            raw != "null" && patch(key, id, JSONObject(raw))
        }
        val job = Pending(network, result, manual)
        pending[id] = job
        result.invokeOnCompletion {
            pending.remove(id, job)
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
