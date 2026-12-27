package com.biliscript.reader

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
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

internal interface ReaderSource {
    val link: String
    val model: ChatModel?
    val idle: Boolean
    fun loadSource(): String
    fun bind(js: QuickJs, generationModel: () -> ChatModel)
}

class ChatModel(
    val baseUrl: String, val name: String, internal val apiKey: String, val enableCostGuard: Boolean = false
) {
    internal fun matches(current: ChatModel?) =
        current != null && baseUrl == current.baseUrl && name == current.name && apiKey == current.apiKey &&
            enableCostGuard == current.enableCostGuard
}

internal class CoreReader(
    private val dispatcher: CoroutineDispatcher,
    private val source: ReaderSource,
    private val platform: (QuickJs) -> Unit
) : Reader {
    override val sample get() = source is Replay
    override val configured get() = source.model != null
    override var costPrompt by mutableStateOf<CostPrompt?>(null)
        private set
    private val mutex = Mutex()
    private val timers = CoroutineScope(dispatcher + SupervisorJob())
    private val storage = MemoryStorage()
    private class Generation(val model: ChatModel) {
        val stop = CompletableDeferred<Boolean>()
    }
    private val active = MutableStateFlow<Generation?>(null)
    private var request = 0
    var clipKey = ""
        private set
    var transcription: String? = null
        private set
    private var receive: ((JsonObject) -> Unit)? = null
    private var progress: ((String) -> Unit)? = null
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
            costPrompt = prompt
            try {
                val approved = select {
                    generation.stop.onAwait { false }
                    prompt.decision.onAwait { it }
                }
                approved && generation.model.matches(source.model)
            } finally {
                costPrompt = null
            }
        }
        js.function("__aiComplete") { checkNotNull(active.value).stop.complete(false) }
        js.function("__subtitleProgress") { args ->
            progress?.invoke((args.single() as String).asObject().string("message"))
            Unit
        }
        // 保存和停止只有第一个能完成 deferred，先停止时必须拒绝写入字幕。
        js.function("__subtitleBeginSave") {
            // complete 只允许停止和开始保存中的一方成功。
            val saving = checkNotNull(active.value).stop.complete(false)
            if (saving) storage.detachChunks()
            saving
        }
        js.function("__aiEvent") { args ->
            val message = (args.single() as String).asObject()
            check(message.string("requestId") == "ask-" + request && message.string("clipKey") == clipKey)
            checkNotNull(receive)(message)
            Unit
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
                    if (input.listModels) {
                        const response = await http.request({url:input.baseUrl + "/models", method:"GET"});
                        if (!response.ok) {
                            await response.cancel();
                            throw new Error("无法获取模型列表");
                        }
                        const {data} = await response.json();
                        if (!Array.isArray(data)) throw new Error("模型列表格式错误");
                        return JSON.stringify(data.map(item => item?.id)
                            .filter(id => typeof id === "string" || Number.isFinite(id)).map(String));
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
                        const test = await biliscriptCore.settings.testProvider("ai", {
                            id:"ios-probe", baseUrl:input.baseUrl, model:input.model,
                            apiKey:"native", protocol:"openai"
                        });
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
                put("link", source.link)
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
                    globalThis.english = (await reader.loadSubtitles(s.clipKey, input.english)).body;
                    loadedTracks.set("en", {body:english, language:"en"});
                }
                return JSON.stringify({
                    clipKey:s.clipKey, title:clip.title, author:clip.author || "", url:clip.url,
                    duration:clip.videoDuration || 0, body:clip.subtitleBody, en:globalThis.english,
                    options:clip.subtitleOptions, selected:clip.selectedSubtitleId,
                    state:clip.subtitleFetchState, eligible:s.asrEligible, page:clip.pageIndex, pages:clip.pageCount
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
                listOf(Transcript("zh", body, "中文"), Transcript("en", result.getValue("en").cues(), "English"))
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
        val page = if (getValue("pages").jsonPrimitive.int > 1) " · P" + string("page") else ""
        return Video(
            clipKey = clipKey,
            title = string("title") + page,
            author = string("author"),
            url = string("url"),
            tracks = tracks,
            duration = getValue("duration").jsonPrimitive.double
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
                    body:input.subtitleBody, language:input.selectedSubtitleLang,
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
            return JSON.stringify({
                title:clip.title, author:clip.author || "", url:clip.url,
                duration:clip.videoDuration || 0, page:clip.pageIndex, pages:clip.pageCount
            });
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

    override suspend fun summarize(track: Transcript, emit: (String) -> Unit): Overview? {
        var result: Overview? = null
        val preview = StringBuilder()
        val done = generate(track, {
            if (source is Replay) source.prepareOverview(track)
            put("kind", "overview")
        }) { message ->
            when (message.string("type")) {
                "overview-delta" -> {
                    if (message["reset"]?.jsonPrimitive?.boolean == true) preview.clear()
                    preview.append(message.string("text"))
                    emit(preview.toString())
                }
                "overview-ready" -> result = Overview(message.getValue("analysis").jsonObject)
            }
        }
        return if (done) checkNotNull(result) else null
    }

    override suspend fun ask(
        question: String, track: Transcript, index: Int, history: List<Turn>,
        overview: Overview?, emit: (String) -> Unit
    ): Boolean {
        var finished = false
        val done = generate(track, {
            if (source is Replay) source.prepare(question, track, index)
            put("kind", "chat")
            put("question", question)
            overview?.let { put("overview", it.analysis) }
            putJsonArray("history") {
                history.filterNot { it.stopped }.forEach { turn ->
                    addJsonObject { put("role","user"); put("content",turn.question) }
                    addJsonObject { put("role","assistant"); put("content",turn.answer) }
                }
            }
        }) { message ->
            if (message.string("type") == "chat") {
                val event = message.getValue("event").jsonObject
                when (event.string("type")) {
                    "token" -> emit(event.string("data"))
                    "done" -> finished = true
                    "error" -> failure = event.toString()
                }
            }
        }
        check(!done || finished) { "缺少对话结束事件" }
        return done
    }

    private suspend fun generate(
        track: Transcript, task: JsonObjectBuilder.() -> Unit, onEvent: (JsonObject) -> Unit
    ): Boolean {
        val model = checkNotNull(source.model)
        check(active.compareAndSet(null, Generation(model))) { "正在生成回答" }
        try {
            return mutex.withLock {
                withContext(dispatcher) {
                    request++
                    receive = onEvent
                    val status = evaluate(buildJsonObject {
                        put("enableCostGuard", model.enableCostGuard)
                        put("baseUrl", model.baseUrl)
                        put("model", model.name)
                        put("requestId", "ask-" + request)
                        put("track", track.code)
                        task()
                    }, """
                        const {clipKey, clip} = session;
                        if (!conversations.has(input.track)) conversations.set(input.track, __winterUuid());
                        const task = input.kind === "overview" ? {
                            kind:"overview", requestId:input.requestId, clipKey, forceRefresh:true,
                            sections:{summary:true,chapters:true}
                        } : {
                            kind:"chat", requestId:input.requestId, clipKey, conversationId:conversations.get(input.track),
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
                            const track = loadedTracks.get(input.track);
                            const selected = track ? {...clip, subtitleBody:track.body,
                                subtitleSource:track.subtitleSource ?? clip.subtitleSource,
                                timestampsReliable:track.timestampsReliable ?? clip.timestampsReliable,
                                selectedSubtitleId:input.track, selectedSubtitleLang:track.language} : clip;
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
