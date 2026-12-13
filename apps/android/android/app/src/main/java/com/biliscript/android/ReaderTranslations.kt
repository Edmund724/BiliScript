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
    private val context: Context,
    private val http: NativeHttp,
    private val runtimeAccess: Mutex,
    private val current: MutableStateFlow<ReaderEvent?>,
    private val evaluate: suspend (String, String) -> String,
    private val publish: suspend (ReaderEvent) -> Unit
) {
    private class Task(val clipKey: String, val id: String, val source: JSONObject, val network: NativeHttp) {
        val preview = JSONArray()
        lateinit var job: Job
        fun event(type: String) = JSONObject()
            .put("clipKey", clipKey).put("requestId", id).put("type", type)
    }

    private val lifetime = SupervisorJob()
    private val scope = CoroutineScope(lifetime + Dispatchers.Default)
    private val active = ConcurrentHashMap<String, Task>()
    private val worker = Mutex()

    suspend fun start(input: JSONObject): String = runtimeAccess.withLock {
        require(input.optString("kind") == "translation") { "当前版本仅支持双语字幕翻译。" }
        val key = input.getString("clipKey")
        val id = input.getString("requestId")
        val target = input.getString("targetLanguage")
        require(id.isNotBlank() && target in setOf("zh", "en")) { "字幕翻译参数无效，请重新开启双语字幕。" }
        require(current.value?.clipKey == key) { "当前视频已切换，请重新打开视频。" }
        check(!active.containsKey(key)) { "视频正在翻译，请等待完成或先停止翻译。" }
        val args = JSONArray().put(key).put(input.opt("trackId")).put(target)
        val source = evaluate(
            "biliscriptCore.reader.prepareTranslation(...$args).then(JSON.stringify)",
            "没有可翻译的字幕，请检查网络连接或切换字幕轨。"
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
            task.event("failed").put("error", "字幕翻译失败，请检查网络或稍后重试。")
        } finally {
            task.network.close()
        }
        withContext(NonCancellable) {
            runtimeAccess.withLock {
                val args = JSONArray().put(task.clipKey).put(result)
                try {
                    evaluate(
                        "biliscriptCore.reader.finishTranslation(...$args).then(() => 'null')",
                        "无法保存译文，请检查设备存储空间。"
                    )
                } catch (_: Exception) {
                    terminal.put("type", "failed").put("error", "无法保存译文，请检查设备存储空间后重试。")
                    terminal.remove("subtitles")
                    result = null
                }
                active.remove(task.clipKey)
                current.value?.takeIf { it.clipKey == task.clipKey }?.let {
                    val payload = JSONObject(it.json)
                    val snapshot = payload.getJSONObject("snapshot")
                    snapshot.getJSONObject("clip")
                        .put("selectedSubtitleId", task.source.getString("track"))
                        .put("selectedSubtitleLang", task.source.optString("source"))
                        .put("subtitleBody", task.source.getJSONArray("items"))
                    snapshot.put("secondary", result)
                    current.value = ReaderEvent(payload)
                }
            }
            publish(ReaderEvent(terminal))
        }
    }

    // QuickJS 会等所有异步绑定完成。独立上下文让切换视频和设置读写不必等整轨翻译。
    private suspend fun translate(task: Task): JSONObject = coroutineScope {
        val cues = Channel<String>(Channel.UNLIMITED)
        val runtime = CoreRuntime(context) {
            task.network.bind(this)
            function("__translationCue") { args ->
                cues.trySend(args.single() as String)
                Unit
            }
        }
        val stream = launch {
            for (raw in cues) {
                val item = JSONObject(raw)
                val index = synchronized(task.preview) { task.preview.put(item).length() - 1 }
                publish(ReaderEvent(task.event("translation-delta")
                    .put("startIndex", index).put("items", JSONArray().put(item))))
            }
        }
        try {
            val result = runtime.evaluate(
                "biliscriptCore.translate(biliscriptCore.http, ${task.source}).then(JSON.stringify)"
            )
            JSONObject(result)
        } finally {
            cues.close()
            runtime.close()
            stream.join()
        }
    }

    suspend fun close() {
        active.values.forEach { it.network.close() }
        lifetime.cancelAndJoin()
    }
}
