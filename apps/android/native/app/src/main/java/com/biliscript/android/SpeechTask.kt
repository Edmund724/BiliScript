@file:OptIn(ExperimentalUnsignedTypes::class)

package com.biliscript.android

import android.content.Context
import com.dokar.quickjs.binding.asyncFunction
import com.dokar.quickjs.binding.function
import java.io.ByteArrayOutputStream
import java.io.IOException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.withTimeout
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import org.json.JSONObject

internal class SpeechFailure(val notice: String) : IOException()

internal class SpeechTask(val http: NativeHttp, val diagnostic: FeedbackLog.Task) {
    var result: ByteArray? = null
}

internal fun speechRuntimes(context: Context, storage: NativeStorage) = TaskRuntimes<SpeechTask>(context, storage) { task ->
    NativeHttp.bind(this) { task().http }
    bindDiagnostics { task().diagnostic }
    function("__speechAudio") { args ->
        task().result = (args.single() as UByteArray).toByteArray()
    }
    asyncFunction("__sambert") { args ->
        synthesizeSambert(JSONObject(args.single() as String)).asUByteArray()
    }
}

private val speechClient by lazy {
    sharedHttpClient.newBuilder().followRedirects(false).retryOnConnectionFailure(false).build()
}

private suspend fun synthesizeSambert(input: JSONObject): ByteArray {
    val request = Request.Builder().url(input.getString("url"))
    val headers = input.getJSONObject("headers")
    headers.keys().forEach { request.header(it, headers.getString(it)) }
    val body = input.getString("body")
    val id = JSONObject(body).getJSONObject("header").getString("task_id")
    val audio = ByteArrayOutputStream()
    val result = CompletableDeferred<ByteArray>()
    val socket = speechClient.newWebSocket(request.build(), object : WebSocketListener() {
        fun fail() {
            result.completeExceptionally(IOException("百炼朗读失败，请检查北京地域的业务空间和 API Key。"))
        }

        override fun onOpen(webSocket: WebSocket, response: Response) {
            if (!webSocket.send(body)) fail()
        }

        override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
            if (result.isCompleted) return
            if (bytes.size > 16 * 1024 * 1024 - audio.size()) return fail()
            bytes.write(audio)
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
            val header = runCatching { JSONObject(text).getJSONObject("header") }.getOrNull() ?: return fail()
            if (header.optString("task_id") != id) return fail()
            when (header.optString("event")) {
                "task-finished" -> if (audio.size() > 0) result.complete(audio.toByteArray()) else fail()
                "task-failed" -> fail()
            }
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = fail()
        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) = fail()
    })
    return try {
        withTimeout(45_000L) { result.await() }
    } finally {
        socket.cancel()
    }
}
