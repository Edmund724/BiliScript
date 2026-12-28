@file:OptIn(ExperimentalUnsignedTypes::class)

package com.biliscript.android

import android.content.Context
import com.biliscript.mobile.core.SAMBERT_FAILURE_MESSAGE
import com.biliscript.mobile.core.SambertEvent
import com.biliscript.mobile.core.SambertSpeechSession
import com.dokar.quickjs.binding.asyncFunction
import com.dokar.quickjs.binding.function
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

internal class SpeechAudioResult(val bytes: ByteArray, val speedApplied: Boolean)

internal class SpeechTask(val http: NativeHttp, val diagnostic: FeedbackLog.Task) {
    var result: ByteArray? = null
    var speedApplied: Boolean = false
}

internal fun speechRuntimes(context: Context, storage: NativeStorage) = TaskRuntimes<SpeechTask>(context, storage) { task ->
    NativeHttp.bind(this) { task().http }
    bindDiagnostics { task().diagnostic }
    function("__speechAudio") { args ->
        task().result = (args.single() as UByteArray).toByteArray()
    }
    function("__speechMeta") { args ->
        val meta = JSONObject(args.single() as String)
        task().speedApplied = meta.optBoolean("speedApplied", false)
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
    val session = SambertSpeechSession(body)
    val result = CompletableDeferred<ByteArray>()
    val socket = speechClient.newWebSocket(request.build(), object : WebSocketListener() {
        fun fail() {
            result.completeExceptionally(IOException(SAMBERT_FAILURE_MESSAGE))
        }

        override fun onOpen(webSocket: WebSocket, response: Response) {
            if (!webSocket.send(body)) fail()
        }

        override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
            if (result.isCompleted) return
            if (!session.append(bytes.toByteArray())) fail()
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
            if (result.isCompleted) return
            when (val event = session.onMessage(text)) {
                SambertEvent.Continue -> Unit
                is SambertEvent.Finished -> result.complete(event.audio)
                SambertEvent.TaskFailed, SambertEvent.InvalidProtocol -> fail()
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
