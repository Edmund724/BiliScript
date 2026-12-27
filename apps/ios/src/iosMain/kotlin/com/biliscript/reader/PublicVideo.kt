@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class, ExperimentalUnsignedTypes::class)

package com.biliscript.reader

import com.dokar.quickjs.QuickJs
import com.dokar.quickjs.binding.asyncFunction
import com.dokar.quickjs.binding.function
import kotlinx.cinterop.*
import kotlinx.coroutines.CompletableDeferred
import kotlinx.serialization.json.*
import platform.Foundation.*
import platform.darwin.NSObject
import platform.posix.memcpy

// 短链的 Location 由 worker 校验并解析分 P。系统自动跳转会丢失这个响应头。
private class NoRedirect : NSObject(), NSURLSessionTaskDelegateProtocol {
    override fun URLSession(
        session: NSURLSession,
        task: NSURLSessionTask,
        willPerformHTTPRedirection: NSHTTPURLResponse,
        newRequest: NSURLRequest,
        completionHandler: (NSURLRequest?) -> Unit
    ) = completionHandler(null)
}

internal class PublicVideo(override val link: String) : ReaderSource {
    private val session = NSURLSession.sessionWithConfiguration(
        NSURLSessionConfiguration.ephemeralSessionConfiguration().apply {
            HTTPCookieStorage = null
            URLCredentialStorage = null
            URLCache = null
            timeoutIntervalForResource = 30.0
        }, NoRedirect(), null
    )
    private class Call {
        val reply = CompletableDeferred<Pair<NSHTTPURLResponse, NSData>>()
        var task: NSURLSessionDataTask? = null
        var body: NSData? = null
    }
    private var serial = 0
    private val calls = mutableMapOf<String, Call>()
    override val idle get() = calls.isEmpty()

    override fun loadSource() = sampleBytes("biliscript-core.js").decodeToString()

    private fun request(options: JsonObject): NSURLRequest {
        val url = requireNotNull(NSURL.URLWithString(options.string("url")))
        val host = url.host?.lowercase().orEmpty()
        require(url.scheme == "https" && url.user == null && url.password == null && url.port == null)
        require((options["method"]?.jsonPrimitive?.content ?: "GET") == "GET")
        if (options["shortLinksOnly"]?.jsonPrimitive?.booleanOrNull == true) {
            require(host == "b23.tv" || host == "bili2233.cn")
        } else {
            require(host == "api.bilibili.com" || host.endsWith(".hdslb.com") || host.endsWith(".bilibili.com"))
        }
        return NSMutableURLRequest.requestWithURL(url).apply {
            setTimeoutInterval((options["timeoutMs"]?.jsonPrimitive?.doubleOrNull ?: 15000.0) / 1000)
            options["headers"]?.jsonObject?.forEach { (name, value) ->
                setValue(value.jsonPrimitive.content, forHTTPHeaderField = name)
            }
            options["referrer"]?.jsonPrimitive?.content?.let { setValue(it, forHTTPHeaderField = "Referer") }
        }
    }

    override fun bind(js: QuickJs) {
        js.function("__httpReserve") {
            val id = (++serial).toString()
            calls[id] = Call()
            id
        }
        js.asyncFunction("__httpOpen") { args ->
            val call = calls.getValue(args[0] as String)
            val request = request((args[1] as String).asObject())
            val task = session.dataTaskWithRequest(request) { data, response, error ->
                if (error != null || response !is NSHTTPURLResponse || data == null || data.length > 16_777_216uL) {
                    call.reply.completeExceptionally(IllegalStateException("视频请求失败"))
                } else {
                    call.reply.complete(response to data)
                }
            }
            call.task = task
            task.resume()
            val (response, data) = call.reply.await()
            call.body = data
            buildJsonObject {
                put("url", request.URL?.absoluteString)
                put("status", response.statusCode)
                putJsonObject("headers") {
                    response.valueForHTTPHeaderField("Location")?.let { put("location", it) }
                }
            }.toString()
        }
        js.asyncFunction("__httpRead") { args ->
            val call = calls[args[0] as String] ?: return@asyncFunction null
            val data = call.body ?: return@asyncFunction null
            call.body = null
            if (data.length == 0uL) return@asyncFunction null
            ByteArray(data.length.toInt()).also { bytes ->
                bytes.usePinned { memcpy(it.addressOf(0), data.bytes, data.length) }
            }.asUByteArray()
        }
        js.function("__httpCancel") { args ->
            calls.remove(args[0] as String)?.task?.cancel()
            Unit
        }
    }

    fun close() = session.invalidateAndCancel()
}
