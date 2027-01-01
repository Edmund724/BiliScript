@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class, kotlinx.cinterop.BetaInteropApi::class)

package com.biliscript.reader

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.biliscript.mobile.core.JsRuntimePort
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

private fun NSData.contents() = ByteArray(length.toInt()).also { target ->
    if (target.isNotEmpty()) target.usePinned { memcpy(it.addressOf(0), bytes, length) }
}

// 每个任务单独接收响应。URLSession 在串行回调队列写入，QuickJS 在引擎线程逐块读取。
private class Call : NSObject(), NSURLSessionDataDelegateProtocol {
    val head = CompletableDeferred<NSHTTPURLResponse>()
    val chunks = Channel<NSData>(Channel.UNLIMITED)
    var task: NSURLSessionDataTask? = null
    var shortLink = false
    var exposeETag = false
    var account: BiliRequestSession? = null
    private var checkedBody: ByteArray? = null
    private var size = 0uL

    override fun URLSession(
        session: NSURLSession,
        task: NSURLSessionTask,
        willPerformHTTPRedirection: NSHTTPURLResponse,
        newRequest: NSURLRequest,
        completionHandler: (NSURLRequest?) -> Unit
    ) {
        // 保留短链最后一跳的 Location 供 worker 校验。模型请求禁止重定向。
        val follow = shortLink && task.originalRequest?.HTTPMethod == "GET" &&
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

    suspend fun inspectAccountResponse(status: Int) {
        val session = account ?: return
        session.checkActive()
        val data = NSMutableData()
        for (chunk in chunks) data.appendData(chunk)
        val body = data.contents()
        session.checkActive()
        session.inspect(status, body)
        checkedBody = body.takeIf { it.isNotEmpty() }
    }

    suspend fun read(): ByteArray? {
        val session = account
        if (session != null) {
            session.checkActive()
            return checkedBody.also { checkedBody = null }
        }
        val next = chunks.receiveCatching()
        next.exceptionOrNull()?.let { throw it }
        return next.getOrNull()?.contents()
    }

    fun cancel() {
        task?.cancel()
        head.completeExceptionally(IllegalStateException("请求已取消"))
        chunks.close()
    }
}

internal class PublicVideo(
    override val link: String? = null, private val listingModels: Boolean = false,
    private val biliSession: BiliRequestSession? = null, private val approvedListUrl: String? = null,
    private val searchProbe: ChatModel? = null, probe: ChatModel? = null,
    private val entry: VideoEntry? = null, private val probeAuthorization: ProbeAuthorization? = null
) : AccountAwareSource {
    private var allowAccount: (String) -> Boolean = { false }
    override fun allowBiliSessionWhen(check: (String) -> Boolean) { allowAccount = check }
    private var recognition: RecognitionRoutes? = null
    private var speech: ((String, String, JsonObject) -> NativeRequest)? = null

    suspend fun <T> withRecognition(
        snapshot: RecognitionSnapshot, dictationKey: String? = null, block: suspend () -> T
    ): T {
        check(recognition == null && speech == null && !listingModels)
        recognition = RecognitionRoutes(snapshot, dictationKey, ::appleHmac)
        return try { block() } finally { recognition = null }
    }

    suspend fun <T> withSpeech(
        authorize: (url: String, method: String, headers: JsonObject) -> NativeRequest, block: suspend () -> T
    ): T {
        check(link == null && biliSession == null && transcription == null && model == null &&
            recognition == null && speech == null && !listingModels && searchProbe == null)
        speech = authorize
        return try { block() } finally { speech = null }
    }

    var transcription: Transcription? = null
    private var models by mutableStateOf<SavedModels?>(null)
    override var model by mutableStateOf(probe)
        private set

    override var translator by mutableStateOf<ChatModel?>(null)
        private set
    override var subtitlePreferences = SubtitlePreferences()
        private set

    fun configure(saved: SavedModels?, subtitles: SubtitlePreferences? = null) {
        models = saved
        val selected = saved?.current
        if (selected?.matches(model) != true) model = selected
        if (subtitles == null) {
            translator = model
            return
        }
        val next = subtitles.translator(saved)
        if (next?.matches(translator) != true || subtitles.targetLanguage != subtitlePreferences.targetLanguage) {
            translator = next
        }
        subtitlePreferences = subtitles
    }

    override fun permits(previous: ChatModel): Boolean =
        if (previous.forSubtitles) previous === translator else models?.permits(previous) ?: previous.matches(model)

    // 主应用与分享扩展共用模型钥匙串。另一个进程的写入不会触发当前窗口的配置刷新。
    private fun checkService(service: ChatModel) {
        if (probeAuthorization != null) return
        val saved = checkNotNull(entry).models(false).requestModels()
        val permitted = if (service.forSubtitles) service.matches(subtitlePreferences.translator(saved))
            else saved?.permits(service) == true
        check(permitted) { "模型或搜索授权已变更，请重新选择平台。" }
    }

    private val session = NSURLSession.sessionWithConfiguration(
        NSURLSessionConfiguration.ephemeralSessionConfiguration().apply {
            HTTPCookieStorage = null
            HTTPShouldSetCookies = false
            URLCredentialStorage = null
            URLCache = null
            timeoutIntervalForResource = 180.0
        }
    )
    private var serial = 0
    private val calls = mutableMapOf<String, Call>()
    override val idle get() = calls.isEmpty()

    override fun loadSource() = sampleBytes("biliscript-core.js").decodeToString()

    private fun serviceRequest(target: NativeRequest, method: String, body: ByteArray?): NSURLRequest {
        val url = requireNotNull(NSURL.URLWithString(target.url))
        require(url.scheme == "https" && url.user == null && url.password == null && !url.host.isNullOrEmpty() &&
            url.fragment == null && url.absoluteString == target.url)
        val request = NSMutableURLRequest.requestWithURL(url)
        request.setTimeoutInterval(90.0)
        if (method == "GET") {
            require(body == null)
        } else {
            require((method == "POST" || method == "PUT") && body != null && body.isNotEmpty())
            request.setHTTPMethod(method)
            request.setHTTPBody(body.usePinned { NSData.create(bytes = it.addressOf(0), length = body.size.toULong()) })
        }
        target.headers.forEach { (name, value) ->
            require(name.lowercase() !in setOf("cookie", "cookie2", "host", "proxy-authorization") && value.validHeader())
            request.setValue(value, forHTTPHeaderField = name)
        }
        return request
    }

    private fun request(
        call: Call, options: JsonObject, body: ByteArray?, generationModel: () -> ChatModel,
        allowAccount: (String) -> Boolean
    ): NSURLRequest {
        val address = options.string("url")
        val url = requireNotNull(NSURL.URLWithString(address))
        val host = url.host?.lowercase().orEmpty()
        require(url.scheme == "https" && url.user == null && url.password == null && host.isNotEmpty())
        require(url.fragment == null && url.absoluteString == address)
        val method = options["method"]?.jsonPrimitive?.content ?: "GET"
        val incoming = options["headers"]?.jsonObject ?: JsonObject(emptyMap())
        if (probeAuthorization != null) check(probeAuthorization.current()) { "平台设置已变更，请重新打开设置。" }
        searchProbe?.let { probe ->
            require(link == null && biliSession == null && !listingModels)
            return serviceRequest(requireNotNull(probe.searchRequest(address, method, incoming)), method, body)
        }
        speech?.let { authorize ->
            require(method == "POST")
            val target = authorize(address, method, incoming)
            require(target.url == address)
            return serviceRequest(target, method, body)
        }
        recognition?.let { route ->
            val media = method == "GET" && transcription != null &&
                (host == "api.bilibili.com" || host.endsWith(".hdslb.com"))
            if (!media) {
                if (probeAuthorization == null) {
                    check(route.snapshot.matches(checkNotNull(entry).recognitionSnapshot())) {
                        "语音识别服务已变更，请重新确认后上传。"
                    }
                }
                val target = route.request(address, method, incoming)
                call.exposeETag = method == "PUT"
                return serviceRequest(target, method, body)
            }
        }
        if (method == "POST") {
            require(!listingModels && transcription == null)
            val service = generationModel()
            checkService(service)
            service.search.request(service, address, method, incoming)?.let { return serviceRequest(it, method, body) }
            val headers = service.requestHeaders(ModelRequest.GENERATE, address, method, incoming)
            return serviceRequest(NativeRequest(address, headers), method, body)
        }
        val request = NSMutableURLRequest.requestWithURL(url)
        val headers = if (listingModels) {
            require(body == null)
            request.setTimeoutInterval(20.0)
            generationModel().requestHeaders(ModelRequest.LIST, address, method, incoming, approvedListUrl)
        } else {
            require(method == "GET" && body == null && url.port == null)
            if (options["shortLinksOnly"]?.jsonPrimitive?.booleanOrNull == true) {
                require(url.isShortLink())
                call.shortLink = true
            } else {
                require(host == "api.bilibili.com" || host.endsWith(".hdslb.com") || host.endsWith(".bilibili.com"))
                val session = biliSession
                if (session != null && host == "api.bilibili.com" &&
                    (transcription == null || recognition != null) &&
                    options["credentials"]?.jsonPrimitive?.content == "include" && allowAccount(address)) {
                    session.checkActive()
                    session.cookieFor(address, method)?.let { cookie ->
                        require(cookie.validHeader())
                        call.account = session
                        request.setValue(cookie, forHTTPHeaderField = "Cookie")
                    }
                }
                options["referrer"]?.jsonPrimitive?.content?.let { referrer ->
                    require(referrer.validHeader() && referrer.startsWith("https://www.bilibili.com/"))
                    request.setValue(referrer, forHTTPHeaderField = "Referer")
                }
            }
            request.setTimeoutInterval((options["timeoutMs"]?.jsonPrimitive?.doubleOrNull ?: 15000.0) / 1000)
            incoming.publicRequestHeaders()
        }
        headers.forEach { (name, value) -> request.setValue(value, forHTTPHeaderField = name) }
        return request
    }

    override fun bind(js: JsRuntimePort, generationModel: () -> ChatModel) {
        val sessionAllowed = allowAccount
        js.installAudio { checkNotNull(transcription) }
        js.bindRecognitionHmac { recognition?.tencent }
        js.function("__httpHasBiliSession") { biliSession != null }
        js.function("__httpReserve") {
            val id = (++serial).toString()
            calls[id] = Call()
            id
        }
        js.asyncFunction("__httpOpen") { args ->
            val call = calls.getValue(args[0] as String)
            val options = (args[1] as String).asObject()
            val request = request(call, options, args[2] as? ByteArray, generationModel, sessionAllowed)
            val task = session.dataTaskWithRequest(request)
            call.task = task
            task.delegate = call
            call.account?.checkActive()
            task.resume()
            val response = call.head.await()
            call.inspectAccountResponse(response.statusCode.toInt())
            buildJsonObject {
                put("url", if (call.shortLink) response.URL?.absoluteString ?: options.string("url") else options.string("url"))
                put("status", response.statusCode)
                putJsonObject("headers") {
                    if (call.shortLink) response.valueForHTTPHeaderField("Location")?.let { put("location", it) }
                    if (call.exposeETag) response.valueForHTTPHeaderField("ETag")?.let { put("etag", it) }
                    response.valueForHTTPHeaderField("Content-Type")?.let { put("content-type", it) }
                    response.valueForHTTPHeaderField("Retry-After")?.let { put("retry-after", it) }
                }
            }.toString()
        }
        js.asyncFunction("__httpRead") { args ->
            calls[args[0] as String]?.read()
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
internal class ModelProbe(
    model: ChatModel, listModels: Boolean, approvedListUrl: String? = null,
    recognition: RecognitionSnapshot?, search: Boolean, authorization: ProbeAuthorization,
    completion: (List<String>?) -> Unit
) {
    private val scope = MainScope()
    private val source = PublicVideo(
        listingModels = listModels, approvedListUrl = approvedListUrl, searchProbe = model.takeIf { search }, probe = model,
        probeAuthorization = authorization
    )

    init {
        scope.launch {
            val thread = newSingleThreadContext("BiliScript-ModelProbe")
            val reader = CoreReader(thread, source, ::installAppleBindings)
            try {
                val result = try {
                    if (search) {
                        val result = reader.evaluateWorker(model.searchProvider(), """
                            return JSON.stringify(await biliscriptCore.settings.testProvider("search", input));
                        """).asObject()
                        if (result.getValue("ok").jsonPrimitive.boolean) emptyList() else null
                    } else if (recognition == null) reader.probe(listModels) else source.withRecognition(recognition) {
                        val data = buildJsonObject { put("recognition", recognition.workerConfig()) }
                        val result = reader.evaluateWorker(data, """
                            $INSTALL_RECOGNITION
                            return JSON.stringify(await biliscriptCore.settings.testProvider("asr", recognition.service));
                        """, WorkerSettings()).asObject()
                        if (result.getValue("ok").jsonPrimitive.boolean) emptyList() else null
                    }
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
