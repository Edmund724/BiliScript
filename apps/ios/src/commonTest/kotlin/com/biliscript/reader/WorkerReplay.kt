package com.biliscript.reader

import com.biliscript.mobile.reader.VideoTopic
import com.biliscript.mobile.core.JsRuntimePort
import com.biliscript.mobile.reader.PartSearchRequest
import kotlinx.coroutines.*
import kotlinx.serialization.json.*

internal class StreamFixture(private val data: JsonObject) {
    private val request = data.getValue("request").jsonObject
    private val response = data.getValue("response").jsonObject
    private val cuts = response.getValue("cuts").jsonArray.map { it.jsonPrimitive.int }
    val question = request.string("question")
    val track = request.string("track")
    val firstDelta = CompletableDeferred<Unit>()
    val nextRead = CompletableDeferred<Unit>()
    val cancelledRead = CompletableDeferred<Unit>()
    val lateCallback = CompletableDeferred<Unit>()
    private var reads = 0
    var opened = 0
        private set

    fun expected(name: String) = data.getValue("expected").jsonObject
        .getValue(name).jsonArray.map { it.jsonPrimitive.content }

    fun response(url: String, body: ByteArray?): String? {
        if (url != request.string("endpoint")) return null
        val payload = checkNotNull(body).decodeToString().asObject()
        check(payload.string("model") == request.string("model") && payload.getValue("stream").jsonPrimitive.boolean)
        check(question in payload.getValue("messages").jsonArray.last().toString())
        opened++
        return response.string("sse")
    }

    fun split(sse: String): ArrayDeque<ByteArray> {
        val bytes = sse.encodeToByteArray()
        val boundaries = listOf(0) + cuts + bytes.size
        return ArrayDeque(boundaries.zipWithNext { start, end ->
            require(end > start)
            bytes.copyOfRange(start, end)
        })
    }

    // 前两块拼成首个事件。让下一块在取消已经到达 HTTP 层后才返回。
    suspend fun read(reply: Int) {
        if (reply != 1 || ++reads != 3) return
        nextRead.complete(Unit)
        try {
            awaitCancellation()
        } finally {
            cancelledRead.complete(Unit)
            withContext(NonCancellable) { lateCallback.await() }
        }
    }
}

@OptIn(DelicateCoroutinesApi::class, ExperimentalCoroutinesApi::class)
private suspend fun withReplay(
    replay: Replay, platform: (JsRuntimePort) -> Unit, run: suspend (CoreReader) -> Unit
) = withTimeout(30_000) {
    newSingleThreadContext("BiliScript-Replay").use { thread ->
        val reader = CoreReader(thread, replay, platform)
        try {
            run(reader)
        } finally {
            withContext(NonCancellable) { reader.close() }
        }
    }
}

internal suspend fun verifyStreamReplay(
    sample: StreamFixture, asset: (String) -> String, platform: (JsRuntimePort) -> Unit
) {
    val replay = Replay(asset, sample::response, splitStream = sample::split, nextFrame = sample::read)
    withReplay(replay, platform) { reader ->
        val tracks = reader.open().tracks
        val track = tracks.single { it.code == sample.track }
        check(tracks.map { it.cues.size } == listOf(69, 51))
        check(track.cues.matching(sample.question).size == 20)
        val turn = Turn(sample.question)
        val cancelled = mutableListOf<String>()
        coroutineScope {
            val pending = async {
                reader.ask(turn, track, 0) {
                    check(it.eventType == "token")
                    cancelled += "delta:" + it.data
                    sample.firstDelta.complete(Unit)
                }
            }
            try {
                sample.firstDelta.await()
                sample.nextRead.await()
                reader.stop(VideoTopic(reader.clipKey, track.code).id)
                sample.cancelledRead.await()
            } finally {
                sample.lateCallback.complete(Unit)
            }
            check(!pending.await())
        }
        check(replay.interrupted == 1 && replay.idle)
        val retry = mutableListOf<String>()
        check(reader.ask(turn, track, 0) {
            check(it.eventType == "token")
            retry += "delta:" + it.data
        })
        check(sample.opened == 2 && replay.idle)
        check(cancelled + "cancelled" == sample.expected("cancelled")) { "取消后收到 $cancelled" }
        check(retry + "done" == sample.expected("retry")) { "重试收到 $retry" }
    }
}

internal suspend fun verifyPartSearchCancellation(asset: (String) -> String, platform: (JsRuntimePort) -> Unit) {
    val meta = asset("meta.json").asObject()
    val cid = meta.string("sampleCid").toLong()
    val duration = meta.getValue("sampleDuration").jsonPrimitive.int
    val directory = """{"code":0,"data":{
        "bvid":"${meta.string("sampleBvid")}","aid":${meta.string("sampleAid")},"title":"课程",
        "season_id":81,"duration":${duration * 2},"owner":{"name":"BiliScript"},"pages":[
            {"cid":$cid,"page":1,"part":"导论","duration":$duration},
            {"cid":${cid + 1},"page":2,"part":"实例","duration":$duration}
        ]}}"""
    val reading = CompletableDeferred<Unit>()
    var views = 0
    val replay = Replay(asset, fixture = { url, _ ->
        when {
            "/x/web-interface/view?" !in url -> null
            ++views == 2 -> "data: $directory\n\n"
            else -> directory
        }
    }) {
        reading.complete(Unit)
        awaitCancellation()
    }
    withReplay(replay, platform) { reader ->
        val video = reader.open()
        check(video.multiPart && video.inSeason)
        val request = PartSearchRequest("幻觉", "video", "导论")
        coroutineScope {
            val search = async { reader.searchParts(request) }
            reading.await()
            search.cancelAndJoin()
            check(replay.interrupted == 1 && replay.idle)
        }
        val retry = reader.searchParts(request)
        check(retry.size == 2 && reader.clipKey == video.clipKey && replay.idle)
    }
}

internal suspend fun verifyRuntimeBindings(asset: (String) -> String, platform: (JsRuntimePort) -> Unit) {
    var retained: ByteArray? = null
    withReplay(Replay(asset) {}, { js ->
        platform(js)
        js.function("__nativeEcho") { args -> (args.single() as ByteArray).also { retained = it } }
        js.asyncFunction("__nativeRead") {
            yield()
            checkNotNull(retained)
        }
        js.asyncFunction("__nativeFail") {
            yield()
            error("host-error")
        }
    }) { reader ->
        val input = buildJsonObject {}
        val bytes = reader.evaluateWorker(input, """
            const bytes = new Uint8Array([1, 0, 255, 127, 2]);
            const echo = __nativeEcho(bytes.subarray(1, 4));
            bytes.fill(0);
            const result = [echo.join(",")];
            echo.fill(0);
            const cancelled = setTimeout(() => result.push("late"), 0);
            clearTimeout(cancelled);
            await new Promise(resolve => setTimeout(resolve, 0));
            result.push((await __nativeRead()).join(","));
            return result.join("|");
        """)
        check(bytes == "0,255,127|0,255,127") { "字节回放结果为 $bytes" }
        val failure = runCatching {
            reader.evaluateWorker(input, """await __nativeRead(); throw new Error("replay-error");""")
        }.exceptionOrNull()
        check(failure is IllegalStateException && "replay-error" in failure.message.orEmpty()) { failure.toString() }
        val rejected = runCatching {
            reader.evaluateWorker(input, """await __nativeFail(); return "unexpected";""")
        }.exceptionOrNull()
        check(rejected != null && "host-error" in rejected.message.orEmpty()) { rejected.toString() }
        check(reader.evaluateWorker(input, """return "ready";""") == "ready")
    }
}
