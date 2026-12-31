package com.biliscript.android

import android.content.Context
import android.database.sqlite.SQLiteException
import android.util.Log
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.encodeToJsonElement
import org.json.JSONObject

internal class SubtitleTask(
    context: Context,
    private val storage: NativeStorage,
    private val http: NativeHttp,
    runtimes: TaskRuntimes<SubtitleTask>,
    scope: CoroutineScope,
    private val request: SubtitleTaskRequest,
    private val clip: JsonObject
) {
    val kind = request.kind
    val diagnostic = storage.feedback.task(kind)
    val clipKey = request.clipKey
    val requestId = request.requestId
    val completion = CompletableDeferred<ReaderEvent>()

    private enum class Phase { RUNNING, CANCELLED, SAVING, FAILED }

    private val phase = AtomicReference(Phase.RUNNING)
    private val previewKey = "$kind-preview:$clipKey"
    private var failure = "语音转写失败，请检查平台配置、音轨和网络连接后重试。"
    private val audio by lazy { NativeAudio(context.cacheDir, http) }
    private val updates = Channel<SubtitleProgress>(Channel.CONFLATED)

    companion object {
        fun runtimes(context: Context, storage: NativeStorage) = TaskRuntimes<SubtitleTask>(context, storage) { current ->
            NativeHttp.bind(this) { current().http }
            bindDiagnostics { current().diagnostic }
            NativeAudio.bind(this) { current().audio }
            function("__subtitleProgress") { args ->
                current().updates.trySend(decodeWorker<SubtitleProgress>(args.single() as String))
                Unit
            }
            // 只有取消或写入成稿之一可以先取得执行权。
            function("__subtitleBeginSave") { current().phase.compareAndSet(Phase.RUNNING, Phase.SAVING) }
        }
    }

    private val worker = scope.async(start = CoroutineStart.LAZY) {
        val payload = if (kind == "asr") request.copy(previewKey = previewKey, recoveryKey = "asr-pending:$clipKey") else request
        val input = buildJsonArray {
            add(workerJson.encodeToJsonElement(payload))
            add(clip)
        }
        SubtitleTaskResult(parseWorkerObject(runtimes.evaluate(
            this@SubtitleTask, WorkerScript.call("biliscriptCore.runSubtitleTask"), input.toJsonText()
        )))
    }

    @Volatile private var preview: ReaderEvent? = null
    @Volatile private var persisted = false
    @Volatile private var message: String? = null
    @Volatile private var fraction: Double? = null

    suspend fun replayPreview(): ReaderEvent? {
        preview?.let { return it }
        if (!persisted) return null
        val cached = withContext(Dispatchers.IO) { storage.readCacheEntry(previewKey) } ?: return null
        val payload = try {
            decodeWorker<SubtitleProgress>(cached)
        } catch (_: Exception) {
            return null
        }
        if (payload.requestId != requestId) return null
        return progressEvent(payload)
    }

    fun snapshot(): JSONObject = workerJson.encodeToJsonElement(
        SubtitleTaskSnapshot(requestId, kind, message, fraction)
    ).toOrgJsonObject()

    private fun progressEvent(progress: SubtitleProgress): ReaderEvent = event(SubtitleEvent(
        type = "progress",
        clipKey = clipKey,
        requestId = requestId,
        message = progress.message,
        fraction = progress.fraction?.takeIf { it.isFinite() },
        preview = progress.preview
    ))

    private fun event(event: SubtitleEvent): ReaderEvent =
        ReaderEvent(workerJson.encodeToJsonElement(event).toOrgJsonObject())

    fun terminal(fields: SubtitleTaskResult?): ReaderEvent {
        if (phase.get() == Phase.CANCELLED) return event(SubtitleEvent("cancelled", clipKey, requestId))
        if (fields == null) {
            return event(SubtitleEvent("failed", clipKey, requestId, error = failure))
        }
        val view = fields.view
        val subtitles = SubtitlesPayload(
            body = checkNotNull(view.subtitleBody),
            trackId = checkNotNull(view.selectedSubtitleId),
            language = checkNotNull(view.selectedSubtitleLang)
        )
        return event(SubtitleEvent("$kind-ready", clipKey, requestId, subtitles = subtitles))
    }

    suspend fun run(lease: KeepAliveLease?, publish: suspend (ReaderEvent) -> Unit): SubtitleTaskResult? = coroutineScope {
        launch {
            for (payload in updates) {
                if (phase.get() == Phase.CANCELLED) break
                val status = payload.message
                message = status
                fraction = payload.fraction?.takeIf { it.isFinite() }
                lease?.update(status)
                persisted = payload.persisted == true
                val progress = progressEvent(payload)
                if (payload.preview != null) preview = if (persisted) null else progress
                publish(progress)
            }
        }
        try {
            val result = worker.await()
            val failureMessage = result.view.error
            if (failureMessage != null) {
                phase.compareAndSet(Phase.RUNNING, Phase.FAILED)
                failure = failureMessage
                null
            } else result
        } catch (_: Exception) {
            phase.compareAndSet(Phase.RUNNING, Phase.FAILED)
            null
        } finally {
            updates.close()
            withContext(NonCancellable + Dispatchers.IO) {
                try {
                    closePorts()
                } finally {
                    if (kind == "asr") discardPreview()
                }
            }
        }
    }

    private fun discardPreview() {
        try {
            storage.removeCacheEntry(previewKey)
        } catch (_: SQLiteException) {
            Log.w("BiliScript", "转写预览未能删除，已留在可淘汰缓存中。")
        }
    }

    fun cancel() {
        if (!phase.compareAndSet(Phase.RUNNING, Phase.CANCELLED)) return
        try {
            closePorts()
        } finally {
            worker.cancel()
        }
    }

    private fun closePorts() {
        try {
            http.close()
        } finally {
            audio.close()
        }
    }
}
