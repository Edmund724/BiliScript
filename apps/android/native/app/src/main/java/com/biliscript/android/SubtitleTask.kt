package com.biliscript.android

import android.content.Context
import android.database.sqlite.SQLiteException
import android.util.Log
import com.dokar.quickjs.binding.function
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
import org.json.JSONArray
import org.json.JSONObject

internal class SubtitleTask(
    context: Context,
    private val storage: NativeStorage,
    private val http: NativeHttp,
    runtimes: TaskRuntimes<SubtitleTask>,
    scope: CoroutineScope,
    request: JSONObject,
    clip: JSONObject
) {
    val kind = request.getString("kind")
    val diagnostic = storage.feedback.task(kind)
    val clipKey = request.getString("clipKey")
    val requestId = request.getString("requestId")
    val completion = CompletableDeferred<ReaderEvent>()

    private enum class Phase { RUNNING, CANCELLED, SAVING, FAILED }

    private val phase = AtomicReference(Phase.RUNNING)
    private val previewKey = "$kind-preview:$clipKey"
    private var failure = "语音转写失败，请检查平台配置、音轨和网络连接后重试。"
    private val audio by lazy { NativeAudio(context.cacheDir, http) }
    private val updates = Channel<JSONObject>(Channel.CONFLATED)

    companion object {
        fun runtimes(context: Context, storage: NativeStorage) = TaskRuntimes<SubtitleTask>(context, storage) { current ->
            NativeHttp.bind(this) { current().http }
            bindDiagnostics { current().diagnostic }
            NativeAudio.bind(this) { current().audio }
            function("__subtitleProgress") { args ->
                current().updates.trySend(JSONObject(args.single() as String))
                Unit
            }
            // 只有取消或写入成稿之一可以先取得执行权。
            function("__subtitleBeginSave") { current().phase.compareAndSet(Phase.RUNNING, Phase.SAVING) }
        }
    }

    private val worker = scope.async(start = CoroutineStart.LAZY) {
        if (kind == "asr") request.put("previewKey", previewKey)
        JSONObject(runtimes.evaluate(
            this@SubtitleTask, "biliscriptCore.runSubtitleTask(...JSON.parse(__winterInput())).then(JSON.stringify)",
            JSONArray().put(request).put(clip).toString()
        ))
    }

    @Volatile private var preview: ReaderEvent? = null
    @Volatile private var persisted = false
    @Volatile private var message: String? = null
    @Volatile private var fraction: Double? = null

    suspend fun replayPreview(): ReaderEvent? {
        preview?.let { return it }
        if (!persisted) return null
        val cached = withContext(Dispatchers.IO) { storage.readCacheEntry(previewKey) } ?: return null
        val payload = JSONObject(cached)
        if (payload.optString("requestId") != requestId) return null
        return event("progress", payload)
    }

    fun snapshot(): JSONObject = JSONObject()
        .put("requestId", requestId)
        .put("kind", kind)
        .put("progress", message)
        .put("fraction", fraction)

    private fun event(type: String, payload: JSONObject = JSONObject()): ReaderEvent =
        ReaderEvent(payload.put("type", type).put("clipKey", clipKey).put("requestId", requestId))

    fun terminal(fields: JSONObject?): ReaderEvent {
        if (phase.get() == Phase.CANCELLED) return event("cancelled")
        if (fields == null) {
            return event("failed", JSONObject().put("error", failure))
        }
        val subtitles = JSONObject()
            .put("body", fields.getJSONArray("subtitleBody"))
            .put("trackId", fields.getString("selectedSubtitleId"))
            .put("language", fields.getString("selectedSubtitleLang"))
        return event("$kind-ready", JSONObject().put("subtitles", subtitles))
    }

    suspend fun run(lease: KeepAliveLease?, publish: suspend (ReaderEvent) -> Unit): JSONObject? = coroutineScope {
        launch {
            for (payload in updates) {
                if (phase.get() == Phase.CANCELLED) break
                val status = payload.getString("message")
                message = status
                val nextFraction = payload.optDouble("fraction", Double.NaN)
                fraction = nextFraction.takeIf { it.isFinite() }
                lease?.update(status)
                persisted = payload.remove("persisted") == true
                val progress = event("progress", payload)
                if (payload.has("preview")) preview = if (persisted) null else progress
                publish(progress)
            }
        }
        try {
            val result = worker.await()
            if (result.has("error")) {
                phase.compareAndSet(Phase.RUNNING, Phase.FAILED)
                failure = result.getString("error")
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
