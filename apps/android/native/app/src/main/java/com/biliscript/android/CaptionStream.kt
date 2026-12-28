@file:OptIn(ExperimentalUnsignedTypes::class)

package com.biliscript.android

import android.content.Context
import com.dokar.quickjs.binding.function
import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.isActive
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import org.json.JSONArray
import org.json.JSONObject

internal class CaptionStreamException(
    message: String, val retryable: Boolean, val code: String = "unknown"
) : Exception(message)

internal suspend fun probeLiveCaption(context: Context, providerId: String) {
    val storage = (context.applicationContext as ReaderApplication).storage
    connectLiveCaption(context, storage, captionClient, providerId, null, null, {}, { _, _, _ -> })
}

internal suspend fun streamLiveCaptions(
    context: Context,
    providerId: String,
    diagnostic: FeedbackLog.Task,
    audio: Flow<ByteArray>,
    onReady: () -> Unit,
    onCaption: (text: String, final: Boolean, id: String?) -> Unit
) {
    val storage = (context.applicationContext as ReaderApplication).storage
    connectLiveCaption(context, storage, captionClient, providerId, diagnostic, audio, onReady, onCaption)
}

private const val MAX_QUEUED_BYTES = 32_000L
private const val MAX_MESSAGE_BYTES = 256 * 1024

private fun congestion() = CaptionStreamException("实时识别数据积压，请检查网络后重试。", true)
private fun JSONObject.failure() = CaptionStreamException(getString("message"), getBoolean("retryable"), getString("code"))

private fun WebSocket.sendMessages(messages: JSONArray) {
    for (index in 0 until messages.length()) {
        if (!send(messages.getString(index))) throw congestion()
    }
}

private class CaptionListener(private val config: JSONObject) : WebSocketListener() {
    val inbox = Channel<String?>(capacity = 16)
    class Closed(val code: Int) : Exception()

    override fun onOpen(webSocket: WebSocket, response: Response) {
        try {
            webSocket.sendMessages(config.getJSONArray("initial"))
            if (config.getBoolean("readyOnOpen")) inbox.trySend(null)
        } catch (error: CaptionStreamException) {
            inbox.close(error)
        }
    }

    override fun onMessage(webSocket: WebSocket, text: String) {
        if (text.length > MAX_MESSAGE_BYTES) {
            inbox.close(CaptionStreamException("实时识别响应过大，请检查平台协议。", false))
        } else if (inbox.trySend(text).isFailure) {
            inbox.close(congestion())
        }
    }

    override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
        if (bytes.size > MAX_MESSAGE_BYTES) {
            inbox.close(CaptionStreamException("实时识别响应过大，请检查平台协议。", false))
            return
        }
        onMessage(webSocket, bytes.utf8())
    }

    override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
        inbox.close(Closed(code))
    }

    override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
        inbox.close(captionNetworkError(t, response?.code))
    }
}

private suspend fun CoreRuntime.driver(script: String, input: String? = null): String = try {
    evaluate(script, input)
} catch (error: CancellationException) {
    throw error
} catch (_: Exception) {
    throw CaptionStreamException("无法处理实时识别请求，请检查平台授权、凭据和流式配置。", false)
}

private suspend fun CoreRuntime.readCaption(
    socket: WebSocket, text: String, onCaption: (String, Boolean, String?) -> Unit
): Boolean {
    val message = JSONObject(driver("JSON.stringify(biliscriptCore.captionMessage(__winterInput()))", text))
    val events = message.getJSONArray("events")
    var ready = false
    for (index in 0 until events.length()) {
        val event = events.getJSONObject(index)
        when (val kind = event.getString("kind")) {
            "ready" -> ready = true
            "error" -> throw event.failure()
            "interim", "final" -> onCaption(event.getString("text"), kind == "final", event.optString("id").ifEmpty { null })
        }
    }
    socket.sendMessages(message.getJSONArray("outgoing"))
    return ready
}

internal suspend fun connectLiveCaption(
    context: Context,
    storage: NativeStorage,
    sockets: WebSocket.Factory,
    providerId: String,
    diagnostic: FeedbackLog.Task?,
    audio: Flow<ByteArray>?,
    onReady: () -> Unit,
    onCaption: (String, Boolean, String?) -> Unit
) = withContext(Dispatchers.IO) {
    lateinit var socket: WebSocket
    lateinit var pcm: ByteArray
    val runtime = CoreRuntime(context, storage) {
        if (diagnostic != null) bindDiagnostics { diagnostic }
        function("__captionPcm") { pcm.asUByteArray() }
        function("__captionSend") { args ->
            when (val frame = args.single()) {
                is String -> socket.send(frame)
                is UByteArray -> socket.send(frame.asByteArray().toByteString())
                else -> false
            }
        }
    }
    try {
        val mode = if (audio == null) "probe" else "stream"
        val config = JSONObject(runtime.driver(
            "biliscriptCore.openLiveCaption(__winterInput(), '$mode').then(JSON.stringify)", providerId
        ))
        val listener = CaptionListener(config)
        socket = try {
            sockets.newWebSocket(captionRequest(config), listener)
        } catch (error: IOException) {
            throw captionNetworkError(error)
        } catch (_: IllegalArgumentException) {
            throw CaptionStreamException("实时识别地址或凭据无效，请检查平台配置。", false)
        }
        var ready = false
        try {
            ready = withTimeoutOrNull(15_000L) {
                while (true) {
                    val text = listener.inbox.receive() ?: break
                    if (runtime.readCaption(socket, text, onCaption)) break
                }
                true
            } ?: throw CaptionStreamException("实时识别连接超时，请检查网络后重试。", true, "timeout")
            if (audio == null) return@withContext
            onReady()
            coroutineScope {
                val capture = launch {
                    try {
                        audio.collect { bytes ->
                            if (socket.queueSize() >= MAX_QUEUED_BYTES) throw congestion()
                            pcm = bytes
                            if (runtime.driver("biliscriptCore.sendCaptionAudio()") != "sent") throw congestion()
                        }
                    } finally {
                        listener.inbox.close()
                    }
                }
                try {
                    for (text in listener.inbox) {
                        if (text != null) runtime.readCaption(socket, text, onCaption)
                    }
                } finally {
                    capture.cancel()
                }
            }
        } catch (closed: CaptionListener.Closed) {
            throw JSONObject(runtime.driver("JSON.stringify(biliscriptCore.captionClose(${closed.code}))")).failure()
        } finally {
            listener.inbox.cancel()
            if (ready && currentCoroutineContext().isActive && socket.queueSize() == 0L) {
                if (audio != null && !config.isNull("stop")) socket.send(config.getString("stop"))
                socket.close(1000, null)
            } else {
                socket.cancel()
            }
        }
    } finally {
        runtime.close()
    }
}
