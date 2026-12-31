package com.biliscript.android

import android.content.Context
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
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.put
import org.json.JSONObject

@OptIn(ExperimentalCoroutinesApi::class)
internal suspend fun ReceiveChannel<String>.emitTranslationBatches(
    preview: MutableList<TranslationCue>,
    emit: suspend (Int, List<TranslationCue>) -> Unit
) {
    var first = true
    for (raw in this) {
        val batch = mutableListOf(decodeWorker<TranslationCue>(raw))
        val started = TimeSource.Monotonic.markNow()
        while (!first && batch.size < 16) {
            val remaining = 100L - started.elapsedNow().inWholeMilliseconds
            if (remaining <= 0) break
            val next = select<String?> {
                onReceiveCatching { it.getOrNull() }
                onTimeout(remaining) { null }
            } ?: break
            batch.add(decodeWorker<TranslationCue>(next))
        }
        currentCoroutineContext().ensureActive()
        val start = synchronized(preview) {
            val index = preview.size
            preview.addAll(batch)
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
    private val publish: suspend (ReaderEvent) -> Unit,
    private val taskList: ReaderTaskList
) {
    private inner class Task(
        val clipKey: String,
        val id: String,
        val source: JsonObject,
        val sourceView: TranslationSourceView,
        val network: NativeHttp
    ) {
        val diagnostic = feedback.task("translation")
        val preview = mutableListOf<TranslationCue>()
        val cues = Channel<String>(Channel.UNLIMITED)
        lateinit var job: Job

        fun selectSource(snapshot: JSONObject) {
            snapshot.editClip()
                .put("selectedSubtitleId", sourceView.track)
                .put("selectedSubtitleLang", sourceView.source ?: "")
                .put("timestampsReliable", sourceView.timestampsReliable)
                .put("subtitleBody", sourceView.items.toOrgJsonValue())
        }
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

    suspend fun start(input: JsonObject): String = runtimeAccess.withLock {
        require(input.stringOrNull("kind") == "translation") { "无效的字幕翻译任务。" }
        val targetLanguage = input.stringOrNull("targetLanguage")
        require(!targetLanguage.isNullOrBlank()) { "缺少翻译目标语言，请在阅读设置中重新选择。" }
        val request = try {
            decodeWorker<TranslationTaskRequest>(input)
        } catch (error: Exception) {
            throw IllegalArgumentException("无效的字幕翻译任务。", error)
        }
        val key = request.clipKey
        val id = request.requestId
        val opened = current.value
        require(opened != null && opened.clipKey == key) { "当前视频已切换，请重新打开视频。" }
        check(!active.containsKey(key)) { "视频正在翻译，请等待完成或先停止翻译。" }
        val args = buildJsonArray {
            add(JsonPrimitive(key))
            add(request.trackId ?: JsonNull)
            add(JsonPrimitive(targetLanguage))
        }
        val sourceRaw = try {
            evaluate(
                WorkerScript.call("biliscriptCore.reader.prepareTranslation"),
                "无法准备翻译，请检查字幕轨、目标语言和翻译平台设置。",
                args.toJsonText()
            )
        } catch (cancelled: CancellationException) {
            withContext(NonCancellable) { finishTranslation(key, null) }
            throw cancelled
        } catch (error: Exception) {
            feedback.task("translation").finish(failed = true)
            throw error
        }
        val source = try {
            parseWorkerObject(sourceRaw)
        } catch (error: Exception) {
            feedback.task("translation").finish(failed = true)
            throw error
        }
        val sourceView = decodeWorker<TranslationSourceView>(source)
        val task = Task(key, id, source, sourceView, http.fork())
        active[key] = task
        val clip = opened.payload.getJSONObject("snapshot").getJSONObject("clip")
        taskList.start(ReaderTaskEntry(key, id, "translation", clip.optString("title"), clip.optString("url")))
        task.job = scope.launch(start = CoroutineStart.UNDISPATCHED) { run(task) }
        "null"
    }

    private suspend fun finishTranslation(key: String, result: TranslationResult?) = evaluate(
        WorkerScript.call("biliscriptCore.reader.finishTranslation", "() => 'null'"),
        "无法保存译文，请检查设备存储空间。",
        buildJsonArray {
            add(JsonPrimitive(key))
            add(result?.let { workerJson.encodeToJsonElement(it) } ?: JsonNull)
        }.toJsonText()
    )

    suspend fun cancel(task: TaskIdentity): String {
        val activeTask = runtimeAccess.withLock { active[task.clipKey] } ?: return "null"
        if (activeTask.id == task.requestId) {
            activeTask.job.cancel()
            activeTask.network.close()
            activeTask.job.join()
        }
        return "null"
    }

    fun replay(event: ReaderEvent, offsets: MutableMap<String, Long>): ReaderEvent {
        val task = active[event.clipKey] ?: return event
        val preview = synchronized(task.preview) { task.preview.toList() }
        offsets[task.id] = preview.size.toLong()
        return event.editSnapshot { snapshot ->
            task.selectSource(snapshot)
            snapshot.editActiveTasks().put(
                workerJson.encodeToJsonElement(
                    TranslationTaskSnapshot(requestId = task.id, progress = "正在翻译…")
                ).toOrgJsonValue()
            )
            val secondary = if (preview.isEmpty()) null else buildJsonObject {
                put("body", buildJsonArray {
                    preview.forEach { add(workerJson.encodeToJsonElement(it)) }
                })
            }
            snapshot.put("secondary", secondary?.toOrgJsonValue())
        }
    }

    private suspend fun run(task: Task) {
        var result: TranslationResult? = null
        var terminal = try {
            result = worker.withLock { translate(task) }
            TranslationEvent("translation-ready", task.clipKey, task.id, subtitles = result)
        } catch (_: CancellationException) {
            TranslationEvent("cancelled", task.clipKey, task.id)
        } catch (_: Exception) {
            TranslationEvent(
                "failed", task.clipKey, task.id,
                error = task.network.failureMessage("字幕翻译服务", "字幕翻译失败，请检查网络或稍后重试。")
            )
        } finally {
            task.network.close()
        }
        withContext(NonCancellable) {
            runtimeAccess.withLock {
                try {
                    finishTranslation(task.clipKey, result)
                } catch (_: Exception) {
                    terminal = terminal.copy(
                        type = "failed",
                        error = "无法保存译文，请检查设备存储空间后重试。",
                        subtitles = null
                    )
                    result = null
                }
                active.remove(task.clipKey)
                current.updateSnapshot(task.clipKey) { snapshot ->
                    task.selectSource(snapshot)
                    snapshot.put(
                        "secondary",
                        result?.let { workerJson.encodeToJsonElement(it).toOrgJsonObject() }
                    )
                }
            }
            val event = ReaderEvent(workerJson.encodeToJsonElement(terminal).toOrgJsonObject())
            taskList.finish(event)
            task.diagnostic.complete(event)
            publish(event)
        }
    }

    // QuickJS 会等所有异步绑定完成。独立上下文让切换视频和设置读写不必等整轨翻译。
    private suspend fun translate(task: Task): TranslationResult = coroutineScope {
        val stream = launch {
            task.cues.emitTranslationBatches(task.preview) { start, batch ->
                taskList.progress(task.clipKey, task.id, "已翻译 ${start + batch.size} 条字幕")
                val delta = TranslationEvent(
                    "translation-delta", task.clipKey, task.id,
                    startIndex = start,
                    items = batch
                )
                publish(ReaderEvent(
                    workerJson.encodeToJsonElement(delta).toOrgJsonObject(),
                    (start + batch.size).toLong()
                ))
            }
        }
        try {
            val raw = runtimes.evaluate(
                task,
                "biliscriptCore.translate(biliscriptCore.http, JSON.parse(__winterInput())).then(JSON.stringify)",
                task.source.toJsonText()
            )
            decodeWorker<TranslationResult>(raw)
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
