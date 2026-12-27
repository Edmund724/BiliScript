@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class, kotlinx.cinterop.BetaInteropApi::class, ExperimentalUnsignedTypes::class)

package com.biliscript.reader

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.dokar.quickjs.QuickJs
import com.dokar.quickjs.binding.asyncFunction
import com.dokar.quickjs.binding.function
import kotlinx.cinterop.*
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.DelicateCoroutinesApi
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.newSingleThreadContext
import kotlinx.coroutines.withContext
import kotlinx.coroutines.channels.Channel
import kotlinx.serialization.json.*
import platform.Foundation.*
import platform.darwin.NSObject
import platform.posix.memcpy

private fun NSURL.isShortLink() = scheme == "https" && user == null && password == null &&
    port == null && host?.lowercase() in setOf("b23.tv", "bili2233.cn")

// 每个任务单独接收响应。URLSession 在串行回调队列写入，QuickJS 在引擎线程逐块读取。
private class Call : NSObject(), NSURLSessionDataDelegateProtocol {
    val head = CompletableDeferred<NSHTTPURLResponse>()
    val chunks = Channel<NSData>(Channel.UNLIMITED)
    var task: NSURLSessionDataTask? = null
    private var size = 0uL

    override fun URLSession(
        session: NSURLSession,
        task: NSURLSessionTask,
        willPerformHTTPRedirection: NSHTTPURLResponse,
        newRequest: NSURLRequest,
        completionHandler: (NSURLRequest?) -> Unit
    ) {
        // 保留短链最后一跳的 Location 供 worker 校验。模型请求禁止重定向。
        val follow = task.originalRequest?.HTTPMethod == "GET" &&
            task.originalRequest?.URL?.isShortLink() == true && newRequest.URL?.isShortLink() == true
        completionHandler(if (follow) newRequest else null)
    }

    override fun URLSession(
        session: NSURLSession,
        dataTask: NSURLSessionDataTask,
        didReceiveResponse: NSURLResponse,
        completionHandler: (NSURLSessionResponseDisposition) -> Unit
    ) {
        if (didReceiveResponse is NSHTTPURLResponse) {
            head.complete(didReceiveResponse)
            completionHandler(NSURLSessionResponseAllow)
        } else {
            completionHandler(NSURLSessionResponseCancel)
        }
    }

    override fun URLSession(session: NSURLSession, dataTask: NSURLSessionDataTask, didReceiveData: NSData) {
        size += didReceiveData.length
        if (size > 16_777_216uL) {
            chunks.close(IllegalStateException("响应过大"))
            dataTask.cancel()
        } else if (didReceiveData.length > 0uL) {
            chunks.trySend(didReceiveData)
        }
    }

    override fun URLSession(session: NSURLSession, task: NSURLSessionTask, didCompleteWithError: NSError?) {
        val failure = if (didCompleteWithError == null && head.isCompleted) null else IllegalStateException("网络请求失败")
        if (failure != null) head.completeExceptionally(failure)
        chunks.close(failure)
    }

    fun cancel() {
        task?.cancel()
        head.completeExceptionally(IllegalStateException("请求已取消"))
        chunks.close()
    }
}

internal class PublicVideo(override val link: String? = null, private val listingModels: Boolean = false) : ReaderSource {
    var transcription: Transcription? = null
    override var model by mutableStateOf<ChatModel?>(null)
    private val session = NSURLSession.sessionWithConfiguration(
        NSURLSessionConfiguration.ephemeralSessionConfiguration().apply {
            HTTPCookieStorage = null
            URLCredentialStorage = null
            URLCache = null
            timeoutIntervalForResource = 180.0
        }
    )
    private var serial = 0
    private val calls = mutableMapOf<String, Call>()
    override val idle get() = calls.isEmpty()

    override fun loadSource() = sampleBytes("biliscript-core.js").decodeToString()

    private fun request(options: JsonObject, body: UByteArray?, generationModel: () -> ChatModel): NSURLRequest {
        val url = requireNotNull(NSURL.URLWithString(options.string("url")))
        val host = url.host?.lowercase().orEmpty()
        require(url.scheme == "https" && url.user == null && url.password == null && host.isNotEmpty())
        val method = options["method"]?.jsonPrimitive?.content ?: "GET"
        val request = NSMutableURLRequest.requestWithURL(url)
        if (listingModels) {
            val service = generationModel()
            require(method == "GET" && body == null && url.absoluteString == service.modelsUrl)
            request.setValue("Bearer " + service.apiKey, forHTTPHeaderField = "Authorization")
            request.setTimeoutInterval(20.0)
        } else if (method == "POST") {
            val task = transcription
            val service = task?.service ?: generationModel()
            val path = if (task == null) "/chat/completions" else "/audio/transcriptions"
            require(url.absoluteString == service.baseUrl + path)
            require(body != null && body.isNotEmpty())
            request.setHTTPMethod("POST")
            request.setHTTPBody(body.usePinned { NSData.create(bytes = it.addressOf(0), length = body.size.toULong()) })
            // 密钥只在原生层写入用户指定的终点。
            request.setValue("Bearer " + service.apiKey, forHTTPHeaderField = "Authorization")
            request.setTimeoutInterval(90.0)
        } else {
            require(method == "GET" && body == null && url.port == null)
            if (options["shortLinksOnly"]?.jsonPrimitive?.booleanOrNull == true) {
                require(url.isShortLink())
            } else {
                require(host == "api.bilibili.com" || host.endsWith(".hdslb.com") || host.endsWith(".bilibili.com"))
            }
            request.setTimeoutInterval((options["timeoutMs"]?.jsonPrimitive?.doubleOrNull ?: 15000.0) / 1000)
        }
        options["headers"]?.jsonObject?.forEach { (name, value) ->
            if (!name.equals("Authorization", ignoreCase = true)) {
                request.setValue(value.jsonPrimitive.content, forHTTPHeaderField = name)
            }
        }
        options["referrer"]?.jsonPrimitive?.content?.let { request.setValue(it, forHTTPHeaderField = "Referer") }
        return request
    }

    override fun bind(js: QuickJs, generationModel: () -> ChatModel) {
        js.installAudio { checkNotNull(transcription) }
        js.function("__httpReserve") {
            val id = (++serial).toString()
            calls[id] = Call()
            id
        }
        js.asyncFunction("__httpOpen") { args ->
            val call = calls.getValue(args[0] as String)
            val request = request((args[1] as String).asObject(), args[2] as? UByteArray, generationModel)
            val task = session.dataTaskWithRequest(request)
            call.task = task
            task.delegate = call
            task.resume()
            val response = call.head.await()
            buildJsonObject {
                put("url", response.URL?.absoluteString ?: request.URL?.absoluteString)
                put("status", response.statusCode)
                putJsonObject("headers") {
                    response.valueForHTTPHeaderField("Location")?.let { put("location", it) }
                    response.valueForHTTPHeaderField("Content-Type")?.let { put("content-type", it) }
                    response.valueForHTTPHeaderField("Retry-After")?.let { put("retry-after", it) }
                }
            }.toString()
        }
        js.asyncFunction("__httpRead") { args ->
            val call = calls[args[0] as String] ?: return@asyncFunction null
            val chunk = call.chunks.receiveCatching()
            chunk.exceptionOrNull()?.let { throw it }
            val data = chunk.getOrNull() ?: return@asyncFunction null
            ByteArray(data.length.toInt()).also { bytes ->
                bytes.usePinned { memcpy(it.addressOf(0), data.bytes, data.length) }
            }.asUByteArray()
        }
        js.function("__httpCancel") { args ->
            calls.remove(args[0] as String)?.cancel()
            Unit
        }
    }

    fun close() = session.invalidateAndCancel()
}

// 设置页单次探测使用独立的网络会话，避免改变正在阅读的视频和已保存的模型。
@OptIn(DelicateCoroutinesApi::class, ExperimentalCoroutinesApi::class)
internal class ModelProbe(model: ChatModel, listModels: Boolean, completion: (List<String>?) -> Unit) {
    private val scope = MainScope()
    private val source = PublicVideo(listingModels = listModels).also { it.model = model }

    init {
        scope.launch {
            val thread = newSingleThreadContext("BiliScript-ModelProbe")
            val reader = CoreReader(thread, source, ::installAppleBindings)
            try {
                val result = try {
                    reader.probe(listModels)
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    null
                }
                completion(result)
            } finally {
                source.close()
                try {
                    withContext(NonCancellable) { reader.close() }
                } finally {
                    thread.close()
                }
            }
        }
    }

    fun cancel() {
        source.close()
        scope.cancel()
    }
}
