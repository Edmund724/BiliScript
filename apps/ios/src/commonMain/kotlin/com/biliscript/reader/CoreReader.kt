package com.biliscript.reader

import com.dokar.quickjs.QuickJs
import com.dokar.quickjs.binding.asyncFunction
import com.dokar.quickjs.binding.function
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.*
import kotlin.time.TimeSource

internal interface ReaderSource {
    val link: String
    val model: ChatModel?
    val idle: Boolean
    fun loadSource(): String
    fun bind(js: QuickJs)
}

class ChatModel(val baseUrl: String, val name: String, internal val apiKey: String)

internal data class SubtitleFile(val name: String, val text: String)

internal class CoreReader(
    private val dispatcher: CoroutineDispatcher,
    private val source: ReaderSource,
    private val platform: (QuickJs) -> Unit
) : Reader {
    override val sample get() = source is Replay
    override val configured get() = source.model != null
    private val mutex = Mutex()
    private val timers = CoroutineScope(dispatcher + SupervisorJob())
    private val storage = MemoryStorage()
    private val active = MutableStateFlow<CompletableDeferred<Boolean>?>(null)
    private var request = 0
    private var clipKey = ""
    private var receive: ((JsonObject) -> Unit)? = null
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
        js.asyncFunction("__aiWaitStop") { checkNotNull(active.value).await() }
        js.function("__aiComplete") { checkNotNull(active.value).complete(false) }
        js.function("__aiEvent") { args ->
            val message = (args.single() as String).asObject()
            check(message.string("requestId") == "ask-" + request && message.string("clipKey") == clipKey)
            checkNotNull(receive)(message)
            Unit
        }
        storage.bind(js)
        source.bind(js)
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

    override suspend fun open(): Video = mutex.withLock {
        withContext(dispatcher) {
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
                    state:clip.subtitleFetchState, page:clip.pageIndex, pages:clip.pageCount
                });
            """).asObject()
            clipKey = result.string("clipKey")
            val body = result.getValue("body").cues()
            if (body.isEmpty()) {
                throw SubtitleUnavailable(
                    if (result.string("state") == "empty") "当前分 P 暂无可用的公开字幕。"
                    else "字幕暂时读取失败，请稍后重试。"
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
            val page = if (result.getValue("pages").jsonPrimitive.int > 1) " · P" + result.string("page") else ""
            Video(
                clipKey = clipKey,
                title = result.string("title") + page,
                author = result.string("author"),
                url = result.string("url"),
                tracks = tracks,
                duration = result.getValue("duration").jsonPrimitive.double
            )
        }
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

    suspend fun subtitleFile(track: Transcript, extension: String): SubtitleFile = mutex.withLock {
        require(extension in listOf("srt", "vtt", "txt"))
        withContext(dispatcher) {
            val input = buildJsonObject {
                put("track", track.code)
                put("extension", extension)
            }
            val file = evaluate(input, """
                const {clip} = session;
                const track = loadedTracks.get(input.track);
                const body = track ? track.body : clip.subtitleBody;
                const language = track?.language || clip.selectedSubtitleLang || input.track;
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
            SubtitleFile(file.string("name"), file.string("text").also { check(it.isNotBlank()) })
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
        val signal = CompletableDeferred<Boolean>()
        check(active.compareAndSet(null,signal)) { "正在生成回答" }
        try {
            return mutex.withLock {
                withContext(dispatcher) {
                    request++
                    receive = onEvent
                    val model = checkNotNull(source.model)
                    val status = evaluate(buildJsonObject {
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
                            settings:{summaryIncludeDanmaku:false,summaryIncludeComments:false,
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
                                selectedSubtitleId:input.track, selectedSubtitleLang:track.language} : clip;
                            await biliscriptCore.generate(task, selected, config);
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

    override fun stop() { active.value?.complete(true) }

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
