@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.biliscript.harmony

import com.biliscript.mobile.core.*
import com.biliscript.mobile.reader.*
import kotlin.time.TimeSource
import kotlin.uuid.Uuid
import kotlinx.cinterop.COpaquePointer
import kotlinx.cinterop.reinterpret
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.*

internal data class VideoTrack(
    val id: String,
    val label: String,
    val cues: List<ReaderCue>,
    val language: String = id,
    val timestampsReliable: Boolean = true
) {
    val snapshot = TrackSnapshot(id, cues.map(ReaderCue::from))
}

internal class PublicVideo(
    override val clipKey: String,
    override val title: String,
    override val author: String,
    override val url: String,
    override val coverUrl: String,
    override val pageIndex: Int,
    override val pages: List<VideoPageItem>,
    val choices: List<VideoTrack>,
    val uploadDate: String = "",
    val offline: Boolean = false,
    val aid: String? = null,
    val duration: Double = 0.0,
    val description: String = "",
    val authorMid: String? = null,
    val chapters: List<OverviewChapter> = emptyList(),
    val seasonId: String? = null
) : ReadingClip {
    val bvid = clipKey.substringAfter('|').substringBefore('|')
    val cid = clipKey.substringAfterLast('|')
    private val loaded = choices.associateByTo(mutableMapOf()) { it.id }
    override val tracks get() = loaded.values.map(VideoTrack::snapshot)
    override fun summaryText(): String = summaryForTrack(choices.first())

    fun summaryForTrack(track: VideoTrack): String {
        val part = if (pageIndex > 1) "P$pageIndex" else null
        return summaryText(title, author, url, track.cues, part)
    }

    fun toMeta(): HarmonyVideoMeta = HarmonyVideoMeta(
        clipKey = clipKey,
        bvid = bvid,
        title = title,
        author = author,
        url = url,
        uploadDate = uploadDate,
        pageIndex = pageIndex
    )

    fun track(id: String) = loaded.getValue(id)
    fun store(track: VideoTrack) { loaded[track.id] = track }
}

internal interface TimedReaderCue : ReaderCue {
    val to: Double
}

internal fun ReaderCue.endTime(next: ReaderCue? = null): Double = when (this) {
    is TimedReaderCue -> maxOf(from, to)
    else -> next?.from?.takeIf { it > from } ?: (from + 2.0)
}

private data class Cue(
    override val from: Double,
    override val to: Double,
    override val content: String
) : TimedReaderCue

private fun JsonElement.cues() = jsonArray.map {
    val cue = it.jsonObject
    val from = checkNotNull(cue.optFiniteDouble("from"))
    val to = cue.optFiniteDouble("to") ?: from
    Cue(from, maxOf(from, to), checkNotNull(cue.optNonBlankString("content")))
}

private fun JsonObject.video(transcript: JsonObject? = null): PublicVideo {
    val body = (transcript?.get("subtitleBody") ?: getValue("body")).cues()
    if (body.isEmpty()) {
        val reason = optRawString("reason")
        val state = optRawString("state")
        throw ReadingSubtitleUnavailable(
            if (reason == null && state == "error") "字幕获取失败，请检查网络后重试。"
            else formatNoSubtitleReason(reason),
            asrEligible = optBooleanOrFalse("eligible"), reason = reason, fetchState = state
        )
    }
    val selected = checkNotNull(transcript?.optNonBlankString("selectedSubtitleId") ?: optNonBlankString("selected"))
    val choices = (transcript?.get("subtitleOptions") ?: getValue("options")).jsonArray.map {
        val option = it.jsonObject
        val id = checkNotNull(option.optNonBlankString("id"))
        val label = option.optNonBlankString("lanDoc") ?: option.optNonBlankString("lan") ?: id
        VideoTrack(
            id, label, if (id == selected) body else emptyList(),
            language = option.optNonBlankString("lan") ?: id,
            timestampsReliable = id == selected && (transcript ?: this).optBooleanOrFalse("timestampsReliable")
        )
    }.sortedByDescending { it.id == selected }
    check(choices.first().id == selected)
    val page = getValue("page").jsonPrimitive.int
    val pages = getValue("pages").jsonArray.mapIndexed { index, item ->
        val fields = item.jsonObject
        VideoPageItem(fields.getValue("title").jsonPrimitive.content, fields.getValue("input").jsonPrimitive.content, index + 1)
    }
    return PublicVideo(
        clipKey = getValue("clipKey").jsonPrimitive.content,
        title = getValue("title").jsonPrimitive.content + if (pages.size > 1) " · P$page" else "",
        author = optRawString("author").orEmpty(),
        url = getValue("url").jsonPrimitive.content,
        coverUrl = optRawString("cover").orEmpty().substringBefore('?').substringBefore('#'),
        pageIndex = page, pages = pages, choices = choices,
        uploadDate = optRawString("uploadDate").orEmpty(),
        offline = this["offline"]?.jsonPrimitive?.booleanOrNull == true,
        aid = optNonBlankString("aid"),
        duration = optFiniteDouble("duration") ?: 0.0,
        description = optRawString("description").orEmpty(),
        authorMid = optNonBlankString("authorMid"),
        seasonId = optNonBlankString("seasonId"),
        chapters = (this["chapters"] as? JsonArray).orEmpty().map { decodeOverviewChapter(it.jsonObject) }
    )
}

private val webAddress = Regex("""(https?)://([A-Za-z0-9.-]+)(?::(\d+))?(/[^?#]*)?(\?[^#]*)?(#.*)?""", RegexOption.IGNORE_CASE)

internal fun webParts(input: String, base: String): String? {
    val absolute = when {
        input.startsWith("//") -> "https:$input"
        input.startsWith("/") -> base.substringBefore("://") + "://" + base.substringAfter("://").substringBefore('/') + input
        else -> input
    }
    if (absolute.any { it.isWhitespace() || it.isISOControl() || it == '\\' }) return null
    val (scheme, host, port, path, search, hash) = webAddress.matchEntire(absolute)?.destructured ?: return null
    return buildJsonObject {
        put("protocol", scheme.lowercase() + ":")
        put("hostname", host.lowercase())
        put("port", port)
        put("username", "")
        put("password", "")
        put("pathname", path.ifEmpty { "/" })
        put("search", search)
        put("hash", hash)
    }.toString()
}

internal fun JsRuntimePort.bindClock() {
    val start = TimeSource.Monotonic.markNow()
    var timer = CompletableDeferred<Unit>()
    var generation = 0
    var delayMs = -1L
    function("__winterNow") { start.elapsedNow().inWholeMicroseconds / 1000.0 }
    function("__winterSchedule") {
        timer.complete(Unit)
        timer = CompletableDeferred()
        delayMs = (it.first() as Number).toLong()
        ++generation
    }
    asyncFunction("__winterWait") {
        val token = (it.single() as Number).toInt()
        if (token == generation) withTimeoutOrNull(delayMs) { timer.await() }
        token == generation
    }
}

internal class PublicReadingSession(
    override val link: String,
    private val vm: ReaderVm,
    private val segments: COpaquePointer,
    private val fixture: Boolean,
    private val scope: CoroutineScope,
    private val archive: ArkVideoArchive,
    private val biliSession: HarmonyBiliRequestSession? = null,
    private val loopbackRoutes: Map<String, String> = emptyMap(),
    private val workerSource: String? = null,
    observeRequest: ((method: String, hasBody: Boolean) -> Unit)? = null
) : ReadingSession {
    override var video: PublicVideo? = null
        private set
    override var entered = false
        private set
    var cacheError: String? = null
        private set
    private var pending: JsonObject? = null
    val transcriptionTitle get() = pending?.let {
        val title = it.optNonBlankString("title") ?: return@let null
        "P${it.getValue("page").jsonPrimitive.int} · $title"
    }
    private var transcription: HarmonyTranscription? = null
    override val clipKey get() = video?.clipKey ?: pending?.optNonBlankString("clipKey").orEmpty()
    override val sample = false
    override var transcriptionData: String? = null
        private set
    override fun matches(target: String?, permit: Any?) = link == target && biliSession === permit
    override fun activeTask(): ActiveSessionTask? = null
    override fun reloadServices() = Unit
    override fun stopIfRecognitionChanged() {
        transcription?.stopIfChanged()
    }
    override fun stop() {
        transcription?.stop()
    }

    private val storage = MemoryStorage(
        cache = archive.takeIf { biliSession == null },
        deferCacheWrites = true,
        invalidation = archive
    )
    private val http = HarmonyHttp(
        scope = scope,
        asset = null,
        responses = when {
            !fixture -> null
            archive.videos.any { it.url == link } -> emptyMap()
            else -> readingResponses
        },
        biliSession = biliSession,
        allowedPaths = readingPaths,
        loopbackRoutes = loopbackRoutes,
        observeRequest = observeRequest
    )
    private var js: JsvmRuntime? = null
    private val evaluation = Mutex()
    private var closed = false
    private var resolved: ReadingInput.Video? = null
    private var input = ""
    private var output: String? = null
    private var partSearchStop: CompletableDeferred<Boolean>? = null

    private suspend fun install(runtime: JsvmRuntime, recognition: HarmonyTranscription? = null) {
        runtime.bindClock()
        runtime.nativeFunction("__winterSegments", segments.reinterpret())
        runtime.function("__winterUrl") { args -> webParts(args[0] as String, args[1] as String) }
        runtime.function("__winterInput") { input }
        runtime.function("__winterResolve") { output = it.single() as String }
        if (recognition == null) {
            http.install(runtime)
            runtime.asyncFunction("__matchPartSubtitles") { matchPartSubtitles(it.single() as String) }
            runtime.asyncFunction("__partSearchWaitStop") { checkNotNull(partSearchStop).await() }
            runtime.function("__partSearchComplete") { partSearchStop?.complete(false) }
        } else recognition.install(runtime, storage)
        runtime.function("__winterUuid") { Uuid.random().toString() }
        runtime.function("__winterEncode") { (it.single() as String).encodeToByteArray() }
        runtime.function("__winterDecode") {
            val bytes = it[0] as ByteArray
            val tail = if (it[2] == true) bytes.utf8IncompleteTail() else 0
            val text = bytes.decodeToString(endIndex = bytes.size - tail, throwOnInvalidSequence = it[1] == true)
            buildJsonArray { add(text); add(tail) }.toString()
        }
        storage.bind(runtime)
        runtime.evaluate(workerSource ?: readResourceBytes("biliscript-core.js").decodeToString(), "biliscript-core.js")
    }

    private suspend fun run(
        payload: String, command: String, searchStop: CompletableDeferred<Boolean>? = null
    ): String = evaluation.withLock {
        if (searchStop?.isCompleted == true) throw CancellationException("已取消字幕检索")
        check(!closed)
        val runtime = js ?: vm.session().also {
            try {
                install(it)
                js = it
            } catch (failure: Throwable) {
                storage.unbind(it)
                it.close()
                throw failure
            }
        }
        partSearchStop = searchStop
        input = payload
        output = null
        try {
            runtime.evaluate("""
                void __winterEvaluate(async () => {
                    const reader = biliscriptCore.reader;
                    const input = __winterInput();
                    $command
                }).then(__winterResolve, () => {})
            """, "public-reader.js")
            storage.assertIdle()
            checkNotNull(output)
        } finally {
            partSearchStop = null
            input = ""
            output = null
        }
    }

    override suspend fun resolveRedirect(): MobileArticle? {
        if (resolved != null || video != null) return null
        biliSession?.checkActive()
        val target = run(link, "return JSON.stringify(await reader.resolveReadingInput(input));")
        biliSession?.checkActive()
        return when (val result = decodeReadingInput(target)) {
            is ReadingInput.Article -> result.article
            is ReadingInput.Video -> {
                resolved = result
                null
            }
        }
    }

    override suspend fun prepare(readCachedTranscript: suspend (String) -> String?): PublicVideo {
        biliSession?.checkActive()
        video?.let { return it }
        val result = Json.parseToJsonElement(run(resolved?.input ?: link, """
            const {clipKey, clip, pages, offline, asrEligible} = await reader.open(input);
            return JSON.stringify({
                clipKey, pages, offline, title:clip.title, author:clip.author, url:clip.url, cover:clip.coverUrl,
                uploadDate:clip.uploadDate || "", aid:clip.aid, authorMid:clip.authorMid, chapters:clip.chapters,
                duration:clip.videoDuration, description:clip.description, timestampsReliable:clip.timestampsReliable,
                seasonId:clip.seasonId, page:clip.pageIndex, options:clip.subtitleOptions, selected:clip.selectedSubtitleId,
                body:clip.subtitleBody, state:clip.subtitleFetchState, reason:clip.noSubtitleReason,
                eligible:asrEligible && !offline && clip.subtitleFetchState === "empty" && !clip.subtitleBody.length
            });
        """)).jsonObject
        biliSession?.checkActive()
        pending = null
        if (!result.optBooleanOrFalse("eligible")) return result.video().also { video = it }
        if (result.optRawString("reason") == "bili-login-required") {
            return JsonObject(result - "eligible").video()
        }
        pending = result
        val saved = readCachedTranscript(clipKey)
        biliSession?.checkActive()
        if (saved != null) {
            val restored = runCatching { restoreTranscript(result, Json.parseToJsonElement(saved).jsonObject) }.getOrNull()
            if (restored != null) return restored
        }
        return result.video()
    }

    private fun restoreTranscript(metadata: JsonObject, fields: JsonObject): PublicVideo {
        check(fields.optRawString("subtitleSource") == "offscreen_asr" && fields.optRawString("selectedSubtitleId") == "asr")
        val restored = metadata.video(fields)
        video = restored
        pending = null
        return restored
    }

    fun checkActiveAccess() = checkTranscriptionAccess()

    private fun checkTranscriptionAccess() {
        try {
            biliSession?.checkActive()
        } catch (error: IllegalStateException) {
            throw ReadingSubtitleUnavailable(error.message ?: "B 站登录状态已变化，请重新打开视频。")
        }
    }

    suspend fun transcribe(
        asr: HarmonyAsrStore,
        models: HarmonyModelStore,
        notify: (AsrProgressFrame) -> Unit
    ): PublicVideo? {
        val metadata = checkNotNull(pending)
        check(transcription == null && video == null && !fixture)
        checkTranscriptionAccess()
        val task = HarmonyTranscription(scope, asr, models, biliSession, loopbackRoutes, notify)
        transcription = task
        try {
            val registered = archive.prepareChatTranscription(
                clipKey, metadata.optRawString("title").orEmpty(), metadata.optRawString("author").orEmpty(),
                metadata.getValue("url").jsonPrimitive.content, metadata.optRawString("cover").orEmpty().substringBefore('?')
            )
            check(registered)
            storage.resumeChunks(clipKey, archive)
            // 每次转写单独绑定取流与识别端口。普通阅读的 JS 环境始终只有只读权限。
            val runtime = vm.session()
            try {
                install(runtime, task)
                val fields = try {
                    task.execute(runtime, metadata)
                } finally {
                    currentCoroutineContext().ensureActive()
                    checkTranscriptionAccess()
                } ?: return null
                val clip = restoreTranscript(metadata, fields)
                val data = fields.toString()
                transcriptionData = data
                // COPY / SHARE 模式不进入阅读页，须在此处将成稿持久化并清理临时分片，确保后续可直接复用。
                archive.cacheTranscription(clipKey, data)
                return clip
            } finally {
                storage.unbind(runtime)
                runtime.close()
            }
        } finally {
            storage.detachChunks()
            task.close()
            transcription = null
        }
    }

    suspend fun loadOfficialSummary(): OfficialSummary? {
        val clip = video ?: return null
        if (clip.offline || js == null) return null
        biliSession?.checkActive()
        val result = run(clip.clipKey, "return JSON.stringify(await reader.loadOfficialSummary(input));")
        biliSession?.checkActive()
        return decodeOfficialSummary(result)
    }

    suspend fun searchParts(request: PartSearchRequest): List<PartSearchResult> {
        // 宿主取消时先中止网络，让 JSVM 处理完 Promise 后再复用阅读会话。
        val stop = CompletableDeferred<Boolean>()
        try {
            return scope.async {
                runCatching {
                    biliSession?.checkActive()
                    val payload = buildJsonArray { add(clipKey); add(Json.parseToJsonElement(request.json())) }
                    val result = run(payload.toString(), """
                        const [clipKey, request] = JSON.parse(input);
                        const controller = new AbortController();
                        __partSearchWaitStop().then(stop => { if (stop) controller.abort(); });
                        try {
                            return JSON.stringify(await reader.searchParts(clipKey, request, controller.signal));
                        } finally {
                            __partSearchComplete();
                        }
                    """, stop)
                    biliSession?.checkActive()
                    parsePartSearchResults(result)
                }
            }.await().getOrThrow()
        } finally {
            stop.complete(true)
        }
    }

    suspend fun loadTrack(id: String): VideoTrack {
        biliSession?.checkActive()
        val clip = checkNotNull(video)
        val track = clip.track(id)
        if (track.cues.isNotEmpty()) return track
        val payload = buildJsonArray { add(clip.clipKey); add(id) }
        val loaded = Json.parseToJsonElement(run(payload.toString(), """
            const [clipKey, id] = JSON.parse(input);
            const {body, language, timestampsReliable} = await reader.loadSubtitles(clipKey, id);
            return JSON.stringify({body, language, timestampsReliable});
        """)).jsonObject
        biliSession?.checkActive()
        val cues = loaded.getValue("body").cues()
        check(cues.isNotEmpty())
        return track.copy(
            cues = cues,
            language = loaded.optNonBlankString("language") ?: track.language,
            timestampsReliable = loaded.optBooleanOrFalse("timestampsReliable")
        ).also(clip::store)
    }

    override fun enter(clip: ReadingClip, tracker: TrackPositionTracker, visit: ReadingVisitRequest?) {
        if (entered) return
        try {
            storage.flushDerived()
        } catch (_: IllegalStateException) {
            cacheError = "本次字幕未能保存，请检查设备存储后重新打开。"
        }
        entered = true
    }

    override fun close() {
        closed = true
        stop()
        http.close()
        js?.let {
            storage.unbind(it)
            it.close()
        }
        js = null
    }
}
