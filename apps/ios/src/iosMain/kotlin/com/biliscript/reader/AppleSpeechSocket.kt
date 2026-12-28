@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.biliscript.reader

import kotlinx.cinterop.addressOf
import kotlinx.cinterop.usePinned
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.withTimeoutOrNull
import platform.Foundation.*
import platform.darwin.NSObject
import platform.posix.memcpy

private class SpeechSocketDelegate : NSObject(), NSURLSessionTaskDelegateProtocol {
    override fun URLSession(
        session: NSURLSession, task: NSURLSessionTask, willPerformHTTPRedirection: NSHTTPURLResponse,
        newRequest: NSURLRequest, completionHandler: (NSURLRequest?) -> Unit
    ) = completionHandler(null)
}

private suspend fun NSURLSessionWebSocketTask.readSambert(task: SambertSpeech): ByteArray {
    while (true) {
        val result = CompletableDeferred<NSURLSessionWebSocketMessage?>()
        receiveMessageWithCompletionHandler { message, error ->
            result.complete(message.takeIf { error == null })
        }
        val message = checkNotNull(result.await())
        val data = message.data
        if (data != null) {
            require(data.length <= MAX_SPEECH_BYTES.toULong())
            if (data.length == 0uL) continue
            val bytes = ByteArray(data.length.toInt())
            bytes.usePinned { memcpy(it.addressOf(0), data.bytes, data.length) }
            task.append(bytes)
        } else {
            task.event(checkNotNull(message.string))?.let { return it }
        }
    }
}

internal suspend fun synthesizeSambert(task: SambertSpeech): ByteArray {
    val endpoint = task.request.url
    val url = requireNotNull(NSURL.URLWithString(endpoint))
    require(url.scheme == "wss" && url.absoluteString == endpoint && url.user == null && url.password == null)
    val request = NSMutableURLRequest.requestWithURL(url).apply {
        setValue(task.request.headers.getValue("Authorization"), forHTTPHeaderField = "Authorization")
        setTimeoutInterval(45.0)
    }
    val session = NSURLSession.sessionWithConfiguration(
        NSURLSessionConfiguration.ephemeralSessionConfiguration().apply {
            HTTPCookieStorage = null
            HTTPShouldSetCookies = false
            URLCredentialStorage = null
            URLCache = null
            timeoutIntervalForResource = 45.0
        }, delegate = SpeechSocketDelegate(), delegateQueue = null
    )
    val socket = session.webSocketTaskWithRequest(request).apply {
        maximumMessageSize = MAX_SPEECH_BYTES.toLong()
    }
    return try {
        withTimeoutOrNull(45_000L) {
            val sent = CompletableDeferred<Boolean>()
            socket.resume()
            socket.sendMessage(NSURLSessionWebSocketMessage(task.body)) { error -> sent.complete(error == null) }
            check(sent.await())
            socket.readSambert(task)
        } ?: throw SpeechFailure("百炼朗读请求超时，请检查网络后重试。")
    } finally {
        socket.cancel()
        session.invalidateAndCancel()
    }
}
