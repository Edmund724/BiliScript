package com.biliscript.android

import android.content.Context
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
    storage: NativeStorage,
    private val http: NativeHttp,
    scope: CoroutineScope,
    request: JSONObject,
    clip: JSONObject
) {
    val clipKey = request.getString("clipKey")
    val requestId = request.getString("requestId")

    private enum class Phase { RUNNING, CANCELLED, SAVING, FAILED }

    private val phase = AtomicReference(Phase.RUNNING)
    private val audio = NativeAudio(context.cacheDir, http)
    private val updates = Channel<JSONObject>(Channel.CONFLATED)
    private val runtime = CoreRuntime(context, storage) {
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
        JSONObject(runtime.evaluate("biliscriptCore.runAsr($request, $clip).then(JSON.stringify)"))
    }

    @Volatile var preview: ReaderEvent? = null
        private set
    @Volatile private var message: String? = null

    fun snapshot(): JSONObject = JSONObject()
        .put("requestId", requestId)
        .put("kind", "asr")
        .put("progress", message)

    private fun event(type: String, payload: JSONObject = JSONObject()): ReaderEvent =
        ReaderEvent(payload.put("type", type).put("clipKey", clipKey).put("requestId", requestId))

    fun terminal(fields: JSONObject?): ReaderEvent {
        if (phase.get() == Phase.CANCELLED) return event("cancelled")
        if (fields == null) {
            return event("failed", JSONObject().put("error", "语音转写失败，请检查平台配置、音轨和网络连接后重试。"))
        }
        val subtitles = JSONObject()
            .put("body", fields.getJSONArray("subtitleBody"))
            .put("trackId", fields.getString("selectedSubtitleId"))
            .put("language", fields.getString("selectedSubtitleLang"))
        return event("asr-ready", JSONObject().put("subtitles", subtitles))
    }

    suspend fun run(publish: suspend (ReaderEvent) -> Unit): JSONObject? = coroutineScope {
        launch {
            for (payload in updates) {
                if (phase.get() == Phase.CANCELLED) break
                message = payload.getString("message")
                val progress = event("progress", payload)
                if (payload.has("preview")) preview = progress
                publish(progress)
            }
        }
        try {
            worker.await()
        } catch (_: Exception) {
            phase.compareAndSet(Phase.RUNNING, Phase.FAILED)
            null
        } finally {
            updates.close()
            withContext(NonCancellable + Dispatchers.IO) {
                try {
                    closePorts()
                } finally {
                    runtime.close()
                }
            }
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
