package com.biliscript.harmony

import com.biliscript.mobile.core.*
import com.biliscript.mobile.reader.*
import com.biliscript.mobile.settings.VideoOpenMode
import kotlin.io.encoding.Base64
import kotlinx.coroutines.*
import kotlinx.serialization.json.*

internal data class HarmonyChatVideoRequest(
    val clipKey: String,
    val clip: JsonObject,
    val transcribe: Boolean,
    val stop: CompletableDeferred<Boolean>
)

internal class HarmonyLinkedTranscriptionHandle(
    val clipKey: String,
    val metadata: JsonObject
) {
    private var active: HarmonyTranscription? = null
    private var cancelled = false

    fun attach(task: HarmonyTranscription): Boolean {
        if (cancelled) {
            task.stop()
            return false
        }
        active = task
        return true
    }

    fun detach(task: HarmonyTranscription) {
        if (active === task) active = null
    }

    fun stop() {
        cancelled = true
        active?.stop()
    }

    fun stopIfChanged() {
        active?.stopIfChanged()
    }
}

internal suspend fun transcribeHarmonyClip(
    workerSource: String,
    handle: HarmonyLinkedTranscriptionHandle,
    archive: ArkVideoArchive,
    asr: HarmonyAsrStore,
    models: HarmonyModelStore,
    account: HarmonyBiliRequestSession?,
    loopbackRoutes: Map<String, String>,
    stop: Deferred<Boolean>,
    notify: (AsrProgressFrame) -> Unit = {}
): String? {
    account?.checkActive()
    val storage = MemoryStorage(cache = null, deferCacheWrites = false, invalidation = archive)
    storage.resumeChunks(handle.clipKey, archive)
    return try {
        val fields = withIsolatedJsvm(
            workerSource = workerSource,
            name = "BiliScript-LinkedAsr",
            storage = storage,
            installExtra = { scope, js ->
                val task = HarmonyTranscription(scope, asr, models, account, loopbackRoutes, notify)
                if (!handle.attach(task)) {
                    task.close()
                    return@withIsolatedJsvm AutoCloseable {}
                }
                task.install(js, storage)
                val watcher = scope.launch {
                    if (stop.await()) handle.stop()
                }
                AutoCloseable {
                    watcher.cancel()
                    handle.detach(task)
                    task.close()
                }
            }
        ) { js ->
            if (stop.isCompleted) null else {
                // 在独立 JSVM 中直接复用与主动转写相同的核心调度、预览与分片缓存逻辑。
                val snapshot = asr.readSnapshot()
                val provider = snapshot.effectiveProvider?.takeIf { snapshot.canAutoTranscribe }
                    ?: throw ReadingSubtitleUnavailable("请先在字幕识别设置中启用服务并核对计费。")
                val deepSeek = if (provider.type == "deepseek-asr") {
                    val selected = models.readSnapshot().items.first(::isHarmonyOfficialDeepSeekAi)
                    checkNotNull(models.authorityForSaved(selected.id))
                } else null
                val routes = HarmonyTranscriptionRoutes(provider, asr, deepSeek)
                val payload = buildJsonObject {
                    put("metadata", handle.metadata)
                    put("service", routes.workerProvider())
                    putJsonArray("ai") { deepSeek?.let { add(it.toWorkerProviderJson()) } }
                    put("language", snapshot.language)
                    put("confirmed", snapshot.siliconFlowPaidConfirmed)
                }
                val result = js.evaluateWorkerJson(payload, TRANSCRIBE_WORKER_SCRIPT)
                if (result == "null" || (stop.isCompleted && stop.await())) null else {
                    val parsed = Json.parseToJsonElement(result).jsonObject
                    parsed.optNonBlankString("error")?.let { throw ReadingSubtitleUnavailable(it) }
                    parsed
                }
            }
        }
        currentCoroutineContext().ensureActive()
        account?.checkActive()
        if (fields == null || (stop.isCompleted && stop.await())) return null
        check(fields.optRawString("subtitleSource") == "offscreen_asr" && fields.optRawString("selectedSubtitleId") == "asr")
        fields.toString()
    } finally {
        storage.detachChunks()
    }
}

private const val TRANSCRIBE_WORKER_SCRIPT = """
    const {metadata, service, ai, language, confirmed} = input;
    const {clipKey, aid, url, title, description, duration} = metadata;
    const [site, bvid, cid] = clipKey.split("|");
    const clip = {site, bvid, cid, aid, url, title, description, videoDuration:duration};
    const {settings} = biliscriptCore;
    await settings.saveProviders("ai", ai);
    await settings.saveProviders("asr", [service]);
    await settings.saveSettings({
        activeAsrProviderId: service.id, asrLanguage: language, asrSiliconFlowPaidConfirmed: confirmed
    });
    const controller = new AbortController();
    __aiWaitStop().then(stop => { if (stop) controller.abort(); });
    try {
        const fields = await biliscriptCore.runSubtitleTask({
            kind:"asr", clipKey, providerId:service.id, requestId:__winterUuid(),
            previewKey:"asr-preview:" + clipKey
        }, clip, controller.signal);
        return controller.signal.aborted ? null : fields;
    } catch (error) {
        if (controller.signal.aborted) return null;
        throw error;
    } finally {
        __aiComplete();
    }
"""

internal fun ReadingFlow.startHarmonyTranscription(
    asr: HarmonyAsrStore,
    models: HarmonyModelStore,
    onCompleted: (ReadingSession, VideoOpenMode, ReadingFlow.TranscriptionOutcome) -> Unit = { _, _, _ -> },
    update: (HarmonyTranscriptionState) -> Unit
): Job? {
    var frame: AsrProgressFrame? = null
    return startTranscription(
        run = { session, progress ->
            update(HarmonyTranscriptionState(running = true))
            (session as PublicReadingSession).transcribe(asr, models) {
                if (state.value.session === session) {
                    frame = it
                    progress(it.message)
                    update(HarmonyTranscriptionState(frame, running = true))
                }
            }
        },
        onFinished = { session, destination, outcome ->
            if (state.value.session === session) update(HarmonyTranscriptionState(frame))
            onCompleted(session, destination, outcome)
        }
    )
}

internal class HarmonyTranscription(
    private val scope: CoroutineScope,
    private val asr: HarmonyAsrStore,
    private val models: HarmonyModelStore,
    private val account: HarmonyBiliRequestSession?,
    private val loopbackRoutes: Map<String, String>,
    private val notify: (AsrProgressFrame) -> Unit
) : AutoCloseable {
    private val snapshot = asr.readSnapshot()
    private val provider = snapshot.effectiveProvider?.takeIf { snapshot.canAutoTranscribe }
        ?: throw ReadingSubtitleUnavailable("请先在字幕识别设置中启用服务并核对计费。")
    private val deepSeek = if (provider.type == "deepseek-asr") {
        val selected = models.readSnapshot().items.first(::isHarmonyOfficialDeepSeekAi)
        checkNotNull(models.authorityForSaved(selected.id))
    } else null
    private val routes = HarmonyTranscriptionRoutes(provider, asr, deepSeek)
    private val cancellation = CompletableDeferred<Boolean>()
    private val decoder = HarmonyAudioDecoder(loopbackRoutes)
    private val pending = mutableMapOf<String, RcpCall>()
    private val playbackBodies = mutableMapOf<String, ByteArray>()
    private var serial = 0

    fun stop() {
        cancellation.complete(true)
    }

    fun stopIfChanged() {
        val current = asr.readSnapshot()
        if (!current.canAutoTranscribe || current.effectiveProvider != provider || current.language != snapshot.language ||
            deepSeek != null && models.authorityForSaved(deepSeek.providerId)?.credentialRef != deepSeek.credentialRef
        ) stop()
    }

    override fun close() {
        stop()
        pending.values.forEach { it.cancel() }
        pending.clear()
        playbackBodies.clear()
        decoder.close()
    }

    fun install(js: JsRuntimePort, storage: MemoryStorage) {
        val guard = AsrPreviewProgressGuard()
        var pcm = ByteArray(0)
        js.function("__winterBase64") { Base64.encode(it.single() as ByteArray) }
        js.function("__winterUnbase64") { Base64.decode(it.single() as String) }
        js.function("__winterSha256") { (it.single() as ByteArray).sha256() }
        routes.install(js)
        js.function("__httpHasBiliSession") { account != null }
        js.function("__httpReserve") { (++serial).toString().also { pending[it] = RcpCall() } }
        js.asyncFunction("__httpOpen") {
            request(it[0] as String, Json.parseToJsonElement(it[1] as String).jsonObject, it[2] as ByteArray?)
        }
        js.asyncFunction("__httpRead") {
            val id = it.single() as String
            playbackBodies.remove(id) ?: pending[id]?.read()
        }
        js.function("__httpCancel") {
            val id = it.single() as String
            playbackBodies.remove(id)
            pending.remove(id)?.cancel()
        }
        js.asyncFunction("__audioOpen") {
            account?.checkActive()
            decoder.open(Json.decodeFromString<List<String>>(it.single() as String))
        }
        js.asyncFunction("__audioRead") { pcm = decoder.read() }
        js.function("__audioTake") { pcm.also { pcm = ByteArray(0) } }
        js.function("__audioPeak") { decoder.peak }
        js.function("__audioClose") { decoder.close() }
        js.asyncFunction("__aiWaitStop") { cancellation.await() }
        js.function("__aiComplete") {
            cancellation.complete(false)
            Unit
        }
        js.function("__subtitleProgress") {
            if (!cancellation.isCompleted) {
                val status = Json.parseToJsonElement(it.single() as String).jsonObject
                guard.accept(status)?.let(notify)
            }
            Unit
        }
        js.function("__subtitleBeginSave") {
            stopIfChanged()
            account?.checkActive()
            // worker 随后清空自己的分片。磁盘分片仅在成稿写入 ArkData 的同一事务内删除。
            val saving = cancellation.complete(false)
            if (saving) storage.detachChunks()
            saving
        }
    }

    suspend fun execute(js: JsvmRuntime, metadata: JsonObject): JsonObject? {
        val payload = buildJsonObject {
            put("metadata", metadata)
            put("service", routes.workerProvider())
            putJsonArray("ai") { deepSeek?.let { add(it.toWorkerProviderJson()) } }
            put("language", snapshot.language)
            put("confirmed", snapshot.siliconFlowPaidConfirmed)
        }
        val result = js.evaluateWorkerJson(payload, TRANSCRIBE_WORKER_SCRIPT)
        if (result == "null" || cancellation.await()) return null
        val fields = Json.parseToJsonElement(result).jsonObject
        fields.optNonBlankString("error")?.let { throw ReadingSubtitleUnavailable(it) }
        return fields
    }

    private suspend fun request(id: String, options: JsonObject, body: ByteArray?): String {
        account?.checkActive()
        stopIfChanged()
        check(!cancellation.isCompleted)
        val url = options.getValue("url").jsonPrimitive.content
        val method = options.optRawString("method")?.uppercase() ?: "GET"
        val playback = isBiliPlaybackReadUrl(url)
        val target = if (playback) {
            require(body == null && isBiliAllowedReadUrl(url, method, BILI_PLAYBACK_READ_PATHS))
            val headers = mutableMapOf("Referer" to "https://www.bilibili.com/")
            account?.cookieFor(url, method)?.let { headers["Cookie"] = it }
            TranscriptionTarget(url, headers)
        } else {
            routes.authorize(url, method, options["headers"]?.jsonObject ?: JsonObject(emptyMap()))
        }
        val timeout = options.optIntFlexible("timeoutMs")?.coerceIn(1000, 180000) ?: 60000
        val call = pending.getValue(id)
        val address = if (loopbackRoutes.isEmpty()) target.url else {
            val route = loopbackRoutes.entries.single { target.url.startsWith(it.key + "/") }
            route.value + target.url.removePrefix(route.key)
        }
        call.start(scope, address, method, target.headers, body, timeout.toUInt())
        val head = call.head.await()
        require(head.status !in 300..399)
        if (playback && account != null) {
            val bytes = call.readSessionBody()
            pending.remove(id)
            account.inspect(head.status, bytes)
            playbackBodies[id] = bytes
        }
        return buildJsonObject {
            put("url", url)
            put("status", head.status)
            putJsonObject("headers") {
                head.type?.let { put("content-type", it) }
                head.etag?.let { put("etag", it) }
            }
        }.toString()
    }
}
