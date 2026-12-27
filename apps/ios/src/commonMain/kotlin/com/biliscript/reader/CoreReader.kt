package com.biliscript.reader

import com.biliscript.mobile.reader.VideoPageItem
import com.biliscript.mobile.chat.ChatFrame
import com.biliscript.mobile.chat.OverviewFrame
import com.dokar.quickjs.QuickJs
import com.dokar.quickjs.binding.asyncFunction
import com.dokar.quickjs.binding.function
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.*
import kotlin.time.TimeSource

internal data class ReaderFile(val name: String, val text: String)

internal interface ReaderSource {
    val link: String?
    val model: ChatModel?
    val idle: Boolean
    fun loadSource(): String
    fun bind(js: QuickJs, generationModel: () -> ChatModel)
}

class ChatModel(
    val baseUrl: String, val name: String, internal val apiKey: String, val enableCostGuard: Boolean = false
) {
    internal val translationProfile = TranslationProfile()
    internal val modelsUrl get() = baseUrl.removeSuffix("/v1") + "/v1/models"

    internal fun matches(current: ChatModel?) =
        current != null && baseUrl == current.baseUrl && name == current.name && apiKey == current.apiKey &&
            enableCostGuard == current.enableCostGuard
}

// 公开字幕和转写完成后都从当前 worker 会话读取同一份视频信息。
private const val VIDEO_METADATA = """
    title:clip.title, author:clip.author || "", url:clip.url, cover:clip.coverUrl || "",
    duration:clip.videoDuration || 0, page:clip.pageIndex, pageCount:clip.pageCount, pages:session.pages
"""

internal class CoreReader(
    private val dispatcher: CoroutineDispatcher,
    private val source: ReaderSource,
    private val platform: (QuickJs) -> Unit,
    private val generalArchive: GeneralChatArchive? = null
) : Reader {
    override val sample get() = source is Replay
    override val configured get() = source.model != null
    override val translationProfile get() = source.model?.translationProfile
    override val costPrompt = MutableStateFlow<CostPrompt?>(null)
    private val mutex = Mutex()
    private val timers = CoroutineScope(dispatcher + SupervisorJob())
    private val storage = MemoryStorage(generalArchive)
    private class Generation(val model: ChatModel) {
        val stop = CompletableDeferred<Boolean>()
    }
    private val active = MutableStateFlow<Generation?>(null)
    private var request = 0
    var clipKey = ""
        private set
    var transcription: String? = null
        private set
    private var progress: ((String) -> Unit)? = null
    private var receive: ((JsonObject) -> Unit)? = null
    private var translationProgress: (() -> Unit)? = null
    private var runtime: QuickJs? = null
    private var input = ""
    private var output: String? = null
    private var failure: String? = null

    private fun install(js: QuickJs) {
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
        js.asyncFunction("__aiTakeSteers") { "[]" }
        js.asyncFunction("__aiWaitStop") { checkNotNull(active.value).stop.await() }
        js.asyncFunction("__aiConfirmCost") { args ->
            val generation = checkNotNull(active.value)
            val prompt = CostPrompt(args.single() as String)
            costPrompt.value = prompt
            try {
                val approved = select {
                    generation.stop.onAwait { false }
                    prompt.decision.onAwait { it }
                }
                approved && generation.model.matches(source.model)
            } finally {
                costPrompt.value = null
            }
        }
        js.function("__aiComplete") { checkNotNull(active.value).stop.complete(false) }
        js.function("__translationCue") { translationProgress?.invoke() }
        js.function("__aiEvent") { args ->
            val message = (args.single() as String).asObject()
            check(message.string("requestId") == "ask-" + request && message.string("clipKey") == clipKey)
            checkNotNull(receive)(message)
            Unit
        }
        js.function("__subtitleProgress") { args ->
            progress?.invoke((args.single() as String).asObject().string("message"))
            Unit
        }
        js.function("__subtitleBeginSave") {
            // complete 只允许停止和开始保存中的一方成功。
            val saving = checkNotNull(active.value).stop.complete(false)
            if (saving) storage.detachChunks()
            saving
        }
        storage.bind(js)
        source.bind(js) {
            // 长任务每次请求都校验原配置，避免切换模型后用另一个账户续费。
            val original = checkNotNull(active.value).model
            check(original.matches(source.model))
            original
        }
        js.installText()
        platform(js)
    }

    private suspend fun evaluate(payload: JsonObject, expression: String): String {
        val js = runtime ?: QuickJs.create(dispatcher).also {
            runtime = it
            install(it)
            it.evaluate<Any?>(source.loadSource(), filename = "biliscript-core.js")
        }
        input = payload.toString()
        output = null
        failure = null
        js.evaluate<Any?>("""
            void __winterEvaluate(async () => {
                const input = JSON.parse(__winterInput());
                $expression
            }).then(__winterResolve, e => __winterReject(String(e) + "\n" + e?.stack))
        """)
        failure?.let { error(it) }
        storage.assertIdle()
        check(source.idle) { "仍有未关闭的请求" }
        return checkNotNull(output) { "QuickJS 未返回结果" }
    }

    suspend fun probe(listModels: Boolean): List<String> = mutex.withLock {
        val model = checkNotNull(source.model)
        check(active.compareAndSet(null, Generation(model)))
        try {
            withContext(dispatcher) {
                val result = evaluate(buildJsonObject {
                    put("baseUrl", model.baseUrl)
                    put("model", model.name)
                    put("listModels", listModels)
                }, """
                    const {http} = biliscriptCore;
                    const provider = {
                        id:"ios-probe", baseUrl:input.baseUrl, model:input.model,
                        apiKey:"native", protocol:"openai"
                    };
                    if (input.listModels) {
                        return JSON.stringify(await biliscriptCore.settings.listModels(provider));
                    }
                    // 由共享适配器按模型选择输出上限参数。仅在独立探测会话中额外校验成功响应。
                    const request = http.request;
                    http.request = async options => {
                        const response = await request(options);
                        if (!response.ok) return response;
                        const result = await response.json();
                        const choice = result?.choices?.[0];
                        if (result?.error || !Array.isArray(result?.choices) ||
                            choice?.message?.role !== "assistant" ||
                            !(typeof choice.message.content === "string" || choice.finish_reason === "length")) {
                            throw new Error("未收到有效的模型回复");
                        }
                        return response;
                    };
                    try {
                        const test = await biliscriptCore.settings.testProvider("ai", provider);
                        if (!test.ok) throw new Error("连接测试失败");
                    } finally {
                        http.request = request;
                    }
                    return "[]";
                """)
                Json.parseToJsonElement(result).jsonArray.map { it.jsonPrimitive.content }
                    .filterNot { it.isBlank() || it.contains(model.apiKey) }.distinct()
            }
        } finally {
            active.value = null
            input = ""
            output = null
        }
    }

    override suspend fun open(): Video = mutex.withLock {
        withContext(dispatcher) {
            transcription = null
            val result = evaluate(buildJsonObject {
                check(generalArchive == null)
                put("link", checkNotNull(source.link))
                if (source is Replay) put("english", source.englishId)
            }, """
                const reader = biliscriptCore.reader;
                const s = await reader.prepareOpen(input.link);
                reader.finishOpen(s.clipKey);
                const {clip} = s;
                globalThis.session = s;
                globalThis.conversations = new Map();
                globalThis.loadedTracks = new Map();
                if (input.english) {
                    loadedTracks.set("en", await reader.loadSubtitles(s.clipKey, input.english));
                }
                return JSON.stringify({
                    $VIDEO_METADATA,
                    clipKey:s.clipKey, body:clip.subtitleBody, en:loadedTracks.get("en")?.body,
                    options:clip.subtitleOptions, selected:clip.selectedSubtitleId,
                    state:clip.subtitleFetchState, eligible:s.asrEligible
                });
            """).asObject()
            clipKey = result.string("clipKey")
            val body = result.getValue("body").cues()
            if (body.isEmpty()) {
                throw SubtitleUnavailable(
                    if (result.string("state") == "empty") "当前分 P 暂无可用的公开字幕。"
                    else "字幕暂时读取失败，请稍后重试。",
                    asrEligible = result["eligible"]?.jsonPrimitive?.booleanOrNull == true
                )
            }
            val tracks = if (sample) {
                listOf(Transcript("zh", body, "中文"), Transcript("en", result.getValue("en").cues(), "英文"))
            } else {
                val selected = result.string("selected")
                result.getValue("options").jsonArray.map { option ->
                    val item = option.jsonObject
                    val id = item.string("id")
                    val label = item["lanDoc"]?.jsonPrimitive?.contentOrNull.orEmpty().ifBlank { item.string("lan") }
                    Transcript(id, if (id == selected) body else emptyList(), label)
                }.sortedByDescending { it.code == selected }
            }
            check(tracks.firstOrNull()?.cues?.isNotEmpty() == true) { "未找到可用的字幕轨道。" }
            result.video(tracks)
        }
    }

    private fun JsonObject.video(tracks: List<Transcript>): Video {
        val current = getValue("page").jsonPrimitive.int
        val page = if (getValue("pageCount").jsonPrimitive.int > 1) " · P$current" else ""
        return Video(
            clipKey = clipKey,
            title = string("title") + page,
            author = string("author"),
            url = string("url"),
            tracks = tracks,
            duration = getValue("duration").jsonPrimitive.double,
            coverUrl = string("cover").substringBefore('?').substringBefore('#'),
            pageIndex = current,
            pages = getValue("pages").jsonArray.mapIndexed { index, value ->
                val item = value.jsonObject
                VideoPageItem(item.string("title"), item.string("input"), pageIndex = index + 1)
            }
        )
    }

    suspend fun transcribe(
        service: ChatModel, chunks: TranscriptionChunks? = null, notify: (String) -> Unit
    ): Video? = mutex.withLock {
        val generation = Generation(service)
        check(active.compareAndSet(null, generation))
        try {
            withContext(dispatcher) {
                progress = notify
                storage.resumeChunks(clipKey, chunks)
                val result = evaluate(buildJsonObject {
                    put("baseUrl", service.baseUrl)
                    put("model", service.name)
                }, """
                    const {clipKey, clip, asrEligible} = session;
                    if (!asrEligible || clip.subtitleFetchState !== "empty" || clip.subtitleBody.length)
                        throw new Error("当前视频不能转写");
                    const controller = new AbortController();
                    __aiWaitStop().then(stop => { if (stop) controller.abort(); });
                    try {
                        const providerId = "ios-transcription";
                        await biliscriptCore.settings.saveProviders("asr", [{
                            id:providerId, type:"openai-transcriptions", model:input.model,
                            baseUrl:input.baseUrl, apiKey:"native", supportsTimestamps:true
                        }]);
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
                """)
                if (result == "null") return@withContext null
                val fields = result.asObject()
                fields["error"]?.let { throw SubtitleUnavailable(it.jsonPrimitive.content, true) }
                applyTranscription(fields).also { transcription = result }
            }
        } finally {
            progress = null
            storage.detachChunks()
            active.value = null
            input = ""
            output = null
        }
    }

    suspend fun restoreTranscription(data: String, publicVideo: Video? = null): Video = mutex.withLock {
        withContext(dispatcher) {
            val fields = data.asObject()
            if (publicVideo == null) return@withContext applyTranscription(fields)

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
    }

    private fun transcriptionTrack(fields: JsonObject): Transcript {
        check(fields.string("subtitleSource") == "offscreen_asr")
        check(fields.string("selectedSubtitleId") == "asr")
        val cues = fields.getValue("subtitleBody").cues()
        check(cues.isNotEmpty())
        return Transcript(fields.string("selectedSubtitleId"), cues, "语音转写")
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

    override suspend fun loadTrack(id: String): List<Cue> = mutex.withLock {
        withContext(dispatcher) {
            val payload = buildJsonObject { put("clipKey", clipKey); put("id", id) }
            val result = evaluate(payload, """
                const track = await biliscriptCore.reader.loadSubtitles(input.clipKey, input.id);
                loadedTracks.set(input.id, track);
                return JSON.stringify({body:track.body});
            """).asObject()
            result.getValue("body").cues().also { check(it.isNotEmpty()) }
        }
    }

    override suspend fun ankiFile(cards: JsonObject, title: String): ReaderFile = mutex.withLock {
        withContext(dispatcher) {
            val file = evaluate(buildJsonObject {
                put("cards", cards)
                put("title", title)
            }, """
                return JSON.stringify(biliscriptCore.buildAnkiExport(input.cards, input.title));
            """).asObject()
            ReaderFile(file.string("filename"), file.string("content"))
        }
    }

    override suspend fun parseWidgetPayload(kind: String, source: String): String = mutex.withLock {
        withContext(dispatcher) {
            evaluate(buildJsonObject {
                put("kind", kind)
                put("source", source)
            }, """
                return JSON.stringify(biliscriptCore.parseNativeWidgetBlock(input.kind, input.source));
            """)
        }
    }

    suspend fun subtitleFile(track: Transcript, extension: String): ReaderFile = mutex.withLock {
        require(extension in listOf("srt", "vtt", "txt"))
        withContext(dispatcher) {
            val input = buildJsonObject {
                put("track", track.code)
                put("extension", extension)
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
                    extension:input.extension, language, includeDateInFilename:true
                });
                const text = biliscriptCore.renderSubtitleBatch({
                    extension:input.extension, body, offset:0, includeTimestampInBody:true
                });
                return JSON.stringify({name, text});
            """).asObject()
            output = null
            ReaderFile(file.string("name"), file.string("text").also { check(it.isNotBlank()) })
        }
    }


    override suspend fun summarize(track: Transcript, emit: (OverviewFrame) -> Unit): Overview? {
        var result: Overview? = null
        val done = generate(track, {
            if (source is Replay) source.prepareOverview(track)
            put("kind", "overview")
        }) { message ->
            when (message.string("type")) {
                "overview-delta" -> emit(message.overviewFrame())
                "overview-ready" -> result = Overview(message.getValue("analysis").jsonObject)
            }
        }
        return if (done) checkNotNull(result) else null
    }

    override suspend fun ask(
        question: String, track: Transcript, index: Int, history: TurnHistory,
        overview: Overview?, onTools: (List<JsonObject>) -> Unit, emit: (ChatFrame) -> Unit
    ): Boolean = chat(track, question, history, onTools, emit) {
        if (source is Replay) source.prepare(question, track, index)
        overview?.let { put("overview", it.analysis) }
    }

    internal suspend fun generalHistory(payload: JsonObject, script: String): String = mutex.withLock {
        check(generalArchive != null)
        withContext(dispatcher) {
            try {
                evaluate(payload, """
                    const key = biliscriptCore.GENERAL_CHAT_CONTEXT_KEY;
                    const history = biliscriptCore.reader.history;
                    $script
                """)
            } finally {
                input = ""
                output = null
            }
        }
    }

    suspend fun askGeneral(
        conversationId: String, question: String, history: TurnHistory = TurnHistory(),
        onTools: (List<JsonObject>) -> Unit = {}, emit: (ChatFrame) -> Unit
    ): Boolean = chat(null, question, history, onTools, emit) {
        require(conversationId.isNotBlank())
        put("conversationId", conversationId)
    }

    private suspend fun chat(
        track: Transcript?, question: String, history: TurnHistory,
        onTools: (List<JsonObject>) -> Unit, emit: (ChatFrame) -> Unit,
        context: JsonObjectBuilder.() -> Unit
    ): Boolean {
        var finished = false
        val done = generate(track, {
            context()
            put("kind", "chat")
            put("question", question)
            putJsonArray("history") {
                history.rows.filterNot { it.turn.stopped }.forEach { (turn, tools) ->
                    addJsonObject { put("role","user"); put("content",turn.prompt) }
                    tools.forEach { add(it) }
                    addJsonObject { put("role","assistant"); put("content",turn.answer) }
                }
            }
        }) { message ->
            if (message.string("type") == "chat") {
                val event = message.getValue("event").jsonObject
                when (event.string("type")) {
                    "token", "reasoning", "tool-call", "tool-result", "notice", "stream-reset" ->
                        emit(message.chatFrame(event))
                    "tool-turn" -> onTools(event.getValue("messages").jsonArray.toolMessages())
                    "done" -> finished = true
                    "error" -> failure = event.toString()
                }
            }
        }
        check(!done || finished) { "缺少对话结束事件" }
        return done
    }

    private suspend fun generate(
        track: Transcript?, task: JsonObjectBuilder.() -> Unit, onEvent: (JsonObject) -> Unit
    ): Boolean {
        val model = checkNotNull(source.model)
        check(active.compareAndSet(null, Generation(model))) { "正在生成回答" }
        try {
            return mutex.withLock {
                withContext(dispatcher) {
                    check((generalArchive != null) == (track == null)) { "对话上下文与阅读会话不一致" }
                    if (track == null && clipKey.isEmpty()) {
                        clipKey = evaluate(buildJsonObject {}, "return biliscriptCore.GENERAL_CHAT_CONTEXT_KEY;")
                    }
                    request++
                    val inputData = buildJsonObject {
                        put("enableCostGuard", model.enableCostGuard)
                        put("baseUrl", model.baseUrl)
                        put("model", model.name)
                        put("requestId", "ask-" + request)
                        track?.let { put("track", it.code) }
                        task()
                    }
                    receive = { message ->
                        if (track == null) check(message.string("conversationId") == inputData.string("conversationId"))
                        onEvent(message)
                    }
                    val status = evaluate(inputData, """
                        const general = input.conversationId !== undefined;
                        const clipKey = general ? biliscriptCore.GENERAL_CHAT_CONTEXT_KEY : session.clipKey;
                        const clip = general ? {isVideoContext:false} : session.clip;
                        if (!general && !conversations.has(input.track)) conversations.set(input.track, __winterUuid());
                        const task = input.kind === "overview" ? {
                            kind:"overview", requestId:input.requestId, clipKey, forceRefresh:true,
                            sections:{summary:true,chapters:true}
                        } : {
                            kind:"chat", requestId:input.requestId, clipKey,
                            conversationId:general ? input.conversationId : conversations.get(input.track),
                            displayedOverview:input.overview,
                            messages:[...input.history,{role:"user",content:input.question}]
                        };
                        const config = {
                            provider:{baseUrl:input.baseUrl, model:input.model, apiKey:"native", protocol:"openai"},
                            settings:{enableCostGuard:input.enableCostGuard,summaryIncludeDanmaku:false,summaryIncludeComments:false,
                                autoGenerateQuestions:input.kind === "overview"}, searchProviders:[]
                        };
                        let stopped = false;
                        __aiWaitStop().then(cancel => {
                            if (cancel) {
                                stopped = true;
                                biliscriptCore.abortGeneration();
                            }
                        });
                        try {
                            const track = general ? null : loadedTracks.get(input.track);
                            const selected = track ? {...clip, subtitleBody:track.body,
                                selectedSubtitleId:track.trackId, selectedSubtitleLang:track.language,
                                timestampsReliable:track.timestampsReliable,
                                subtitleSource:track.subtitleSource ?? clip.subtitleSource} : clip;
                            try {
                                await biliscriptCore.generate(task, selected, config);
                            } catch (error) {
                                const prefix = "费用确认：";
                                if (!input.enableCostGuard || !error?.message?.startsWith(prefix)) throw error;
                                if (stopped || !await __aiConfirmCost(error.message.slice(prefix.length)) || stopped)
                                    return "stopped";
                                await biliscriptCore.generate({...task, costConfirmed:true}, selected, config);
                            }
                            return stopped ? "stopped" : "done";
                        } catch (e) {
                            if (stopped && e?.name === "AbortError") return "stopped";
                            throw e;
                        } finally {
                            __aiComplete();
                        }
                    """)
                    status == "done"
                }
            }
        } finally {
            receive = null
            active.value = null
            input = ""
        }
    }

    override suspend fun translationTargets(track: Transcript): TranslationTargets = mutex.withLock {
        withContext(dispatcher) {
            val result = evaluate(buildJsonObject { put("track", track.code) }, """
                const source = loadedTracks.get(input.track)?.language || session.clip.selectedSubtitleLang;
                return JSON.stringify(await biliscriptCore.settings.getTranslationLanguageView(source));
            """).asObject()
            TranslationTargets(result.string("effectiveTarget"), result.getValue("options").jsonArray.associate {
                it.jsonObject.string("value") to it.jsonObject.string("label")
            })
        }
    }

    override suspend fun translate(track: Transcript, target: String, progress: (Int) -> Unit): List<String>? {
        val model = checkNotNull(source.model)
        val generation = Generation(model)
        check(active.compareAndSet(null, generation))
        try {
            return mutex.withLock {
                withContext(dispatcher) {
                    var received = 0
                    translationProgress = { progress(++received) }
                    val result = evaluate(buildJsonObject {
                        put("baseUrl", model.baseUrl)
                        put("model", model.name)
                        put("track", track.code)
                        put("target", target)
                        put("confirm", model.enableCostGuard)
                    }, """
                        const {clip} = session;
                        const track = loadedTracks.get(input.track);
                        const items = track?.body || clip.subtitleBody;
                        const source = track?.language || clip.selectedSubtitleLang;
                        const provider = {
                            provider:{id:"reader"}, baseUrl:input.baseUrl, model:input.model,
                            apiKey:"native", protocol:"openai", presetId:"", isFallback:false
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
                                "使用 " + input.model + " 翻译整轨 " + items.length + " 段字幕，可能产生多次调用费用。"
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
                    if (result == "stopped" || generation.stop.await() || !model.matches(source.model)) {
                        return@withContext null
                    }
                    val translated = Json.parseToJsonElement(result).cues()
                    check(translated.size == track.cues.size)
                    translated.mapIndexed { index, cue ->
                        val original = track.cues[index]
                        check(cue.from == original.from && cue.end == original.end && cue.content.isNotBlank())
                        cue.content
                    }
                }
            }
        } finally {
            translationProgress = null
            input = ""
            output = null
            active.value = null
        }
    }

    override fun stop() { active.value?.stop?.complete(true) }

    suspend fun close() {
        stop()
        mutex.withLock {
            withContext(dispatcher) {
                timers.cancel()
                runtime?.close()
                runtime = null
            }
        }
    }
}
