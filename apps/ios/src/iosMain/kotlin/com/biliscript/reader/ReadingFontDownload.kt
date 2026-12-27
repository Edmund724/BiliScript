@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.biliscript.reader

import com.biliscript.mobile.settings.ReadingFontManifest
import kotlinx.cinterop.*
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import platform.CoreCrypto.CC_SHA256
import platform.Foundation.*
import platform.darwin.NSObject
import platform.posix.memcpy
import platform.posix.memset
import platform.zlib.*

internal suspend fun ReadingFontManifest.downloadFont(progress: (Int) -> Unit): ByteArray {
    val address = requireNotNull(NSURL.URLWithString(url))
    require(address.scheme == "https" && address.host == "hyperos.mi.com")
    val request = NSMutableURLRequest.requestWithURL(address).apply {
        setValue("bytes=$range", forHTTPHeaderField = "Range")
        setValue("identity", forHTTPHeaderField = "Accept-Encoding")
    }
    val configuration = NSURLSessionConfiguration.ephemeralSessionConfiguration().apply {
        HTTPCookieStorage = null
        URLCredentialStorage = null
        URLCache = null
        timeoutIntervalForResource = 180.0
    }
    val download = ReadingFontDownload(this, progress)
    val session = NSURLSession.sessionWithConfiguration(configuration, delegate = download, delegateQueue = null)
    try {
        session.dataTaskWithRequest(request).resume()
        return download.read()
    } finally {
        session.invalidateAndCancel()
    }
}

// 串行委托队列先验证响应头，再为指定区间分配缓冲。整包、重定向或超长响应都不能写入。
internal class ReadingFontDownload(
    private val source: ReadingFontManifest,
    private val progress: (Int) -> Unit
) : NSObject(), NSURLSessionDataDelegateProtocol {
    private val result = CompletableDeferred<ByteArray>()
    private var received = 0
    private var body: ByteArray? = null

    override fun URLSession(
        session: NSURLSession,
        task: NSURLSessionTask,
        willPerformHTTPRedirection: NSHTTPURLResponse,
        newRequest: NSURLRequest,
        completionHandler: (NSURLRequest?) -> Unit
    ) {
        completionHandler(null)
    }

    override fun URLSession(
        session: NSURLSession,
        dataTask: NSURLSessionDataTask,
        didReceiveResponse: NSURLResponse,
        completionHandler: (NSURLSessionResponseDisposition) -> Unit
    ) {
        val response = didReceiveResponse as? NSHTTPURLResponse
        if (response == null || result.isCompleted || !source.accepts(
                response.statusCode.toInt(), response.valueForHTTPHeaderField("Content-Range"), response.expectedContentLength
            )
        ) {
            result.completeExceptionally(IllegalStateException("小米字体包未返回指定分段"))
            completionHandler(NSURLSessionResponseCancel)
            return
        }
        body = ByteArray(source.compressedBytes.toInt())
        completionHandler(NSURLSessionResponseAllow)
    }

    override fun URLSession(session: NSURLSession, dataTask: NSURLSessionDataTask, didReceiveData: NSData) {
        val bytes = body ?: return
        if (result.isCompleted || didReceiveData.length == 0uL) return
        if (didReceiveData.length > (bytes.size - received).toULong()) {
            result.completeExceptionally(IllegalStateException("MiSans 压缩数据超出预期大小"))
            dataTask.cancel()
            return
        }
        bytes.usePinned { memcpy(it.addressOf(received), didReceiveData.bytes, didReceiveData.length) }
        received += didReceiveData.length.toInt()
        progress((received * 100L / bytes.size).toInt())
    }

    override fun URLSession(session: NSURLSession, task: NSURLSessionTask, didCompleteWithError: NSError?) {
        val bytes = body
        if (didCompleteWithError != null || bytes == null || received != bytes.size) {
            result.completeExceptionally(IllegalStateException("MiSans 压缩数据不完整"))
        } else {
            result.complete(bytes)
        }
    }

    suspend fun read(): ByteArray {
        val compressed = try {
            result.await()
        } finally {
            result.cancel()
        }
        val bytes = source.unpack(compressed)
        currentCoroutineContext().ensureActive()
        source.verify(bytes)
        currentCoroutineContext().ensureActive()
        return bytes
    }
}

private fun ReadingFontManifest.unpack(compressed: ByteArray): ByteArray = memScoped {
    val output = ByteArray(bytes.toInt())
    val stream = alloc<z_stream>()
    memset(stream.ptr, 0, sizeOf<z_stream>().toULong())
    // 元数据只定位 ZIP 中的原始 DEFLATE 数据，不能让 zlib 读取文件头或自动扩容。
    check(inflateInit2(stream.ptr, -MAX_WBITS) == Z_OK)
    try {
        compressed.usePinned { input ->
            output.usePinned { buffer ->
                stream.next_in = input.addressOf(0).reinterpret()
                stream.avail_in = compressed.size.toUInt()
                stream.next_out = buffer.addressOf(0).reinterpret()
                stream.avail_out = output.size.toUInt()
                check(inflate(stream.ptr, Z_FINISH) == Z_STREAM_END)
                check(stream.avail_in == 0u && stream.avail_out == 0u)
            }
        }
    } finally {
        inflateEnd(stream.ptr)
    }
    output
}

internal fun ReadingFontManifest.verify(data: ByteArray) {
    check(data.size.toLong() == bytes)
    val digest = ByteArray(32)
    data.usePinned { input ->
        digest.usePinned { out ->
            CC_SHA256(input.addressOf(0), data.size.toUInt(), out.addressOf(0).reinterpret())
        }
    }
    check(digest.toHexString() == sha256)
}
