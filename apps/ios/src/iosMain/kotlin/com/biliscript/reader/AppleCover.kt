@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.biliscript.reader

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asComposeImageBitmap
import kotlinx.cinterop.addressOf
import kotlinx.cinterop.usePinned
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import org.jetbrains.skia.Codec
import org.jetbrains.skia.Data
import org.jetbrains.skia.EncodedImageFormat
import org.jetbrains.skia.impl.use
import platform.Foundation.*
import platform.darwin.NSObject
import platform.posix.memcpy

private const val MAX_IMAGE_BYTES = 4 * 1024 * 1024
private const val MAX_EDGE = 640
private val coverPath = Regex(
    """(?:https?:)?//i([012])\.hdslb\.com(?::443)?""" +
        """(/bfs/(?:archive|bangumi|new_dyn|article|album)/(?:[a-z0-9_-]{1,64}/)?[a-z0-9_-]{1,128}\.(?:jpe?g|png|webp))""" +
        """(?:@[a-z0-9_]{1,64}\.webp)?""",
    RegexOption.IGNORE_CASE
)

// 只重建视频封面和图文配图的缩略图。来源参数、用户信息、跳转和原图都不能进入请求。
internal fun coverThumbnailUrl(raw: String): String? {
    val (index, path) = coverPath.matchEntire(raw.trim())?.destructured ?: return null
    val suffix = when (path.lowercase().substringAfter("/bfs/").substringBefore('/')) {
        "archive", "bangumi" -> "@480w_270h_1c.webp"
        else -> "@640w_640h_0c.webp"
    }
    return "https://i$index.hdslb.com$path$suffix"
}

@Composable
internal fun rememberAppleCoverBitmap(coverUrl: String): ImageBitmap? {
    val url = remember(coverUrl) { coverThumbnailUrl(coverUrl) } ?: return null
    var bitmap by remember(url) { mutableStateOf(AppleCovers.cached(url)) }
    LaunchedEffect(url) {
        if (bitmap == null) bitmap = AppleCovers.load(url)
    }
    return bitmap
}

private object AppleCovers {
    private val memory = NSCache().apply {
        totalCostLimit = 10uL * 1024uL * 1024uL
        countLimit = 32uL
    }
    private val permits = Semaphore(3)
    private val scope = MainScope()
    private class Request(val result: Deferred<ImageBitmap?>) {
        var viewers = 0
    }
    private val active = mutableMapOf<String, Request>()

    fun cached(url: String) = memory.objectForKey(url) as? ImageBitmap

    // 同一封面的多个分 P 共享在途请求。最后一个可见订阅离开时立即取消。
    suspend fun load(url: String): ImageBitmap? {
        cached(url)?.let { return it }
        val request = active.getOrPut(url) {
            Request(scope.async(start = CoroutineStart.LAZY) {
                permits.withPermit {
                    val image = withTimeoutOrNull(15_000) { download(url) }
                    if (image != null) {
                        memory.setObject(image, forKey = url, cost = (image.width * image.height * 4).toULong())
                    }
                    image
                }
            })
        }
        request.viewers++
        try {
            return request.result.await()
        } finally {
            if (--request.viewers == 0) {
                active.remove(url)
                request.result.cancel()
            }
        }
    }

    private suspend fun download(url: String): ImageBitmap? {
        val address = NSURL.URLWithString(url) ?: return null
        val request = NSMutableURLRequest.requestWithURL(address).apply {
            setValue("https://www.bilibili.com/", forHTTPHeaderField = "Referer")
            setValue("image/webp", forHTTPHeaderField = "Accept")
            setValue("identity", forHTTPHeaderField = "Accept-Encoding")
        }
        val config = NSURLSessionConfiguration.ephemeralSessionConfiguration().apply {
            HTTPShouldSetCookies = false
            HTTPCookieStorage = null
            URLCredentialStorage = null
            URLCache = null
            requestCachePolicy = NSURLRequestReloadIgnoringLocalCacheData
            timeoutIntervalForRequest = 10.0
            timeoutIntervalForResource = 15.0
        }
        val response = AppleCoverResponse()
        val session = NSURLSession.sessionWithConfiguration(config, delegate = response, delegateQueue = null)
        try {
            session.dataTaskWithRequest(request).resume()
            return response.image()
        } finally {
            session.invalidateAndCancel()
        }
    }
}

internal class AppleCoverResponse : NSObject(), NSURLSessionDataDelegateProtocol {
    private val result = CompletableDeferred<NSData?>()
    private var expected = 0L
    private val body = NSMutableData()

    override fun URLSession(
        session: NSURLSession,
        task: NSURLSessionTask,
        willPerformHTTPRedirection: NSHTTPURLResponse,
        newRequest: NSURLRequest,
        completionHandler: (NSURLRequest?) -> Unit
    ) {
        result.complete(null)
        completionHandler(null)
    }

    override fun URLSession(
        session: NSURLSession,
        dataTask: NSURLSessionDataTask,
        didReceiveResponse: NSURLResponse,
        completionHandler: (NSURLSessionResponseDisposition) -> Unit
    ) {
        val response = didReceiveResponse as? NSHTTPURLResponse
        val length = didReceiveResponse.expectedContentLength
        if (result.isCompleted || expected != 0L || response?.statusCode != 200L || response.MIMEType != "image/webp" ||
            (length != NSURLResponseUnknownLength && length !in 1L..MAX_IMAGE_BYTES.toLong())) {
            result.complete(null)
            completionHandler(NSURLSessionResponseCancel)
            return
        }
        expected = length
        completionHandler(NSURLSessionResponseAllow)
    }

    override fun URLSession(session: NSURLSession, dataTask: NSURLSessionDataTask, didReceiveData: NSData) {
        if (result.isCompleted) return
        val limit = if (expected == NSURLResponseUnknownLength) MAX_IMAGE_BYTES.toLong() else expected
        if (didReceiveData.length > limit.toULong() - body.length) {
            result.complete(null)
            dataTask.cancel()
        } else {
            body.appendData(didReceiveData)
        }
    }

    override fun URLSession(session: NSURLSession, task: NSURLSessionTask, didCompleteWithError: NSError?) {
        val complete = expected == NSURLResponseUnknownLength || body.length == expected.toULong()
        result.complete(body.takeIf { complete && it.length > 0uL && didCompleteWithError == null })
    }

    suspend fun image(): ImageBitmap? {
        val data = try {
            result.await() ?: return null
        } finally {
            result.cancel()
        }
        return withContext(Dispatchers.Default) {
            val bytes = ByteArray(data.length.toInt())
            bytes.usePinned { memcpy(it.addressOf(0), data.bytes, data.length) }
            // 缩略图服务也可能返回大图，分配像素前先校验格式与边长。
            try {
                Data.makeFromBytes(bytes).use { encoded ->
                    Codec.makeFromData(encoded).use { codec ->
                        if (codec.encodedImageFormat != EncodedImageFormat.WEBP ||
                            codec.width !in 1..MAX_EDGE || codec.height !in 1..MAX_EDGE ||
                            codec.frameCount != 1) return@withContext null
                        codec.readPixels().setImmutable().asComposeImageBitmap()
                    }
                }
            } catch (_: Exception) {
                null
            }
        }
    }
}
