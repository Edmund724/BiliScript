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
    val idle: Boolean
    fun loadSource(): String
    fun bind(js: QuickJs)
}

internal class CoreReader(
    private val dispatcher: CoroutineDispatcher,
    private val source: ReaderSource,
    private val platform: (QuickJs) -> Unit
) : Reader {
    override val sample get() = source is Replay
    private val mutex = Mutex()
    private val timers = CoroutineScope(dispatcher + SupervisorJob())
    private val storage = MemoryStorage()
    private val active = MutableStateFlow<CompletableDeferred<Boolean>?>(null)
    private var request = 0
    private var clipKey = ""
    private var receive: ((String) -> Unit)? = null
    private var finished = false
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
            val event = message.getValue("event").jsonObject
            when (event.string("type")) {
                "token" -> checkNotNull(receive)(event.string("data"))
                "done" -> finished = true
                "error" -> failure = event.toString()
            }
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
                if (input.english) {
                    globalThis.session = s;
                    globalThis.english = (await reader.loadSubtitles(s.clipKey, input.english)).body;
                    globalThis.conversation = {zh: __winterUuid(), en: __winterUuid()};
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
                return JSON.stringify(track);
            """).asObject()
            result.getValue("body").cues().also { check(it.isNotEmpty()) }
        }
    }

    override suspend fun ask(
        question: String, track: Transcript, index: Int, history: List<Turn>, emit: (String) -> Unit
    ): Boolean {
        val signal = CompletableDeferred<Boolean>()
        check(active.compareAndSet(null,signal)) { "正在生成回答" }
        try {
            return mutex.withLock {
                withContext(dispatcher) {
                    request++
                    receive = emit
                    finished = false
                    check(source is Replay)
                    source.prepare(question,track,index)
                    val status = evaluate(buildJsonObject {
                        put("requestId", "ask-" + request)
                        put("question", question)
                        put("track", track.code)
                        putJsonArray("history") {
                            history.filterNot { it.stopped }.forEach { turn ->
                                addJsonObject { put("role","user"); put("content",turn.question) }
                                addJsonObject { put("role","assistant"); put("content",turn.answer) }
                            }
                        }
                    }, """
                        const {clipKey, clip} = session;
                        const task = {
                            kind:"chat", requestId:input.requestId, clipKey, conversationId:conversation[input.track],
                            messages:[...input.history,{role:"user",content:input.question}]
                        };
                        const config = {
                            provider:{baseUrl:"https://service.test/v1", model:"fixture-model", apiKey:"fixture", protocol:"openai"},
                            settings:{summaryIncludeDanmaku:false,autoGenerateQuestions:false}, searchProviders:[]
                        };
                        let stopped = false;
                        __aiWaitStop().then(cancel => {
                            if (cancel) {
                                stopped = true;
                                biliscriptCore.abortGeneration();
                            }
                        });
                        try {
                            const selected = input.track === "en" ? {...clip, subtitleBody:english} : clip;
                            await biliscriptCore.generate(task, selected, config);
                            return stopped ? "stopped" : "done";
                        } catch (e) {
                            if (stopped && e?.name === "AbortError") return "stopped";
                            throw e;
                        } finally {
                            __aiComplete();
                        }
                    """)
                    check(status == "stopped" || finished) { "缺少对话结束事件" }
                    status == "done"
                }
            }
        } finally {
            receive = null
            active.value = null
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
