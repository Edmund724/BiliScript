package com.biliscript.android

import android.content.Context
import android.database.sqlite.SQLiteException
import android.util.Log
import com.dokar.quickjs.binding.function
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject

internal class AsrTask(
    context: Context,
    private val storage: NativeStorage,
    private val http: NativeHttp,
    scope: CoroutineScope,
    request: JSONObject,
    clip: JSONObject
) {
    val clipKey = request.getString("clipKey")
    val requestId = request.getString("requestId")

    private enum class Phase { RUNNING, CANCELLED, SAVING, FAILED }

    private val phase = AtomicReference(Phase.RUNNING)
    private val previewKey = "asr-preview:$clipKey"
    private var failure = "语音转写失败，请检查平台配置、音轨和网络连接后重试。"
    private val audio by lazy { NativeAudio(context.cacheDir, http) }
    private val updates = Channel<JSONObject>(Channel.CONFLATED)
    private val runtime by lazy { createRuntime(context) }
    private fun createRuntime(context: Context) = CoreRuntime(context, storage) {
        http.bind(this)
        audio.bind(this)
        function("__asrProgress") { args ->
            updates.trySend(JSONObject(args.single() as String))
            Unit
        }
        // 只有取消或写入成稿之一可以先取得执行权。
        function("__asrBeginSave") { phase.compareAndSet(Phase.RUNNING, Phase.SAVING) }
    }
    private val worker = scope.async(start = CoroutineStart.LAZY) {
        request.put("previewKey", previewKey)
        JSONObject(runtime.evaluate("biliscriptCore.runAsr($request, $clip).then(JSON.stringify)"))
    }

    @Volatile private var preview: ReaderEvent? = null
    @Volatile private var persisted = false
    @Volatile private var message: String? = null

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
        .put("kind", "asr")
        .put("progress", message)

    private fun event(type: String, payload: JSONObject = JSONObject()): ReaderEvent =
        ReaderEvent(payload.put("type", type).put("clipKey", clipKey).put("requestId", requestId))

    fun terminal(fields: JSONObject?): ReaderEvent {
        if (phase.get() == Phase.CANCELLED) return event("cancelled")
        if (fields == null) {
            return event("failed", JSONObject().put("error", http.failureMessage("语音转写服务", failure)))
        }
        val subtitles = JSONObject()
            .put("body", fields.getJSONArray("subtitleBody"))
            .put("trackId", fields.getString("selectedSubtitleId"))
            .put("language", fields.getString("selectedSubtitleLang"))
        return event("asr-ready", JSONObject().put("subtitles", subtitles))
    }

    suspend fun run(lease: KeepAliveLease?, publish: suspend (ReaderEvent) -> Unit): JSONObject? = coroutineScope {
        launch {
            for (payload in updates) {
                if (phase.get() == Phase.CANCELLED) break
                val status = payload.getString("message")
                message = status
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
                    try {
                        runtime.close()
                    } finally {
                        discardPreview()
                    }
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
