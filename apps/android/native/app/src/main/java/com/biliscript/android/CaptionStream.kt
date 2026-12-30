package com.biliscript.android

import android.content.Context
import android.util.Base64
import com.biliscript.mobile.core.LiveCaptionDriver
import com.biliscript.mobile.core.LiveCaptionEvent
import com.biliscript.mobile.core.LiveCaptionFrame
import com.biliscript.mobile.core.openLiveCaptionDriver
import com.biliscript.mobile.reader.MobileStorage
import java.io.IOException
import java.security.SecureRandom
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString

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
private val captionRandom = SecureRandom()

private fun congestion() = CaptionStreamException("实时识别数据积压，请检查网络后重试。", true)
private fun LiveCaptionEvent.Error.toException() = CaptionStreamException(message, retryable, code)

private fun hmacSha1Base64(secret: String, message: String): String {
    val mac = Mac.getInstance("HmacSHA1")
    mac.init(SecretKeySpec(secret.toByteArray(Charsets.UTF_8), "HmacSHA1"))
    return Base64.encodeToString(mac.doFinal(message.toByteArray(Charsets.UTF_8)), Base64.NO_WRAP)
}

private fun WebSocket.sendMessages(messages: List<String>) {
    for (message in messages) {
        if (!send(message)) throw congestion()
    }
}

private class CaptionListener(private val driver: LiveCaptionDriver) : WebSocketListener() {
    val inbox = Channel<String?>(capacity = 16)
    class Closed(val code: Int, val reason: String) : Exception()

    override fun onOpen(webSocket: WebSocket, response: Response) {
        try {
            webSocket.sendMessages(driver.initialMessages)
            if (driver.readyOnOpen) inbox.trySend(null)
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
        inbox.close(Closed(code, reason))
    }

    override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
        inbox.close(captionNetworkError(t, response?.code))
    }
}

private fun LiveCaptionDriver.readCaption(
    socket: WebSocket,
    text: String,
    onCaption: (String, Boolean, String?) -> Unit
): Boolean {
    val result = handleMessage(text)
    var ready = false
    for (event in result.events) {
        when (event) {
            LiveCaptionEvent.Ready -> ready = true
            is LiveCaptionEvent.Error -> throw event.toException()
            is LiveCaptionEvent.Interim -> onCaption(event.text, false, event.id)
            is LiveCaptionEvent.Final -> onCaption(event.text, true, event.id)
        }
    }
    socket.sendMessages(result.outgoing)
    return ready
}

internal suspend fun connectLiveCaption(
    @Suppress("UNUSED_PARAMETER") context: Context,
    storage: NativeStorage,
    sockets: WebSocket.Factory,
    providerId: String,
    diagnostic: FeedbackLog.Task?,
    audio: Flow<ByteArray>?,
    onReady: () -> Unit,
    onCaption: (text: String, final: Boolean, id: String?) -> Unit
) = withContext(Dispatchers.IO) {
    val mode = if (audio == null) "probe" else "stream"
    val configJson = storage.serialized { storage.read("local", MobileStorage.CONFIG) }
    val (meta, driver) = try {
        openLiveCaptionDriver(
            configJson = configJson,
            providerId = providerId,
            mode = mode,
            nowMs = System.currentTimeMillis(),
            nonce = (1 + captionRandom.nextInt(1_000_000_000)).toString(),
            randomToken = java.lang.Long.toUnsignedString(captionRandom.nextLong(), 36).take(8),
            hmacSha1Base64 = ::hmacSha1Base64,
            base64Encode = { bytes -> Base64.encodeToString(bytes, Base64.NO_WRAP) }
        )
    } catch (_: Exception) {
        throw CaptionStreamException("无法处理实时识别请求，请检查平台授权、凭据和流式配置。", false)
    }
    diagnostic?.identify(meta.presetId, meta.baseUrl, meta.model)

    val listener = CaptionListener(driver)
    val socket = try {
        sockets.newWebSocket(captionRequest(driver.url, driver.authorization), listener)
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
                if (driver.readCaption(socket, text, onCaption)) break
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
                        for (frame in driver.encodeAudio(bytes)) {
                            val ok = when (frame) {
                                is LiveCaptionFrame.Text -> socket.send(frame.text)
                                is LiveCaptionFrame.Binary -> socket.send(frame.bytes.toByteString())
                            }
                            if (!ok) throw congestion()
                        }
                    }
                } finally {
                    listener.inbox.close()
                }
            }
            try {
                for (text in listener.inbox) {
                    if (text != null) driver.readCaption(socket, text, onCaption)
                }
            } finally {
                capture.cancel()
            }
        }
    } catch (closed: CaptionListener.Closed) {
        throw driver.handleClose(closed.code, closed.reason).toException()
    } finally {
        listener.inbox.cancel()
        if (ready && currentCoroutineContext().isActive && socket.queueSize() == 0L) {
            if (audio != null) driver.stopMessage?.let(socket::send)
            socket.close(1000, null)
        } else {
            socket.cancel()
        }
    }
}
