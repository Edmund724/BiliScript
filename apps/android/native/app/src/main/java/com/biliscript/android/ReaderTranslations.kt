package com.biliscript.android

import android.content.Context
import com.dokar.quickjs.binding.function
import java.util.concurrent.ConcurrentHashMap
import kotlin.time.TimeSource
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.channels.ReceiveChannel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.selects.onTimeout
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

@OptIn(ExperimentalCoroutinesApi::class)
internal suspend fun ReceiveChannel<String>.emitTranslationBatches(
    preview: JSONArray,
    emit: suspend (Int, JSONArray) -> Unit
) {
    var first = true
    for (raw in this) {
        val batch = JSONArray().put(JSONObject(raw))
        val started = TimeSource.Monotonic.markNow()
        while (!first && batch.length() < 16) {
            val remaining = 100L - started.elapsedNow().inWholeMilliseconds
            if (remaining <= 0) break
            val next = select<String?> {
                onReceiveCatching { it.getOrNull() }
                onTimeout(remaining) { null }
            } ?: break
            batch.put(JSONObject(next))
        }
        currentCoroutineContext().ensureActive()
        val start = synchronized(preview) {
            val index = preview.length()
            for (i in 0 until batch.length()) preview.put(batch.get(i))
            index
        }
        emit(start, batch)
        first = false
    }
}

internal class ReaderTranslations(
    context: Context,
    private val feedback: FeedbackLog,
    private val http: NativeHttp,
    private val runtimeAccess: Mutex,
    private val current: MutableStateFlow<ReaderEvent?>,
    private val evaluate: suspend (String, String, String) -> String,
    private val publish: suspend (ReaderEvent) -> Unit
) {
    private inner class Task(val clipKey: String, val id: String, val source: JSONObject, val network: NativeHttp) {
        val diagnostic = feedback.task("translation")
        val preview = JSONArray()
        val cues = Channel<String>(Channel.UNLIMITED)
        lateinit var job: Job

        fun selectSource(snapshot: JSONObject) {
            snapshot.editClip()
                .put("selectedSubtitleId", source.getString("track"))
                .put("selectedSubtitleLang", source.optString("source"))
                .put("timestampsReliable", source.getBoolean("timestampsReliable"))
                .put("subtitleBody", source.getJSONArray("items"))
        }

        fun event(type: String) = JSONObject()
            .put("clipKey", clipKey).put("requestId", id).put("type", type)
    }

    private val lifetime = SupervisorJob()
    private val scope = CoroutineScope(lifetime + Dispatchers.Default)
    private val active = ConcurrentHashMap<String, Task>()
    private val worker = Mutex()
    private val runtimes = TaskRuntimes<Task>(context, null) { current ->
        NativeHttp.bind(this) { current().network }
        bindDiagnostics { current().diagnostic }
        function("__translationCue") { args ->
            current().cues.trySend(args.single() as String)
            Unit
        }
    }

    suspend fun start(input: JSONObject): String = runtimeAccess.withLock {
        require(input.optString("kind") == "translation") { "无效的字幕翻译任务。" }
        val key = input.getString("clipKey")
        val id = input.getString("requestId")
        val target = input.opt("targetLanguage")
        require(target is String && target.isNotBlank()) { "缺少翻译目标语言，请在阅读设置中重新选择。" }
        require(current.value?.clipKey == key) { "当前视频已切换，请重新打开视频。" }
        check(!active.containsKey(key)) { "视频正在翻译，请等待完成或先停止翻译。" }
        val args = JSONArray().put(key).put(input.opt("trackId")).put(target)
        val source = try {
            evaluate(
                "biliscriptCore.reader.prepareTranslation(...JSON.parse(__winterInput())).then(JSON.stringify)",
                "无法准备翻译，请检查字幕轨、目标语言和翻译平台设置。", args.toString()
            )
        } catch (cancelled: CancellationException) {
            withContext(NonCancellable) { finishTranslation(key, null) }
            throw cancelled
        } catch (error: Exception) {
            feedback.task("translation").finish(failed = true)
            throw error
        }
        val task = Task(key, id, JSONObject(source), http.fork())
        active[key] = task
        task.job = scope.launch(start = CoroutineStart.UNDISPATCHED) { run(task) }
        "null"
    }

    private suspend fun finishTranslation(key: String, result: JSONObject?) = evaluate(
        "biliscriptCore.reader.finishTranslation(...JSON.parse(__winterInput())).then(() => 'null')",
        "无法保存译文，请检查设备存储空间。", JSONArray().put(key).put(result).toString()
    )

    suspend fun cancel(input: JSONObject): String {
        val task = runtimeAccess.withLock { active[input.getString("clipKey")] } ?: return "null"
        if (task.id == input.getString("requestId")) {
            task.job.cancel()
            task.network.close()
            task.job.join()
        }
        return "null"
    }

    fun replay(event: ReaderEvent, offsets: MutableMap<String, Long>): ReaderEvent {
        val task = active[event.clipKey] ?: return event
        val preview = synchronized(task.preview) { task.preview.shallowCopy() }
        offsets[task.id] = preview.length().toLong()
        return event.editSnapshot { snapshot ->
            task.selectSource(snapshot)
            snapshot.editActiveTasks().put(JSONObject()
                .put("kind", "translation").put("requestId", task.id).put("progress", "正在翻译…"))
            snapshot.put("secondary", if (preview.length() == 0) null else JSONObject().put("body", preview))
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
                try {
                    finishTranslation(task.clipKey, result)
                } catch (_: Exception) {
                    terminal.put("type", "failed").put("error", "无法保存译文，请检查设备存储空间后重试。")
                    terminal.remove("subtitles")
                    result = null
                }
                active.remove(task.clipKey)
                current.updateSnapshot(task.clipKey) { snapshot ->
                    task.selectSource(snapshot)
                    snapshot.put("secondary", result)
                }
            }
            val event = ReaderEvent(terminal)
            task.diagnostic.complete(event)
            publish(event)
        }
    }

    // QuickJS 会等所有异步绑定完成。独立上下文让切换视频和设置读写不必等整轨翻译。
    private suspend fun translate(task: Task): JSONObject = coroutineScope {
        val stream = launch {
            task.cues.emitTranslationBatches(task.preview) { start, batch ->
                val delta = task.event("translation-delta").put("startIndex", start).put("items", batch)
                publish(ReaderEvent(delta, (start + batch.length()).toLong()))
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
