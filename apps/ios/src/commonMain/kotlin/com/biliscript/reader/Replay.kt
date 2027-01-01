package com.biliscript.reader

import com.biliscript.mobile.reader.formatTimestampSeconds
import com.biliscript.mobile.core.JsRuntimePort
import kotlin.io.encoding.Base64
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*

private const val SAMPLE_COMMENT = "离线热评样本建议先检查资料的出处。"
private const val SAMPLE_DANMAKU = "这个样本提醒核对原始资料"

// DmSegMobileReply 离线样本，12 秒和 15 秒各一条相似弹幕。解码、合并与点赞统计由 worker 处理。
private const val SAMPLE_SEGMENT =
    "Ci0Q4F0YATok6L+Z5Liq5qC35pys5o+Q6YaS5qC45a+55Y6f5aeL6LWE5paZeBkKMxCYdRgBOiro" +
    "v5nph4znmoTmoLfmnKzmj5DphpLmoLjlr7nljp/lp4votYTmlpnvvIF4Cw=="

// 首个 SSE 事件由两个字节块组成。等待 HTTP 取消信号，避免 UI 测试依赖模拟器速度。
internal fun pauseAfterFirstEvent(): suspend (Int) -> Unit {
    var delivered = 0
    // 首段一到就停止时，第三次读取可能已经属于重试。
    return { reply -> if (reply == 1 && delivered++ == 2) awaitCancellation() }
}

private fun splitEvents(data: String): ArrayDeque<ByteArray> {
    val chunks = ArrayDeque<ByteArray>()
    var start = 0
    for (separator in Regex("\r\n\r\n|\n\n|\r\r").findAll(data)) {
        val end = separator.range.last + 1
        chunks.add(data.substring(start, end).encodeToByteArray())
        start = end
    }
    if (start < data.length) chunks.add(data.substring(start).encodeToByteArray())
    return chunks
}

/** 用确定的应答代替视频站和推理服务。只在宿主 HTTP 接口分块，SSE 由现有 worker 解析。 */
internal class Replay(
    private val asset: (String) -> String,
    private val fixture: ((String, ByteArray?) -> String?)? = null,
    private val richMedia: Boolean = false,
    private val splitStream: (String) -> ArrayDeque<ByteArray> = ::splitEvents,
    private val nextFrame: suspend (reply: Int) -> Unit
) : ReaderSource {
    override var model: ChatModel? = ChatModel("https://service.test/v1", "fixture-model", "fixture")
    override val link get() = "https://www.bilibili.com/video/" + bvid
    private val meta = asset("meta.json").asObject()
    val bvid = meta.string("sampleBvid")
    val duration = meta.getValue("sampleDuration").jsonPrimitive.double
    private val bundle = asset("bundles.json").asObject().getValue(bvid).jsonObject
    private val bodies = asset("bodies.json").asObject()
    val englishId = bundle.getValue("data").jsonObject.getValue("subtitle").jsonObject
        .getValue("subtitles").jsonArray.first { it.jsonObject.string("lan") == "ai-en" }.jsonObject.string("id_str")
    private val view = buildJsonObject {
        put("code",0)
        putJsonObject("data") {
            put("bvid",bvid)
            put("aid",meta.getValue("sampleAid"))
            put("title","AI 与幻觉的讨论")
            put("pic","//i0.hdslb.com/bfs/archive/offline-sample.jpg?source=offline#sample")
            putJsonObject("owner") { put("name","BiliScript") }
            putJsonArray("pages") {
                addJsonObject {
                    put("cid", meta.getValue("sampleCid"))
                    put("page",1)
                    put("part","双语样本")
                    put("duration",duration)
                }
            }
        }
    }
    private class Response(
        val chunks: ArrayDeque<ByteArray>,
        val replyNumber: Int?,
        val contentType: String = if (replyNumber == null) "application/json" else "text/event-stream"
    ) {
        val closed = CompletableDeferred<Unit>()
    }
    private var serial = 0
    private var replyNumber = 0
    private val requests = mutableMapOf<String,Response>()
    private var answer = ""
    private var trackCode = ""
    var messages = JsonArray(emptyList())
        private set
    var interrupted = 0
        private set
    val streaming get() = requests.values.any { it.replyNumber != null && it.chunks.isNotEmpty() }
    override val idle get() = requests.isEmpty()

    override fun loadSource() = asset("biliscript-core.js")

    // 同一份离线素材服务多个并发请求，每个 JS 绑定只读取自己的答案和字幕轨。
    fun forQuestion(question: String, track: Transcript, index: Int): ReaderSource {
        val reply = sampleReply(question, track, index)
        return object : ReaderSource by this {
            override fun bind(js: JsRuntimePort, generationModel: () -> ChatModel) {
                bindRequests(js, generationModel, track.code, reply)
            }
        }
    }

    private fun sampleReply(question: String, track: Transcript, index: Int): String {
        if (richMedia) {
            return """
                离线公式与字幕流程

                $$
                \frac{1}{2} + \frac{1}{2} = 1
                $$

                ```mermaid
                flowchart LR
                  A[原文] --> B[译文]
                ```
            """.trimIndent()
        }
        val cues = track.cues
        val query = when {
            question.contains("幻觉") -> "幻觉"
            question.contains("hallucination", true) -> "hallucination"
            question.contains("AI", true) -> "AI"
            else -> question.trim()
        }
        val matches = cues.matching(query)
        val sample = if (matches.isEmpty()) {
            cues.withIndex().filter { it.index in index - 1..index + 1 }
        } else matches.take(3)
        val intro = if (matches.isEmpty()) {
            "以下是 " + formatTimestampSeconds(cues[index].from) + " 附近的原文。"
        } else "这条字幕轨中有 " + matches.size + " 个阅读段包含「" + query + "」。"
        return intro + "\n\n" + sample.joinToString("\n\n") {
            formatTimestampSeconds(it.value.from) + "  " + it.value.content
        }
    }

    fun prepareOverview(track: Transcript) {
        trackCode = track.code
        answer = """
            {"summary":"离线样本讨论了 AI 幻觉与核实信息的方法。","chapters":[
                {"title":"AI 幻觉","timestamp":"0:00","timestampSeconds":0,"summary":"模型可能生成错误信息。"},
                {"title":"核实信息","timestamp":"1:00","timestampSeconds":60,"summary":"需要核对原始来源。"}
            ],"questions":["如何识别幻觉？","如何核实来源？"]}
        """.trimIndent()
    }

    private fun sampleAnswer(prompt: String): String {
        val supplement = buildJsonArray {
            if (SAMPLE_COMMENT in prompt) add("离线热评样本建议核对资料出处和字幕原文。")
            if (SAMPLE_DANMAKU in prompt) add("离线弹幕样本在 0:12 提醒核对原始资料。")
        }
        if (supplement.isEmpty()) return answer
        return JsonObject(answer.asObject() + ("communitySupplement" to supplement)).toString()
    }

    private fun model(body: ByteArray, trackCode: String, reply: String?): Response {
        val request = body.decodeToString().asObject()
        if (request["stream"]?.jsonPrimitive?.boolean != true) {
            val prompt = request.getValue("messages").jsonArray.last().jsonObject.string("content")
            if ("【新增待归档对话】" in prompt) {
                messages = request.getValue("messages").jsonArray
                return jsonResponse("""{"choices":[{"index":0,"message":{"role":"assistant","content":"离线样本的前序讨论已归档。"},"finish_reason":"stop"}]}""")
            }
            check(prompt == "ping")
            if (request.string("model") == "gpt-5.1") {
                check("max_tokens" !in request && request.getValue("max_completion_tokens").jsonPrimitive.int == 1)
            }
            if (request.string("model") == "html-page") return jsonResponse("<html>Welcome</html>")
            if (request.string("model") == "error-page") return jsonResponse("""{"error":"bad endpoint"}""")
            return jsonResponse("""{"choices":[{"message":{"role":"assistant","content":"ok"}}]}""")
        }
        messages = request.getValue("messages").jsonArray
        val translation = messages.first().jsonObject.string("content").contains("\"translation\"")
        val response = if (translation) {
            val content = messages.last().jsonObject.string("content")
            buildJsonArray {
                for (item in Json.parseToJsonElement(content).jsonArray) {
                    addJsonObject {
                        put("id", item.jsonObject.string("id"))
                        put("translation", "示例译文 " + item.jsonObject.string("id"))
                    }
                }
            }.toString()
        } else if (trackCode.isEmpty()) {
            check(messages.first().jsonObject.string("content").contains("通用 AI 对话模式"))
            "这是离线普通对话的回答。"
        } else {
            val marker = if (trackCode == "zh") "中文第1段" else "EN-1"
            val prompt = messages.toString()
            check(marker in prompt) { "请求未包含所选字幕轨" }
            reply ?: sampleAnswer(prompt)
        }
        val chunks = ArrayDeque<ByteArray>()
        val width = if (translation) 256 else 4
        var start = 0
        while (start < response.length) {
            var end = (start + width).coerceAtMost(response.length)
            // SSE 事件包含完整字符，只有传输字节块会从 UTF-8 序列中间断开。
            if (end < response.length && response[end - 1].isHighSurrogate() && response[end].isLowSurrogate()) end++
            val delta = JsonPrimitive(response.substring(start, end)).toString()
            start = end
            val data = ("data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":" +
                delta + "},\"finish_reason\":null}]}\n\n").encodeToByteArray()
            val first = data.indexOfFirst { it < 0 }
            val cut = if (first >= 0) first + 1 else 3
            chunks.add(data.copyOfRange(0,cut))
            chunks.add(data.copyOfRange(cut,data.size))
        }
        chunks.add("data: {\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n".encodeToByteArray())
        return Response(chunks, ++replyNumber)
    }

    private fun video(url: String): Response {
        val api = "https://api.bilibili.com/x/v2"
        val aid = meta.string("sampleAid")
        val cid = meta.string("sampleCid")
        when (url) {
            "$api/reply/main?type=1&oid=$aid&mode=3&ps=20&pn=1" -> return jsonResponse("""
                {"code":0,"data":{"replies":[{"rpid":1,"like":15,"content":{"message":"$SAMPLE_COMMENT"}}]}}
            """.trimIndent())
            "$api/reply/main?type=1&oid=$aid&mode=2&ps=20&pn=1" -> return jsonResponse("""
                {"code":0,"data":{"replies":[{"rpid":2,"ctime":1735689600,"content":{"message":"新版已调整核查步骤。"}}]}}
            """.trimIndent())
            "$api/reply/reply?oid=$aid&type=1&root=1&ps=20&pn=1" -> return jsonResponse("""
                {"code":0,"data":{"replies":[{"content":{"message":"还可以比对原文和字幕。"}}]}}
            """.trimIndent())
            "$api/dm/web/seg.so?type=1&oid=$cid&segment_index=1" ->
                return Response(ArrayDeque(listOf(Base64.decode(SAMPLE_SEGMENT))), null, "application/octet-stream")
            "$api/dm/web/seg.so?type=1&oid=$cid&segment_index=2" ->
                return Response(ArrayDeque(), null, "application/octet-stream")
        }
        val path = url.substringAfter("://").substringAfter("/").substringBefore("?")
        val data = when {
            path == "x/web-interface/view" -> view.toString()
            path.startsWith("x/player/") -> bundle.toString()
            path == "x/tag/archive/tags" -> """{"code":0,"data":[]}"""
            "walkthrough-fixture/" in path -> bodies.getValue(path.substringAfterLast("/").removeSuffix(".json")).toString()
            else -> """{"code":-404}"""
        }
        return jsonResponse(data)
    }

    private fun jsonResponse(data: String) = Response(ArrayDeque(listOf(data.encodeToByteArray())), null)

    override fun bind(js: JsRuntimePort, generationModel: () -> ChatModel) =
        bindRequests(js, generationModel, null, null)

    private fun bindRequests(js: JsRuntimePort, generationModel: () -> ChatModel, track: String?, replyText: String?) {
        js.function("__httpReserve") { (++serial).toString() }
        js.asyncFunction("__httpOpen") { args ->
            val url = (args[1] as String).asObject().string("url")
            val replay = fixture?.invoke(url, args[2] as? ByteArray)
            val reply = if (replay?.startsWith("data: ") == true) {
                Response(splitStream(replay), ++replyNumber)
            } else if (replay != null) {
                jsonResponse(replay)
            } else if (url.startsWith("https://service.test/") && url.endsWith("/models")) {
                check(url == generationModel().modelsUrl)
                jsonResponse("""{"data":[{"id":"model-a"},{"id":"model-b"},{"id":"fixture-secret"}]}""")
            } else if (url.startsWith("https://service.test/")) {
                check(url == generationModel().baseUrl + "/chat/completions")
                model(args[2] as ByteArray, track ?: trackCode, replyText)
            } else video(url)
            requests[args[0] as String] = reply
            buildJsonObject {
                put("url",url)
                put("status",200)
                putJsonObject("headers") { put("content-type", reply.contentType) }
            }.toString()
        }
        js.asyncFunction("__httpRead") { args ->
            val call = requests[args[0] as String] ?: return@asyncFunction null
            if (call.replyNumber != null && call.chunks.isNotEmpty()) coroutineScope {
                val pacing = launch { nextFrame(call.replyNumber) }
                val signal = launch { call.closed.await(); pacing.cancel() }
                pacing.join()
                signal.cancel()
            }
            if (call.closed.isCompleted) null else call.chunks.removeFirstOrNull()
        }
        js.function("__httpCancel") { args ->
            val call = requests.remove(args[0] as String)
            if (call != null) {
                if (call.replyNumber != null && call.chunks.isNotEmpty()) interrupted++
                call.closed.complete(Unit)
            }
            Unit
        }
    }
}
