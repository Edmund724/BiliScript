@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class, kotlinx.cinterop.BetaInteropApi::class)

package com.biliscript.reader

import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.toComposeImageBitmap
import com.biliscript.mobile.me.QrGenerateResult
import kotlinx.cinterop.addressOf
import kotlinx.cinterop.usePinned
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import org.jetbrains.skia.Image
import platform.CoreGraphics.*
import platform.CoreImage.*
import platform.Foundation.*
import platform.UIKit.*
import platform.darwin.NSObject
import platform.posix.memcpy

private const val PASSPORT = "https://passport.bilibili.com/x/passport-login/web/qrcode"
private const val MAX_REPLY = 64 * 1024L

internal fun loginQrBitmap(session: QrGenerateResult): ImageBitmap {
    val bytes = session.url.encodeToByteArray()
    val payload = bytes.usePinned { NSData.create(bytes = it.addressOf(0), length = bytes.size.toULong()) }
    val filter = checkNotNull(CIFilter.filterWithName("CIQRCodeGenerator", withInputParameters = mapOf<Any?, Any>(
        "inputMessage" to payload, "inputCorrectionLevel" to "M"
    )))
    val qr = checkNotNull(filter.outputImage).imageByApplyingTransform(CGAffineTransformMakeScale(8.0, 8.0))
    val context = CIContext.contextWithOptions(null)
    val image = checkNotNull(context.createCGImage(qr, fromRect = qr.extent))
    try {
        val png = checkNotNull(UIImagePNGRepresentation(UIImage.imageWithCGImage(image)))
        val data = ByteArray(png.length.toInt())
        data.usePinned { memcpy(it.addressOf(0), png.bytes, png.length) }
        return Image.makeFromEncoded(data).toComposeImageBitmap()
    } finally {
        CGImageRelease(image)
    }
}

private class PassportResponse : NSObject(), NSURLSessionDataDelegateProtocol {
    private val finished = CompletableDeferred<Unit>()
    private val body = NSMutableData()
    private var credentials: BiliCredentials? = null

    override fun URLSession(
        session: NSURLSession, task: NSURLSessionTask, willPerformHTTPRedirection: NSHTTPURLResponse,
        newRequest: NSURLRequest, completionHandler: (NSURLRequest?) -> Unit
    ) {
        finished.completeExceptionally(IllegalStateException("登录接口不接受重定向。"))
        completionHandler(null)
    }

    override fun URLSession(
        session: NSURLSession, dataTask: NSURLSessionDataTask, didReceiveResponse: NSURLResponse,
        completionHandler: (NSURLSessionResponseDisposition) -> Unit
    ) {
        val response = didReceiveResponse as? NSHTTPURLResponse
        if (response?.statusCode != 200L || response.expectedContentLength > MAX_REPLY ||
            response.URL?.absoluteString != dataTask.originalRequest?.URL?.absoluteString) {
            finished.completeExceptionally(IllegalStateException("B 站登录接口暂不可用。"))
            completionHandler(NSURLSessionResponseCancel)
            return
        }
        val url = response.URL
        if (url != null) {
            credentials = webCredentials(NSHTTPCookie.cookiesWithResponseHeaderFields(response.allHeaderFields, url)
                .filterIsInstance<NSHTTPCookie>())
        }
        completionHandler(NSURLSessionResponseAllow)
    }

    override fun URLSession(session: NSURLSession, dataTask: NSURLSessionDataTask, didReceiveData: NSData) {
        if (finished.isCompleted) return
        if (body.length + didReceiveData.length > MAX_REPLY.toULong()) {
            finished.completeExceptionally(IllegalStateException("登录响应过大。"))
            dataTask.cancel()
        } else body.appendData(didReceiveData)
    }

    override fun URLSession(session: NSURLSession, task: NSURLSessionTask, didCompleteWithError: NSError?) {
        if (didCompleteWithError == null && body.length > 0uL) finished.complete(Unit)
        else finished.completeExceptionally(IllegalStateException("未收到有效的登录结果。"))
    }

    suspend fun read(): Pair<JsonObject, BiliCredentials?> {
        finished.await()
        val bytes = ByteArray(body.length.toInt())
        bytes.usePinned { memcpy(it.addressOf(0), body.bytes, body.length) }
        try {
            return bytes.decodeToString(throwOnInvalidSequence = true).asObject() to credentials
        } finally {
            bytes.fill(0)
        }
    }
}

// 独立的 Passport 请求不携带本机任何账号，也不能通过重定向带走临时二维码编号。
private suspend fun passport(code: QrGenerateResult?): Pair<JsonObject, BiliCredentials?> = withContext(Dispatchers.Default) {
    val address = if (code == null) "$PASSPORT/generate" else "$PASSPORT/poll?qrcode_key=${code.qrcodeKey}"
    val request = NSMutableURLRequest.requestWithURL(checkNotNull(NSURL.URLWithString(address))).apply {
        setValue("https://www.bilibili.com/", forHTTPHeaderField = "Referer")
    }
    val config = NSURLSessionConfiguration.ephemeralSessionConfiguration().apply {
        HTTPShouldSetCookies = false
        HTTPCookieStorage = null
        URLCredentialStorage = null
        URLCache = null
        requestCachePolicy = NSURLRequestReloadIgnoringLocalCacheData
        timeoutIntervalForResource = 15.0
    }
    val reply = PassportResponse()
    val session = NSURLSession.sessionWithConfiguration(config, delegate = reply, delegateQueue = null)
    try {
        session.dataTaskWithRequest(request).resume()
        reply.read()
    } finally {
        session.invalidateAndCancel()
    }
}

internal suspend fun requestLoginQr(): QrGenerateResult = loginQr(passport(null).first)

internal suspend fun pollLoginQr(code: QrGenerateResult): BiliScanResult {
    val (payload, credentials) = passport(code)
    return loginPoll(payload, credentials)
}
