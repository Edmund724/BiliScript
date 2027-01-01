package com.biliscript.reader

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.biliscript.mobile.core.ReadingInput
import com.biliscript.mobile.core.decodeOfficialSummary
import com.biliscript.mobile.core.decodeOverviewChapter
import com.biliscript.mobile.core.decodeReadingInput
import com.biliscript.mobile.reader.GeneralChatArchive
import com.biliscript.mobile.reader.ChatStore
import com.biliscript.mobile.reader.VideoTopic
import com.biliscript.mobile.reader.MemoryStorage
import com.biliscript.mobile.reader.OfficialSummary
import com.biliscript.mobile.reader.OverviewChapter
import com.biliscript.mobile.reader.PartSearchRequest
import com.biliscript.mobile.reader.PartSearchResult
import com.biliscript.mobile.reader.matchPartSubtitles
import com.biliscript.mobile.reader.parsePartSearchResults
import com.biliscript.mobile.reader.TranscriptionChunks
import com.biliscript.mobile.reader.VideoPageItem
import com.biliscript.mobile.chat.ChatFrame
import com.biliscript.mobile.chat.ChatTextAttachment
import com.biliscript.mobile.settings.TextAttachmentLimits
import kotlin.io.encoding.Base64
import com.biliscript.mobile.chat.OverviewFrame
import com.biliscript.mobile.reader.formatNoSubtitleReason
import com.biliscript.mobile.core.JsRuntimePort
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.*
import kotlin.time.TimeSource

internal data class ReaderFile(val name: String, val text: String)

internal interface ReaderSource {
    val link: String?
    val model: ChatModel?
    val translator: ChatModel? get() = model
    val subtitlePreferences: SubtitlePreferences get() = SubtitlePreferences()
    fun permits(previous: ChatModel) = previous.matches(if (previous.forSubtitles) translator else model)
    val idle: Boolean
    fun loadSource(): String
    fun bind(js: JsRuntimePort, generationModel: () -> ChatModel)
}

internal interface AccountAwareSource : ReaderSource {
    fun allowBiliSessionWhen(check: (String) -> Boolean)
}

internal class ChatVideoRequest(val key: String, val clip: JsonObject, val transcribe: Boolean, val stop: Deferred<Boolean>)

internal typealias ChatTranscript = suspend (ChatVideoRequest) -> String?

// 公开字幕和转写完成后都从当前 worker 会话读取同一份视频信息。
private const val VIDEO_METADATA = """
    title:clip.title, author:clip.author || "", url:clip.url, cover:clip.coverUrl || "", uploadDate:clip.uploadDate || "",
    questions:(await biliscriptCore.settings.getSettingsOptions()).initialQuickPrompts,
    duration:clip.videoDuration || 0, chapters:clip.chapters || [],
    page:clip.pageIndex, pageCount:clip.pageCount, pages:session.pages,
    ugc:clip.bvid.startsWith("BV"), seasonId:clip.seasonId,
    bvid:String(clip.bvid || ""), cid:String(clip.cid || ""), aid:String(clip.aid || "")
"""

internal class CoreReader(
    private val dispatcher: CoroutineDispatcher,
    private val source: ReaderSource,
    private val platform: (JsRuntimePort) -> Unit,
    generalArchive: GeneralChatArchive? = null,
    private val generalChat: Boolean = generalArchive != null,
    private val storage: MemoryStorage = MemoryStorage(generalArchive),
    private val parent: CoreReader? = null
) : Reader {
    val chatStore: ChatStore? get() = storage.store
    private var indexing: Job? = null
    private var indexPending = false

    fun updateIndex(scope: CoroutineScope) {
        indexPending = true
        if (indexing?.isActive == true) return
        indexing = scope.launch {
            try {
                while (indexPending) {
                    indexPending = false
                    backfillGeneralIndex()
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                // 未提交的索引变动仍在存储队列中，下次打开或保存时重试。
            }
        }
    }

    override val sample get() = source is Replay
    override val activeChatModel get() = source.model
    override val modelName get() = activeChatModel?.name
    override var chatSettings by mutableStateOf(defaultChatSettings)
    var chatHistoryLimit = 0
    var accountLibrary: (() -> BiliAccountLibrary?)? = null
    var chatTranscript: ChatTranscript? = null
    private val digests = mutableStateMapOf<String, JsonObject>()
    override fun danmaku(track: Transcript) = digests[track.code]

    override suspend fun videoStreamUrls(): List<String> {
        if (source is Replay) return emptyList()
        val raw = onWorker {
            evaluate(buildJsonObject {}, """
                const clip = session.clip;
                if (!clip || !clip.bvid || !clip.cid) return JSON.stringify({code:-1});
                const epMatch = String(clip.bvid).trim().match(/^(pgc|cheese)~([1-9]\d*)$/);
                const params = new URLSearchParams({
                    cid: String(clip.cid),
                    fnval: "1",
                    qn: "32",
                    platform: "html5"
                });
                let path = "x/player/playurl";
                if (!epMatch) {
                    params.set("bvid", clip.bvid);
                } else {
                    const isCheese = epMatch[1] === "cheese";
                    params.set("ep_id", epMatch[2]);
                    path = isCheese ? "pugv/player/web/playurl" : "pgc/player/web/playurl";
                    if (isCheese) {
                        if (!clip.aid) return JSON.stringify({code:-1});
                        params.set("avid", String(clip.aid));
                    }
                }
                const controller = new AbortController();
                const response = await biliscriptCore.http.request({
                    url: "https://api.bilibili.com/" + path + "?" + params.toString(),
                    method: "GET",
                    headers: { Accept: "application/json" },
                    credentials: "include",
                    referrer: clip.url || "https://www.bilibili.com/",
                    signal: controller.signal
                });
                if (!response.ok) {
                    await response.cancel();
                    return JSON.stringify({code: response.status || -1});
                }
                return JSON.stringify(await response.json());
            """)
        }
        return parsePlayUrlCandidates(raw.asObject())
    }
    override var translations: TranslationStore? = null
    override val translationProfile get() = source.translator?.translationProfile
    override val costPrompt: MutableStateFlow<CostPrompt?> = parent?.costPrompt ?: MutableStateFlow(null)
    private val confirmations: MutableList<CostPrompt> = parent?.confirmations ?: mutableListOf()
    private var evaluations = 0
    private val topics = MutableStateFlow<Map<String, Generation>>(emptyMap())
    private val mutex = Mutex()
    private val timers = CoroutineScope(dispatcher + SupervisorJob())
    private class Generation(
        val model: ChatModel, val takeSteers: TakeSteers? = null, val library: BiliAccountLibrary? = null,
        val playbackConfirmed: Boolean = false, val background: Boolean = false
    ) {
        val stop = CompletableDeferred<Boolean>()
        val finished = CompletableDeferred<Unit>()
        var transcriptMode: String? = null
        var digest: JsonObject? = null
        var anchor: JsonObject? = null
    }
    private val active = MutableStateFlow<Generation?>(null)
    private val partSearch = MutableStateFlow<CompletableJob?>(null)
    private var request = 0
    override var taskHost: TaskHost? = null
    override var clipKey = ""
        private set
    var transcription: String? = null
        private set
    private var previewLink: String? = null
    private var progress: ((JsonObject) -> Unit)? = null
    private var receive: ((JsonObject) -> Unit)? = null
    private var translationProgress: (() -> Unit)? = null
    private var runtime: JsRuntimePort? = null
    private var input = ""
    private var output: String? = null
    private var failure: String? = null

    private fun install(js: JsRuntimePort) {
        val start = TimeSource.Monotonic.markNow()
        var generation = 0
        var wake: Job? = null
        js.function("__winterNow") { start.elapsedNow().inWholeMicroseconds / 1000.0 }
        js.function("__winterSchedule") { args ->
            val ms = (args[0] as Number).toLong()
            wake?.cancel()
            wake = if (ms < 0 || args[1] != true) null else timers.launch { delay(ms) }
            ++generation
        }
        js.asyncFunction("__winterWait") { args ->
            val id = (args[0] as Number).toInt()
            if (id == generation) wake?.join()
            id == generation
        }
        js.function("__winterInput") { input }
        js.function("__winterResolve") { output = it.single() as String }
        js.function("__winterReject") { failure = it.single() as String }
        js.function("__videoTranscriptMode") { args -> checkNotNull(active.value).transcriptMode = args.single() as String }
        js.function("__readerDanmaku") { args -> checkNotNull(active.value).digest = (args.single() as String).asObject() }
        js.function("__videoAnchor") { args -> checkNotNull(active.value).anchor = (args.single() as String).asObject() }
        js.asyncFunction("__readerLibrary") { args ->
            val task = checkNotNull(active.value)
            val library = task.library ?: error("当前未登录 B 站。")
            check(!task.stop.isCompleted && source.permits(task.model)) { "查询已停止。" }
            val result = library.queryFromChat((args.single() as String).asObject())
            check(!task.stop.isCompleted && source.permits(task.model)) { "查询已停止。" }
            result
        }
        js.asyncFunction("__aiVideoTranscript") { args ->
            val task = checkNotNull(active.value)
            val request = (args.single() as String).asObject()
            val transcribe = when (request.string("mode")) {
                "cached" -> false
                "transcribe" -> true
                else -> error("未知的字幕读取方式。")
            }
            val video = ChatVideoRequest(request.string("clipKey"), request.getValue("clip").jsonObject, transcribe, task.stop)
            try {
                check(!task.stop.isCompleted && source.permits(task.model))
                val data = chatTranscript?.invoke(video)
                check(!task.stop.isCompleted && source.permits(task.model))
                if (data == null) "null" else {
                    val fields = data.asObject()
                    transcriptionTrack(fields)
                    buildJsonObject {
                        put("body", fields.getValue("subtitleBody"))
                        fields["selectedSubtitleLang"]?.let { put("language", it) }
                    }.toString()
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: SubtitleUnavailable) {
                buildJsonObject { put("error", e.message) }.toString()
            } catch (_: Exception) {
                if (!transcribe) "null" else buildJsonObject {
                    put("error", "转写失败，请检查网络和语音模型后重试。")
                }.toString()
            }
        }
        js.asyncFunction("__aiTakeSteers") {
            val task = active.value
            if (task == null || task.stop.isCompleted || !source.permits(task.model)) "[]"
            else JsonArray(task.takeSteers?.invoke().orEmpty()).toString()
        }
        js.asyncFunction("__aiWaitStop") { checkNotNull(active.value).stop.await() }
        js.asyncFunction("__matchPartSubtitles") { args -> matchPartSubtitles(args.single() as String) }
        js.asyncFunction("__partSearchWaitStop") {
            val job = checkNotNull(partSearch.value)
            job.join()
            job.isCancelled
        }
        js.function("__partSearchComplete") { checkNotNull(partSearch.value).complete() }
        js.asyncFunction("__aiConfirmCost") { args ->
            val generation = checkNotNull(active.value)
            val prompt = CostPrompt(args.single() as String)
            confirmations.add(prompt)
            costPrompt.value = confirmations.first()
            try {
                val approved = select {
                    generation.stop.onAwait { false }
                    prompt.decision.onAwait { it }
                }
                approved && if (generation.model.forSubtitles) source.permits(generation.model)
                else generation.model.matches(source.model)
            } finally {
                confirmations.remove(prompt)
                costPrompt.value = confirmations.firstOrNull()
            }
        }
        js.function("__aiComplete") { checkNotNull(active.value).stop.complete(false) }
        js.function("__translationCue") { translationProgress?.invoke() }
        js.function("__aiEvent") { args ->
            receive?.invoke((args.single() as String).asObject())
            Unit
        }
        js.function("__subtitleProgress") { args ->
            progress?.invoke((args.single() as String).asObject())
            Unit
        }
        js.function("__subtitleBeginSave") {
            // complete 只允许停止和开始保存中的一方成功。
            val saving = checkNotNull(active.value).stop.complete(false)
            if (saving) storage.detachChunks()
            saving
        }
        storage.bind(js)
        // 同一 worker 也执行模型工具。任务期间仅为已确认的转写开放本站取流接口。
        if (source is AccountAwareSource) source.allowBiliSessionWhen { address ->
            val task = active.value
            task == null || task.playbackConfirmed && !task.stop.isCompleted && isBiliPlaybackRequest(address)
        }
        source.bind(js) {
            // 长任务每次请求都校验原配置，避免切换模型后用另一个账户续费。
            val original = checkNotNull(active.value).model
            check(source.permits(original))
            original
        }
        js.installText()
        platform(js)
    }

    private suspend fun evaluate(payload: JsonObject, expression: String, settings: WorkerSettings?): String =
        if (settings == null) evaluate(payload, expression) else settings.run(storage) { evaluate(payload, expression) }

    private suspend fun evaluate(payload: JsonObject, expression: String): String {
        val js = runtime ?: createJsRuntime(dispatcher).also { created ->
            try {
                install(created)
                created.evaluate(source.loadSource(), "biliscript-core.js")
                runtime = created
            } catch (error: Throwable) {
                storage.unbind(created)
                created.close()
                throw error
            }
        }
        input = payload.toString()
        output = null
        failure = null
        val owner = parent ?: this
        owner.evaluations++
        try {
            js.evaluate("""
                void __winterEvaluate(async () => {
                    const input = JSON.parse(__winterInput());
                    $expression
                }).then(__winterResolve, e => __winterReject(String(e) + "\n" + e?.stack))
            """, "reader.js")
        } finally {
            owner.evaluations--
        }
        failure?.let { error(it) }
        storage.assertIdle()
        check(owner.evaluations != 0 || source.idle) { "仍有未关闭的请求" }
        return checkNotNull(output) { "阅读脚本未返回结果" }
    }

    // 页面可能在结果交回前暂停。引擎任务完成时就释放锁，关闭会话不应依赖页面继续调度。
    private suspend fun <T> onWorker(action: suspend () -> T): T = withContext(dispatcher) {
        mutex.withLock {
            check(timers.isActive) { "阅读会话已关闭。" }
            try {
                action()
            } finally {
                if (progress != null) storage.detachChunks()
                progress = null
                receive = null
                translationProgress = null
                input = ""
                output = null
                failure = null
            }
        }
    }

    suspend fun probe(listModels: Boolean): List<String> {
        val model = checkNotNull(source.model)
        check(active.compareAndSet(null, Generation(model)))
        try {
            return onWorker {
                val result = evaluate(buildJsonObject {
                    put("provider", model.workerProvider())
                    put("listModels", listModels)
                }, MODEL_PROBE)
                Json.parseToJsonElement(result).jsonArray.map { it.jsonPrimitive.content }
                    .filterNot { it.isBlank() || (model.apiKey.isNotEmpty() && it.contains(model.apiKey)) }.distinct()
            }
        } finally {
            active.value = null
        }
    }

    private val JsonObject.timestampsReliable get() = this["timestampsReliable"] == JsonPrimitive(true)

    suspend fun resolveReadingInput(link: String): ReadingInput = onWorker {
        val raw = evaluate(buildJsonObject { put("link", link) }, """
            return biliscriptCore.reader.resolveReadingInput(input.link).then(JSON.stringify);
        """)
        decodeReadingInput(raw)
    }

    override suspend fun open(): Video = open(checkNotNull(source.link))

    suspend fun open(link: String): Video = onWorker {
        transcription = null
        previewLink = null
        val result = evaluate(buildJsonObject {
            check(!generalChat)
            put("link", link)
            if (source is Replay) put("english", source.englishId)
        }, """
            const reader = biliscriptCore.reader;
            const s = await reader.prepareOpen(input.link);
            reader.finishOpen(s.clipKey);
            const {clip} = s;
            globalThis.session = s;
            globalThis.loadedTracks = new Map();
            if (input.english) {
                loadedTracks.set("en", await reader.loadSubtitles(s.clipKey, input.english));
            }
            const en = loadedTracks.get("en");
            return JSON.stringify({
                $VIDEO_METADATA,
                clipKey:s.clipKey, body:clip.subtitleBody, timestampsReliable:clip.timestampsReliable, offline:s.offline,
                en:en && {body:en.body, timestampsReliable:en.timestampsReliable},
                options:clip.subtitleOptions, selected:clip.selectedSubtitleId,
                state:clip.subtitleFetchState, reason:clip.noSubtitleReason, eligible:s.asrEligible
            });
        """).asObject()
        clipKey = result.string("clipKey")
        val body = result.getValue("body").cues()
        if (body.isEmpty()) {
            previewLink = result["url"]?.jsonPrimitive?.contentOrNull
            val reason = result["reason"]?.jsonPrimitive?.contentOrNull
            val state = result.string("state")
            throw SubtitleUnavailable(
                if (reason == null && state == "error") "字幕暂时读取失败，请稍后重试。"
                else formatNoSubtitleReason(reason),
                asrEligible = result["eligible"]?.jsonPrimitive?.booleanOrNull == true,
                reason = reason, fetchState = state
            )
        }
        val tracks = if (sample) {
            val english = result.getValue("en").jsonObject
            listOf(
                Transcript("zh", body, "中文", timestampsReliable = result.timestampsReliable),
                Transcript("en", english.getValue("body").cues(), "英文", timestampsReliable = english.timestampsReliable)
            )
        } else {
            val selected = result.string("selected")
            result.getValue("options").jsonArray.map { option ->
                val item = option.jsonObject
                val id = item.string("id")
                val label = item["lanDoc"]?.jsonPrimitive?.contentOrNull.orEmpty().ifBlank { item.string("lan") }
                if (id == selected) Transcript(id, body, label, timestampsReliable = result.timestampsReliable)
                else Transcript(id, emptyList(), label)
            }.sortedByDescending { it.code == selected }
        }
        check(tracks.firstOrNull()?.cues?.isNotEmpty() == true) { "未找到可用的字幕轨道。" }
        result.video(tracks)
    }

    private fun JsonObject.video(tracks: List<Transcript>): Video {
        val current = getValue("page").jsonPrimitive.int
        val multiple = getValue("pageCount").jsonPrimitive.int > 1
        val page = if (multiple) " · P$current" else ""
        val ugc = this["ugc"] == JsonPrimitive(true)
        return Video(
            clipKey = clipKey,
            title = string("title") + page,
            author = string("author"),
            url = string("url"),
            tracks = tracks,
            duration = getValue("duration").jsonPrimitive.double,
            coverUrl = string("cover").substringBefore('?').substringBefore('#'),
            offline = this["offline"] == JsonPrimitive(true),
            pageIndex = current,
            multiPart = ugc && multiple,
            inSeason = ugc && !this["seasonId"]?.jsonPrimitive?.contentOrNull.isNullOrBlank(),
            bvid = this["bvid"]?.jsonPrimitive?.contentOrNull.orEmpty(),
            cid = this["cid"]?.jsonPrimitive?.contentOrNull.orEmpty(),
            aid = this["aid"]?.jsonPrimitive?.contentOrNull.orEmpty(),
            uploadDate = string("uploadDate"),
            initialQuestions = getValue("questions").jsonArray.map { it.jsonPrimitive.content },
            sourceChapters = getValue("chapters").jsonArray.map { decodeOverviewChapter(it.jsonObject) },
            pages = getValue("pages").jsonArray.mapIndexed { index, value ->
                val item = value.jsonObject
                VideoPageItem(item.string("title"), item.string("input"), pageIndex = index + 1)
            }
        )
    }

    override suspend fun searchParts(request: PartSearchRequest): List<PartSearchResult> {
        val result = onWorker {
            // 直接取消 QuickJS 的 evaluate 会使当前阅读会话失效。先中止 HTTP，再等脚本释放请求。
            val job = Job(currentCoroutineContext().job)
            partSearch.value = job
            try {
                val raw = withContext(NonCancellable) {
                    evaluate(request.json().asObject(), """
                        const controller = new AbortController();
                        __partSearchWaitStop().then(stop => { if (stop) controller.abort(); });
                        try {
                            return JSON.stringify(await biliscriptCore.reader.searchParts(session.clipKey, input, controller.signal));
                        } catch (e) {
                            if (controller.signal.aborted) return "[]";
                            throw e;
                        } finally {
                            __partSearchComplete();
                        }
                    """)
                }
                if (job.isCancelled) throw CancellationException("跨分 P 检索已取消")
                raw
            } finally {
                job.complete()
                partSearch.value = null
            }
        }
        return parsePartSearchResults(result)
    }

    override suspend fun loadOfficialSummary(): OfficialSummary? = onWorker {
        withContext(NonCancellable) {
            decodeOfficialSummary(evaluate(buildJsonObject { put("clipKey", clipKey) }, """
                return JSON.stringify(await biliscriptCore.reader.loadOfficialSummary(input.clipKey));
            """))
        }
    }

    suspend fun transcribe(
        snapshot: RecognitionSnapshot, chunks: TranscriptionChunks? = null, notify: (String) -> Unit
    ): Video? = transcribeWithPreview(snapshot, chunks) { notify(it.message) }

    suspend fun transcribeWithPreview(
        snapshot: RecognitionSnapshot, chunks: TranscriptionChunks?, notify: (TranscriptionFrame) -> Unit
    ): Video? = recognize(snapshot, chunks, null, notify) { result, fields ->
        applyTranscription(fields).also { transcription = result }
    }

    suspend fun transcribeLink(
        video: ChatVideoRequest, snapshot: RecognitionSnapshot, chunks: TranscriptionChunks
    ): String? {
        check(video.transcribe && runtime == null)
        return recognize(snapshot, chunks, video, null) { result, fields ->
            transcriptionTrack(fields)
            result
        }
    }

    private suspend fun <T> recognize(
        snapshot: RecognitionSnapshot, chunks: TranscriptionChunks?, video: ChatVideoRequest?,
        notify: ((TranscriptionFrame) -> Unit)?, consume: suspend (String, JsonObject) -> T
    ): T? {
        if (video?.stop?.isCompleted == true) return null
        val generation = Generation(
            checkNotNull(snapshot.service),
            playbackConfirmed = video == null && snapshot.paidConfirmed
        )
        check(active.compareAndSet(null, generation))
        val cancellation = video?.let { timers.launch { if (it.stop.await()) generation.stop.complete(true) } }
        return try {
            onWorker {
                val attempt = notify?.let { TranscriptionAttempt(clipKey, previewLink) }
                progress = if (notify != null && attempt != null) {
                    { data -> attempt.frame(data)?.let(notify) }
                } else {
                    {}
                }
                storage.resumeChunks(video?.key ?: clipKey, chunks)
                val result = evaluate(buildJsonObject {
                    put("recognition", snapshot.workerConfig())
                    if (video != null) putJsonObject("linked") {
                        put("clipKey", video.key)
                        put("clip", video.clip)
                    }
                }, """
                    const {clipKey, clip, asrEligible} = input.linked ?? session;
                    if (!input.linked && (!asrEligible || clip.subtitleFetchState !== "empty" || clip.subtitleBody.length))
                        throw new Error("当前视频不能转写");
                    $INSTALL_RECOGNITION
                    const controller = new AbortController();
                    __aiWaitStop().then(stop => { if (stop) controller.abort(); });
                    try {
                        const fields = await biliscriptCore.runSubtitleTask({
                            kind:"asr", clipKey, providerId, requestId:__winterUuid(),
                            previewKey:"asr-preview:" + clipKey
                        }, clip, controller.signal);
                        if (controller.signal.aborted) return "null";
                        return JSON.stringify(fields);
                    } catch (e) {
                        if (controller.signal.aborted) return "null";
                        throw e;
                    } finally {
                        __aiComplete();
                    }
                """, WorkerSettings())
                if (result == "null") return@onWorker null
                val fields = result.asObject()
                fields["error"]?.let { throw SubtitleUnavailable(it.jsonPrimitive.content, true) }
                consume(result, fields)
            }
        } finally {
            cancellation?.cancel()
            active.value = null
        }
    }

    suspend fun restoreTranscription(data: String, publicVideo: Video? = null): Video = onWorker {
        val fields = data.asObject()
        if (publicVideo == null) return@onWorker applyTranscription(fields)

        // 后来新增了公开字幕时，仍允许从原转写轨恢复进度和对话。
        check(publicVideo.clipKey == clipKey)
        val track = transcriptionTrack(fields)
        check(publicVideo.tracks.none { it.code == track.code })
        evaluate(fields, """
            loadedTracks.set(input.selectedSubtitleId, {
                body:input.subtitleBody, trackId:input.selectedSubtitleId, language:input.selectedSubtitleLang,
                subtitleSource:input.subtitleSource, timestampsReliable:input.timestampsReliable
            });
            return "ok";
        """)
        publicVideo.copy(tracks = publicVideo.tracks + track)
    }

    private fun transcriptionTrack(fields: JsonObject): Transcript {
        check(fields.string("subtitleSource") == "offscreen_asr")
        check(fields.string("selectedSubtitleId") == "asr")
        val cues = fields.getValue("subtitleBody").cues()
        check(cues.isNotEmpty())
        return Transcript(fields.string("selectedSubtitleId"), cues, "语音转写", timestampsReliable = fields.timestampsReliable)
    }

    private suspend fun applyTranscription(fields: JsonObject): Video {
        val track = transcriptionTrack(fields)
        val metadata = evaluate(fields, """
            const {clip, asrEligible} = session;
            if (!asrEligible || clip.subtitleBody.length) throw new Error("当前视频不能应用转写");
            Object.assign(clip, {
                subtitleBody:input.subtitleBody, subtitleSource:input.subtitleSource,
                subtitleOptions:input.subtitleOptions, selectedSubtitleId:input.selectedSubtitleId,
                selectedSubtitleLang:input.selectedSubtitleLang, timestampsReliable:input.timestampsReliable,
                subtitleFetchState:"ready", noSubtitleReason:null
            });
            return JSON.stringify({ $VIDEO_METADATA });
        """).asObject()
        return metadata.video(listOf(track))
    }

    override suspend fun loadTrack(track: Transcript): Transcript = onWorker {
        val payload = buildJsonObject { put("clipKey", clipKey); put("id", track.code) }
        val result = evaluate(payload, """
            const track = await biliscriptCore.reader.loadSubtitles(input.clipKey, input.id);
            loadedTracks.set(input.id, track);
            return JSON.stringify({body:track.body, timestampsReliable:track.timestampsReliable});
        """).asObject()
        val cues = result.getValue("body").cues()
        check(cues.isNotEmpty())
        track.copy(cues = cues, timestampsReliable = result.timestampsReliable)
    }

    override suspend fun textAttachmentLimits(): TextAttachmentLimits {
        val limits = evaluateWorker(buildJsonObject {}, """
            return JSON.stringify((await biliscriptCore.settings.getSettingsOptions()).textAttachments);
        """)
        return Json.decodeFromString<TextAttachmentLimits>(limits)
    }

    override suspend fun readTextAttachment(
        name: String, mime: String, bytes: ByteArray, existingCount: Int
    ): ChatTextAttachment {
        val result = evaluateWorker(buildJsonObject {
            put("name", name)
            put("mime", mime)
            put("data", Base64.encode(bytes))
            put("count", existingCount)
        }, """
            const file = biliscriptCore.readTextAttachment(input.name, input.mime, input.data, input.count);
            return JSON.stringify({...file, id:__winterUuid()});
        """).asObject()
        result["error"]?.let { throw AttachmentRejected(it.jsonPrimitive.content) }
        return result.textAttachment()
    }

    override suspend fun ankiFile(cards: JsonObject, title: String): ReaderFile = onWorker {
        val file = evaluate(buildJsonObject {
            put("cards", cards)
            put("title", title)
        }, """
            return JSON.stringify(biliscriptCore.buildAnkiExport(input.cards, input.title));
        """).asObject()
        ReaderFile(file.string("filename"), file.string("content"))
    }

    override suspend fun parseWidgetPayload(kind: String, source: String): String =
        evaluateWorker(buildJsonObject {
            put("kind", kind)
            put("source", source)
        }, """
            return JSON.stringify(biliscriptCore.parseNativeWidgetBlock(input.kind, input.source));
        """)

    suspend fun subtitleFile(
        track: Transcript, extension: String, options: SubtitlePreferences = source.subtitlePreferences
    ): ReaderFile = onWorker {
        require(extension in listOf("srt", "vtt", "txt"))
        val input = buildJsonObject {
            put("track", track.code)
            put("extension", extension)
            put("includeDateInFilename", options.includeDateInFilename)
            put("includeTimestampInBody", options.includeTimestampInBody)
            if (track.translatedTo != null) {
                put("language", track.translatedTo)
                putJsonArray("translation") { track.cues.forEach { add(it.content) } }
            }
        }
        val file = evaluate(input, """
            const {clip} = session;
            const track = loadedTracks.get(input.track);
            const original = track ? track.body : clip.subtitleBody;
            const body = input.translation
                ? original.map((cue, index) => ({...cue, content:input.translation[index]})) : original;
            const language = input.language || track?.language || clip.selectedSubtitleLang || input.track;
            const name = biliscriptCore.subtitleFileName({
                site:clip.site, title:clip.title, bvid:clip.bvid, uploadDate:clip.uploadDate || "",
                extension:input.extension, language, includeDateInFilename:input.includeDateInFilename
            });
            const text = biliscriptCore.renderSubtitleBatch({
                extension:input.extension, body, offset:0, includeTimestampInBody:input.includeTimestampInBody
            });
            return JSON.stringify({name, text});
        """).asObject()
        ReaderFile(file.string("name"), file.string("text").also { check(it.isNotBlank()) })
    }


    override suspend fun summarize(
        track: Transcript, forceRefresh: Boolean, deep: Boolean, emit: (OverviewFrame) -> Unit
    ): Overview? {
        var result: Overview? = null
        val done = generate(track, {
            if (source is Replay) source.prepareOverview(track)
            put("kind", "overview")
            put("forceRefresh", forceRefresh)
            put("deep", deep)
        }) { message ->
            when (message.string("type")) {
                "overview-delta" -> emit(message.overviewFrame())
                "overview-ready" -> result = Overview(message.getValue("analysis").jsonObject)
            }
        }
        if (!done) return null
        val analysis = checkNotNull(result)
        val digest = danmaku(track) ?: return analysis
        return Overview(JsonObject(analysis.analysis + ("danmakuDigest" to digest)))
    }

    override suspend fun ask(
        turn: Turn, track: Transcript, index: Int, history: TurnHistory,
        overview: Overview?, onTools: (List<JsonObject>) -> Unit, takeSteers: TakeSteers?,
        topicId: String?, emit: (ChatFrame) -> Unit
    ): Boolean {
        val key = topicId ?: VideoTopic(clipKey, track.code).id
        val network = if (source is Replay) source.forQuestion(turn.followUpQuestions.lastOrNull() ?: turn.prompt, track, index)
            else source
        return chat(key, network, track, turn, history, onTools, takeSteers, emit) {
            overview?.let { put("overview", it.analysis) }
        }
    }

    // 表达式由宿主提供，来自文件、网络和用户的内容只通过 payload 传递。
    internal suspend fun evaluateWorker(
        payload: JsonObject, expression: String, settings: WorkerSettings? = null
    ): String = onWorker {
        evaluate(payload, expression, settings)
    }

    internal suspend fun generalHistory(payload: JsonObject, script: String): String {
        check(generalChat)
        val config = WorkerSettings(buildJsonObject {
            putJsonObject("settings") { put("chatHistoryMaxCount", chatHistoryLimit) }
        })
        return evaluateWorker(payload, """
            const key = biliscriptCore.GENERAL_CHAT_CONTEXT_KEY;
            const history = biliscriptCore.reader.history;
            $script
        """, config)
    }

    override suspend fun canCompact(id: String?, history: TurnHistory): Boolean {
        check(generalChat == (id != null))
        return evaluateWorker(history.compactionInput(id, null, background = false), COMPACT_HISTORY) == "true"
    }

    // 每个在途话题独占 JS 全局变量和网络回调。归档读写仍在所属阅读器的单线程调度器上执行。
    private suspend fun <T> inTopic(
        key: String, network: ReaderSource, track: Transcript?, generation: Generation, run: suspend CoreReader.() -> T
    ): T? {
        while (true) {
            val current = topics.value
            val previous = current[key]
            if (previous != null) {
                if (generation.background) return null
                check(previous.background) { "当前话题正在生成回答" }
                previous.stop.complete(true)
                previous.finished.await()
                continue
            }
            if (topics.compareAndSet(current, current + (key to generation))) break
        }
        // 页面退出后 UI 调度器可能不再工作，运行时释放和停止确认都在引擎线程完成。
        return coroutineScope {
            val task = async(dispatcher) {
                val worker = CoreReader(dispatcher, network, platform, generalChat = generalChat,
                    storage = storage.forTopic(generalChat), parent = this@CoreReader)
                try {
                    worker.active.value = generation
                    worker.clipKey = clipKey
                    worker.chatSettings = chatSettings
                    worker.chatTranscript = chatTranscript
                    if (!generalChat) {
                        val data = if (track == null) buildJsonObject { put("clipKey", clipKey) } else {
                            danmaku(track)?.let { worker.digests[track.code] = it }
                            evaluateWorker(buildJsonObject { put("track", track.code) }, """
                                return JSON.stringify({clipKey:session.clipKey, clip:session.clip,
                                    code:input.track, selected:loadedTracks.get(input.track)});
                            """).asObject()
                        }
                        worker.evaluateWorker(data, """
                            globalThis.session = {clipKey:input.clipKey, clip:input.clip};
                            globalThis.loadedTracks = new Map([[input.code, input.selected]]);
                            return "ready";
                        """)
                    }
                    if (generation.stop.isCompleted) return@async null
                    val result = worker.run()
                    if (track != null) worker.danmaku(track)?.let { digests[track.code] = it }
                    result
                } finally {
                    withContext(NonCancellable) { worker.close() }
                }
            }
            task.invokeOnCompletion {
                topics.update { it - key }
                generation.finished.complete(Unit)
            }
            task.await()
        }
    }

    override suspend fun compact(id: String?, history: TurnHistory, topicId: String?): JsonObject? =
        compact(id, history, topicId ?: history.lastOrNull()?.segmentId ?: id ?: clipKey, background = false)

    suspend fun compactAfterReply(history: TurnHistory) {
        val segment = history.lastOrNull()?.segmentId ?: return
        if (source.model != null) compact(GENERAL_MAIN_STREAM_ID, history, segment, background = true)
    }

    private suspend fun compact(id: String?, history: TurnHistory, key: String, background: Boolean): JsonObject? {
        check(generalChat == (id != null))
        val model = checkNotNull(source.model)
        return inTopic(key, source, null, Generation(model, background = background)) {
            val value = evaluateWorker(history.compactionInput(id, model, background), COMPACT_HISTORY)
            value.takeUnless { it == "null" }?.asObject()
        }
    }

    suspend fun askGeneral(
        conversationId: String, turn: Turn, history: TurnHistory = TurnHistory(),
        onTools: (List<JsonObject>) -> Unit = {}, takeSteers: TakeSteers? = null, emit: (ChatFrame) -> Unit
    ): Boolean = chat(turn.segmentId ?: conversationId, source, null, turn, history, onTools, takeSteers, emit) {
        require(conversationId.isNotBlank())
        put("conversationId", conversationId)
        turn.segmentId?.let { put("activeSegmentId", it) }
    }

    private suspend fun chat(
        key: String, network: ReaderSource, track: Transcript?, turn: Turn, history: TurnHistory,
        onTools: (List<JsonObject>) -> Unit, takeSteers: TakeSteers?, emit: (ChatFrame) -> Unit,
        context: JsonObjectBuilder.() -> Unit
    ): Boolean {
        val generation = Generation(checkNotNull(source.model), takeSteers, accountLibrary?.invoke())
        return inTopic(key, network, track, generation) {
            var finished = false
            val done = generate(track, { model ->
                context()
                put("kind", "chat")
                if (track != null) put("historySegmentId", key)
                put("search", model.search.workerConfig())
                val prior = history.promptMessages(if (track == null) key else null)
                history.context.transcriptMode?.let { put("transcriptMode", it) }
                if (track != null && chatSettings.summaryIncludeDanmaku) {
                    val digest = history.context.danmakuDigest ?: danmaku(track)
                    digest?.let { put("danmakuDigest", it) }
                }
                history.context.summaryAnchor?.let {
                    put("anchor", it)
                    put("priorCount", prior.size)
                }
                putJsonArray("messages") {
                    prior.forEach { add(it) }
                    addJsonObject { writeQuestion(turn, current = true) }
                    turn.followUpQuestions.forEach { add(followUpMessage(it)) }
                }
            }, generation, if (track == null) null else history) { message ->
                if (message.string("type") == "chat") {
                    val event = message.getValue("event").jsonObject
                    when (event.string("type")) {
                        "token", "reasoning", "tool-call", "tool-result", "notice", "stream-reset" ->
                            emit(message.chatFrame(event))
                        "tool-turn" -> onTools(event.getValue("messages").jsonArray.toolMessages())
                        "done" -> {
                            finished = true
                            if ("questions" in event) emit(message.chatFrame(event))
                        }
                        "error" -> failure = event.toString()
                    }
                }
            }
            check(!done || finished) { "缺少对话结束事件" }
            done
        } ?: false
    }

    private suspend fun generate(
        track: Transcript?, task: JsonObjectBuilder.(ChatModel) -> Unit,
        topic: Generation? = null, videoHistory: TurnHistory? = null, onEvent: (JsonObject) -> Unit
    ): Boolean {
        val generation = topic ?: Generation(checkNotNull(source.model), library = accountLibrary?.invoke())
        val model = generation.model
        val preferences = chatSettings
        if (topic == null) check(active.compareAndSet(null, generation)) { "正在生成回答" }
        try {
            return onWorker {
                check(generalChat == (track == null)) { "对话上下文与阅读会话不一致" }
                if (track == null && clipKey.isEmpty()) {
                    clipKey = evaluate(buildJsonObject {}, "return biliscriptCore.GENERAL_CHAT_CONTEXT_KEY;")
                }
                request++
                val inputData = buildJsonObject {
                    put("enableCostGuard", model.enableCostGuard)
                    put("overviewSummaryMode", preferences.overviewSummaryMode)
                    put("autoGenerateQuestions", preferences.autoGenerateQuestions)
                    put("includeDanmaku", track != null && preferences.summaryIncludeDanmaku)
                    put("includeComments", track != null && preferences.summaryIncludeComments)
                    if (track == null && preferences.personalMemories.isNotEmpty()) {
                        put("personalMemories", Json.encodeToJsonElement(preferences.personalMemories))
                    }
                    model.thinkingLevel?.let { put("thinkingLevel", it) }
                    put("provider", model.workerProvider())
                    put("requestId", "ask-" + request)
                    track?.let { put("track", it.code) }
                    task(model)
                }
                receive = event@{ message ->
                    if (generation.stop.isCompleted || message["requestId"] != inputData["requestId"]) return@event
                    check(message.string("clipKey") == clipKey)
                    if (track == null) check(message.string("conversationId") == inputData.string("conversationId"))
                    onEvent(message)
                }
                val status = evaluate(inputData, """
                    $VIDEO_MEMORY
                    const general = input.conversationId !== undefined;
                    const clipKey = general ? biliscriptCore.GENERAL_CHAT_CONTEXT_KEY : session.clipKey;
                    const clip = general ? {isVideoContext:false} : session.clip;
                    const task = input.kind === "overview" ? {
                        kind:"overview", requestId:input.requestId, clipKey, forceRefresh:input.forceRefresh, deep:input.deep,
                        sections:{summary:true,chapters:true}
                    } : {
                        kind:"chat", requestId:input.requestId, clipKey,
                        conversationId:general ? input.conversationId : __winterUuid(),
                        historySegmentId:input.historySegmentId,
                        displayedOverview:input.overview, thinkingLevel:input.thinkingLevel,
                        messages:input.messages, transcriptMode:input.transcriptMode, activeSegmentId:input.activeSegmentId
                    };
                    const search = input.search?.settings;
                    const config = {
                        provider:input.provider,
                        settings:{enableCostGuard:input.enableCostGuard,chatThinkingLevel:input.thinkingLevel,
                            overviewSummaryMode:input.overviewSummaryMode,
                            summaryIncludeDanmaku:input.includeDanmaku,summaryIncludeComments:input.includeComments,
                            autoGenerateQuestions:input.autoGenerateQuestions,
                            ...(Array.isArray(input.personalMemories) ? { personalMemories: input.personalMemories } : {}),
                            ...search,
                            webSearchEnabled:search?.webSearchEnabled === true,
                            webSearchMaxToolCalls:search?.webSearchEnabled
                                ? (await biliscriptCore.settings.getSettings()).webSearchMaxToolCalls : 0},
                        searchProviders:input.search?.providers ?? []
                    };
                    let stopped = false;
                    __aiWaitStop().then(cancel => {
                        if (cancel) {
                            stopped = true;
                            biliscriptCore.abortGeneration();
                        }
                    });
                    try {
                        if (input.anchor) {
                            const id = task.conversationId;
                            await stageVideo(clipKey, id, input.messages.slice(0, input.priorCount), input.anchor);
                            const row = await history.loadConversation(clipKey, id);
                            if (row?.summaryAnchor) __videoAnchor(JSON.stringify(row.summaryAnchor));
                        }
                        const track = general ? null : loadedTracks.get(input.track);
                        const selected = track ? {...clip, subtitleBody:track.body,
                            selectedSubtitleId:track.trackId, selectedSubtitleLang:track.language,
                            timestampsReliable:track.timestampsReliable,
                            subtitleSource:track.subtitleSource ?? clip.subtitleSource} : clip;
                        const context = input.danmakuDigest ? {...selected, danmakuDigest:input.danmakuDigest} : selected;
                        const library = async query => JSON.parse(await __readerLibrary(JSON.stringify(query)));
                        const auth = {
                            signUrl: biliscriptCore.auth.signUrl,
                            queryPersonalLibrary: library,
                            queryWatchHistory: query => library({...query, source:"history"})
                        };
                        const generate = request => biliscriptCore.generate.call(
                            {http:biliscriptCore.http, auth},
                            request, context, config, general ? undefined : __videoTranscriptMode,
                            input.includeDanmaku ? __readerDanmaku : undefined,
                            async raw => {
                                if (general) await history.patchSummaryAnchor(clipKey, task.conversationId, JSON.parse(raw), task.activeSegmentId);
                                else __videoAnchor(raw);
                            }
                        );
                        try {
                            await generate(task);
                        } catch (error) {
                            const prefix = "费用确认：";
                            if (!input.enableCostGuard || !error?.message?.startsWith(prefix)) throw error;
                            if (stopped || !await __aiConfirmCost(error.message.slice(prefix.length)) || stopped)
                                return "stopped";
                            await generate({...task, costConfirmed:true});
                        }
                        return stopped ? "stopped" : "done";
                    } catch (e) {
                        if (stopped && e?.name === "AbortError") return "stopped";
                        throw e;
                    } finally {
                        __aiComplete();
                        if (input.anchor) await history.deleteConversation(clipKey, task.conversationId);
                    }
                """)
                if (status != "done" || generation.stop.await()) return@onWorker false
                if (videoHistory != null) {
                    val prior = videoHistory.context
                    videoHistory.context = VideoChatContext(
                        summaryAnchor = generation.anchor,
                        transcriptMode = generation.transcriptMode ?: prior.transcriptMode,
                        danmakuDigest = generation.digest ?: prior.danmakuDigest
                    )
                }
                if (track != null) {
                    val digest = generation.digest
                    if (digest != null && preferences.summaryIncludeDanmaku) digests[track.code] = digest
                    else if (inputData.string("kind") == "overview") digests.remove(track.code)
                }
                true
            }
        } finally {
            active.value = null
        }
    }

    override suspend fun translationTargets(track: Transcript): TranslationTargets = onWorker {
        val result = evaluate(buildJsonObject {
            put("track", track.code)
            put("preferred", translations?.preferredLanguage ?: source.subtitlePreferences.targetLanguage)
        }, """
            const source = loadedTracks.get(input.track)?.language || session.clip.selectedSubtitleLang;
            return JSON.stringify(await biliscriptCore.settings.getTranslationLanguageView(source, input.preferred));
        """).asObject()
        TranslationTargets(result.string("effectiveTarget"), result.getValue("options").jsonArray.associate {
            it.jsonObject.string("value") to it.jsonObject.string("label")
        })
    }

    override suspend fun translate(track: Transcript, target: String, progress: (Int) -> Unit): List<String>? {
        val model = checkNotNull(source.translator)
        val generation = Generation(model)
        check(active.compareAndSet(null, generation))
        try {
            return onWorker {
                var received = 0
                // 同一块可同步解析出多条译文，JS 处理取消信号前还会继续回调。
                translationProgress = { if (!generation.stop.isCompleted) progress(++received) }
                val result = evaluate(buildJsonObject {
                    put("provider", model.workerProvider())
                    put("track", track.code)
                    put("target", target)
                    put("confirm", model.enableCostGuard)
                }, """
                    const {clip} = session;
                    const track = loadedTracks.get(input.track);
                    const items = track?.body || clip.subtitleBody;
                    const source = track?.language || clip.selectedSubtitleLang;
                    const provider = {
                        ...input.provider, provider:{id:input.provider.id}, isFallback:false
                    };
                    const controller = new AbortController();
                    const {signal} = controller;
                    __aiWaitStop().then(cancel => { if (cancel) controller.abort(); });
                    const http = {
                        supportsStreaming:true,
                        request:options => biliscriptCore.http.request({...options, signal})
                    };
                    try {
                        if (input.confirm && !await __aiConfirmCost(
                            "使用 " + input.provider.model + " 翻译整轨 " + items.length + " 段字幕，可能产生多次调用费用。"
                        )) return "stopped";
                        signal.throwIfAborted();
                        // 保持逐句对应，以便复用原轨的选段、定位和标记。
                        const {body} = await biliscriptCore.translate(http, {
                            items, source, target:input.target, track:track?.trackId ?? clip.selectedSubtitleId, provider,
                            glossary:"", segmentationStrategy:"off"
                        });
                        if (signal.aborted) return "stopped";
                        return JSON.stringify(body);
                    } catch (error) {
                        if (signal.aborted) return "stopped";
                        throw error;
                    } finally {
                        __aiComplete();
                    }
                """)
                if (result == "stopped" || generation.stop.await() || !source.permits(model)) {
                    return@onWorker null
                }
                val translated = Json.parseToJsonElement(result).cues()
                check(translated.size == track.cues.size)
                translated.mapIndexed { index, cue ->
                    val original = track.cues[index]
                    check(cue.from == original.from && cue.end == original.end && cue.content.isNotBlank())
                    cue.content
                }
            }
        } finally {
            active.value = null
        }
    }

    fun stopIfRevoked() {
        for (generation in topics.value.values + listOfNotNull(active.value)) {
            if (!source.permits(generation.model)) generation.stop.complete(true)
        }
    }

    override fun stop(topicId: String) { topics.value[topicId]?.stop?.complete(true) }

    override fun stop() { active.value?.stop?.complete(true) }

    suspend fun close() {
        stop()
        partSearch.value?.cancel()
        val pending = topics.value.values
        pending.forEach { it.stop.complete(true) }
        pending.forEach { it.finished.await() }
        withContext(dispatcher) {
            mutex.withLock {
                timers.cancel()
                runtime?.let { js ->
                    storage.unbind(js)
                    js.close()
                }
                runtime = null
            }
        }
    }
}
