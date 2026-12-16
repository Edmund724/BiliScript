package com.biliscript.android

import android.content.Context
import com.dokar.quickjs.binding.function
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

internal class ReaderTranslations(
    context: Context,
    private val http: NativeHttp,
    private val runtimeAccess: Mutex,
    private val current: MutableStateFlow<ReaderEvent?>,
    private val evaluate: suspend (String, String, String) -> String,
    private val publish: suspend (ReaderEvent) -> Unit
) {
    private class Task(val clipKey: String, val id: String, val source: JSONObject, val network: NativeHttp) {
        val preview = JSONArray()
        val cues = Channel<String>(Channel.UNLIMITED)
        lateinit var job: Job
        fun event(type: String) = JSONObject()
            .put("clipKey", clipKey).put("requestId", id).put("type", type)
    }

    private val lifetime = SupervisorJob()
    private val scope = CoroutineScope(lifetime + Dispatchers.Default)
    private val active = ConcurrentHashMap<String, Task>()
    private val worker = Mutex()
    private val runtimes = TaskRuntimes<Task>(context, null) { current ->
        NativeHttp.bind(this) { current().network }
        function("__translationCue") { args ->
            current().cues.trySend(args.single() as String)
            Unit
        }
    }

    suspend fun start(input: JSONObject): String = runtimeAccess.withLock {
        require(input.optString("kind") == "translation") { "当前版本仅支持双语字幕翻译。" }
        val key = input.getString("clipKey")
        val id = input.getString("requestId")
        val target = input.opt("targetLanguage")
        require(target is String && target.isNotBlank()) { "缺少翻译目标语言，请在阅读设置中重新选择。" }
        require(current.value?.clipKey == key) { "当前视频已切换，请重新打开视频。" }
        check(!active.containsKey(key)) { "视频正在翻译，请等待完成或先停止翻译。" }
        val args = JSONArray().put(key).put(input.opt("trackId")).put(target)
        val source = evaluate(
            "biliscriptCore.reader.prepareTranslation(...JSON.parse(__winterInput())).then(JSON.stringify)",
            "无法准备翻译，请检查字幕轨、目标语言和翻译平台设置。", args.toString()
        )
        val task = Task(key, id, JSONObject(source), http.fork())
        active[key] = task
        task.job = scope.launch(start = CoroutineStart.UNDISPATCHED) { run(task) }
        "null"
    }

    suspend fun cancel(input: JSONObject): String {
        val task = runtimeAccess.withLock { active[input.getString("clipKey")] } ?: return "null"
        if (task.id == input.getString("requestId")) {
            task.job.cancel()
            task.network.close()
            task.job.join()
        }
        return "null"
    }

    fun replay(event: ReaderEvent): ReaderEvent {
        val task = active[event.clipKey] ?: return event
        val payload = JSONObject(event.json)
        val snapshot = payload.getJSONObject("snapshot")
        snapshot.remove("secondary")
        snapshot.getJSONObject("clip")
            .put("selectedSubtitleId", task.source.getString("track"))
            .put("selectedSubtitleLang", task.source.optString("source"))
            .put("subtitleBody", task.source.getJSONArray("items"))
        snapshot.getJSONArray("activeTasks").put(JSONObject()
            .put("kind", "translation").put("requestId", task.id).put("progress", "正在翻译…"))
        synchronized(task.preview) {
            if (task.preview.length() > 0) snapshot.put("secondary", JSONObject().put("body", task.preview))
            return ReaderEvent(payload)
        }
    }

    private suspend fun run(task: Task) {
        var result: JSONObject? = null
        val terminal = try {
            result = worker.withLock { translate(task) }
            task.event("translation-ready").put("subtitles", result)
        } catch (_: CancellationException) {
            task.event("cancelled")
        } catch (_: Exception) {
            task.event("failed").put("error", task.network.failureMessage("字幕翻译服务", "字幕翻译失败，请检查网络或稍后重试。"))
        } finally {
            task.network.close()
        }
        withContext(NonCancellable) {
            runtimeAccess.withLock {
                val args = JSONArray().put(task.clipKey).put(result)
                try {
                    evaluate(
                        "biliscriptCore.reader.finishTranslation(...JSON.parse(__winterInput())).then(() => 'null')",
                        "无法保存译文，请检查设备存储空间。", args.toString()
                    )
                } catch (_: Exception) {
                    terminal.put("type", "failed").put("error", "无法保存译文，请检查设备存储空间后重试。")
                    terminal.remove("subtitles")
                    result = null
                }
                active.remove(task.clipKey)
                current.updateSnapshot(task.clipKey) { snapshot ->
                    snapshot.getJSONObject("clip")
                        .put("selectedSubtitleId", task.source.getString("track"))
                        .put("selectedSubtitleLang", task.source.optString("source"))
                        .put("subtitleBody", task.source.getJSONArray("items"))
                    snapshot.put("secondary", result)
                }
            }
            publish(ReaderEvent(terminal))
        }
    }

    // QuickJS 会等所有异步绑定完成。独立上下文让切换视频和设置读写不必等整轨翻译。
    private suspend fun translate(task: Task): JSONObject = coroutineScope {
        val stream = launch {
            for (raw in task.cues) {
                val item = JSONObject(raw)
                val index = synchronized(task.preview) { task.preview.put(item).length() - 1 }
                publish(ReaderEvent(task.event("translation-delta")
                    .put("startIndex", index).put("items", JSONArray().put(item))))
            }
        }
        try {
            val result = runtimes.evaluate(
                task, "biliscriptCore.translate(biliscriptCore.http, JSON.parse(__winterInput())).then(JSON.stringify)",
                task.source.toString()
            )
            JSONObject(result)
        } finally {
            task.cues.close()
            stream.join()
        }
    }

    suspend fun close() {
        active.values.forEach { it.network.close() }
        lifetime.cancelAndJoin()
        runtimes.close()
    }
}
