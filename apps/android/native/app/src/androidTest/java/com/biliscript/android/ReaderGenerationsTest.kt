package com.biliscript.android

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.biliscript.android.model.ChatConversationRecord
import com.biliscript.android.model.ChatMessageRecord
import com.biliscript.android.model.ChatTextAttachment
import com.biliscript.android.model.GENERAL_CHAT_CONTEXT_KEY
import com.biliscript.android.model.GENERAL_MAIN_STREAM_ID
import com.biliscript.android.ui.chat.ImageWebpCompressor
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import okhttp3.Call
import okhttp3.EventListener
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.ResponseBody.Companion.asResponseBody
import okio.Buffer
import okio.Pipe
import okio.buffer
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

private const val VIDEO_ID = "BV1mAam6tEL8"
private const val KEY = "bilibili|$VIDEO_ID|101"

internal fun chat(clipKey: String = KEY) = JSONObject()
    .put("clipKey", clipKey).put("kind", "chat").put("requestId", "chat-1").put("conversationId", "conv-1")
    .put("messages", JSONArray("""[{"role":"user","content":"介绍这段视频"}]"""))

internal fun sse(content: String) =
    "data: {\"choices\":[{\"index\":0,\"delta\":{\"reasoning_content\":\"思考\"}}]}\n\n" +
    "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":${JSONObject.quote(content)}}}]}\n\n"

internal const val CHAT_DONE =
    "data: {\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n"

internal fun Pipe.chatStream(request: Request) = request.reply(200, headers = arrayOf("Content-Type", "text/event-stream"))
    .newBuilder().body(source.buffer().asResponseBody("text/event-stream".toMediaType())).build().also {
        val buffer = Buffer().writeUtf8(sse("部分回答"))
        sink.write(buffer, buffer.size)
    }

internal suspend fun ReaderHost.configureAi() {
    val provider = JSONObject("""
        {"id":"mock","name":"Mock","presetId":"custom","baseUrl":"https://service.test/v1",
         "protocol":"openai","models":["mock-model"],"apiKey":"fixture"}
    """)
    val settings = JSONObject("""{"defaultModel":"mock","defaultAiModel":"mock-model","enableCostGuard":false}""")
    dispatch("saveProviders", JSONArray().put("ai").put(JSONArray().put(provider)))
    dispatch("saveSettings", JSONArray().put(settings))
}

private fun client(ai: Interceptor): OkHttpClient.Builder = PublicVideoServer().client.newBuilder().apply {
    interceptors().add(0) { chain ->
        if (chain.request().url.host == "service.test") ai.intercept(chain)
        else chain.proceed(chain.request())
    }
}

internal fun compactionRecord(key: String, original: String): JSONObject {
    val messages = JSONArray()
        .put(JSONObject().put("role", "user").put("id", "q1").put("content", original))
        .put(JSONObject().put("role", "assistant").put("id", "a1").put("content", "轨道周期为九十分钟"))
        .put(JSONObject().put("role", "user").put("id", "q2").put("content", "起点在哪里"))
        .put(JSONObject().put("role", "assistant").put("id", "a2").put("content", "发射场"))
        .put(JSONObject().put("role", "user").put("id", "q3").put("content", "何时返回"))
        .put(JSONObject().put("role", "assistant").put("id", "a3").put("content", "周五返航"))
    return JSONObject()
        .put("kind", "chat").put("id", "conv-1").put("title", "航天问题")
        .put("contextKey", key).put("isVideoContext", key == KEY)
        .put("contextTitle", "").put("contextUrl", "")
        .put("createdAt", 1L).put("updatedAt", 2L).put("messages", messages)
}

internal class CompactionServer(
    private val rejectFirst: Boolean = false, firstAnswer: String = "根据记录回答", holdFirst: CountDownLatch? = null
) {
    val summaries = CopyOnWriteArrayList<String>()
    val requests = CopyOnWriteArrayList<String>()
    val summaryRequested = CompletableDeferred<Unit>()
    val client = client { chain ->
        val request = chain.request()
        val body = Buffer().also { request.body!!.writeTo(it) }.readUtf8()
        if (body.contains("对话记忆归档助手")) {
            summaries.add(body)
            if (summaryRequested.complete(Unit) && holdFirst != null) check(holdFirst.await(10, TimeUnit.SECONDS))
            val data = """{"choices":[{"message":{"role":"assistant","content":"归档结论：轨道周期九十分钟"},"finish_reason":"stop"}]}"""
            request.reply(200, data.toByteArray(), "Content-Type", "application/json")
        } else {
            requests.add(body)
            if (rejectFirst && requests.size == 1) {
                request.reply(400, """{"error":{"message":"maximum context length exceeded"}}""".toByteArray())
            } else {
                val answer = if (requests.size == 1) firstAnswer else "根据记录回答"
                request.reply(200, (sse(answer) + CHAT_DONE).toByteArray(), "Content-Type", "text/event-stream")
            }
        }
    }.build()
}

@RunWith(AndroidJUnit4::class)
class ReaderGenerationsTest {
    private fun distinctReply(length: Int) = CharArray(length) { ('一'.code + it).toChar() }.concatToString()

    private fun exercise(client: OkHttpClient, verify: suspend ReaderHost.() -> Unit) = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val database = "generation-${UUID.randomUUID()}.db"
        val host = ReaderHost(context, NativeStorage(context, database), NativeHttp(client))
        try {
            host.configureAi()
            host.open(VIDEO_ID)
            withTimeout(15_000) { host.verify() }
        } finally {
            host.close()
            context.deleteDatabase(database)
        }
    }

    private suspend fun ReaderHost.next(task: JSONObject, expected: String) = coroutineScope {
        val update = async(start = CoroutineStart.UNDISPATCHED) {
            events.first { event ->
                val type = JSONObject(event.json).optJSONObject("event")?.optString("type") ?: event.type
                type == expected || type == "failed"
            }
        }
        dispatch("startTask", JSONArray().put(task))
        val result = update.await()
        assertFalse(result.json, result.type == "failed")
    }

    @Test
    fun automaticCompactionPersistsBeforeReply() {
        val server = CompactionServer()
        exercise(server.client) {
            val original = "轨道参数".repeat(6_000)
            val record = compactionRecord(KEY, original)
            dispatch("saveConversation", JSONArray().put(record))
            val messages = record.getJSONArray("messages").put(JSONObject().put("role", "user").put("content", "继续分析"))
            next(chat().put("messages", messages), "done")
            assertTrue(server.summaries.single().contains(original))
            assertTrue(server.requests.single().contains("归档结论：轨道周期九十分钟"))
            assertFalse(server.requests.single().contains(original))
            val saved = JSONObject(dispatch("loadConversation", JSONArray().put("conv-1")))
            assertEquals(original, saved.getJSONArray("messages").getJSONObject(0).getString("content"))
            assertEquals(2, saved.getJSONObject("summaryAnchor").getInt("coveredMessageCount"))
            assertEquals(8, saved.getJSONArray("messages").length())
        }
    }

    @Test
    fun videoCompactionDoesNotBlockSmallRequestsOrOtherVideosWithTheSameId() {
        val release = CountDownLatch(1)
        val server = CompactionServer(holdFirst = release)
        val other = "youtube|abcdefghijk|0"
        fun compactArgs(key: String) = JSONArray().put(JSONObject().put("clipKey", key).put("conversationId", "conv-1"))
        exercise(server.client) {
            val first = compactionRecord(KEY, "卫星轨道".repeat(200))
            val second = compactionRecord(other, "着陆地点".repeat(200)).put("isVideoContext", true)
            dispatch("saveConversation", JSONArray().put(first))
            dispatch("saveConversation", JSONArray().put(second))
            coroutineScope {
                val held = async { dispatch("compactConversation", compactArgs(KEY)) }
                try {
                    server.summaryRequested.await()
                    assertEquals("true", dispatch("compactConversation", compactArgs(other)))
                    val followup = first.getJSONArray("messages").put(JSONObject().put("role", "user").put("content", "继续分析"))
                    next(chat().put("messages", followup), "done")
                    assertTrue(server.requests.single().contains("卫星轨道"))
                    assertTrue(server.summaries.last().contains("着陆地点"))
                    assertFalse(held.isCompleted)
                } finally {
                    release.countDown()
                }
                assertEquals("true", held.await())
            }
            val saved = JSONObject(dispatch("loadConversation", JSONArray().put("conv-1").put(KEY)))
            assertEquals(8, saved.getJSONArray("messages").length())
            assertEquals("""["q1","a1"]""", saved.getJSONObject("summaryAnchor").getJSONArray("coveredMessageIds").toString())
        }
    }

    @Test
    fun longReplyTriggersBackgroundSummaryAndNextTurnReusesIt() {
        val server = CompactionServer(firstAnswer = distinctReply(11_000))
        exercise(server.client) {
            val original = "轨道参数".repeat(3_000)
            val record = compactionRecord(KEY, original)
            dispatch("saveConversation", JSONArray().put(record))
            val messages = record.getJSONArray("messages").put(JSONObject().put("role", "user").put("content", "继续分析"))
            next(chat().put("messages", messages), "done")
            assertTrue(server.requests.single().contains(original))
            server.summaryRequested.await()
            val saved = JSONObject(dispatch("loadConversation", JSONArray().put("conv-1")))
            val followup = saved.getJSONArray("messages").put(JSONObject().put("role", "user").put("content", "再核对一下"))
            next(chat().put("requestId", "chat-2").put("messages", followup), "done")
            assertEquals(1, server.summaries.size)
            assertEquals(2, server.requests.size)
            assertTrue(server.requests.last().contains("归档结论：轨道周期九十分钟"))
            assertFalse(server.requests.last().contains(original))
        }
    }

    private suspend fun ReaderHost.awaitSegmentIndex(segmentId: String, count: Int, ids: List<String>) {
        while (!storage.contains("user-asset", "generalSummary:$segmentId")) yield()
        awaitIndex(count, ids)
    }

    private suspend fun ReaderHost.awaitIndex(count: Int, ids: List<String>) {
        val keys = JSONArray(ids.map { "d:$it" }).put("meta")
        val read = "__bsStorage.readGeneralIndex(JSON.stringify($keys))"
        while (true) {
            val entries = JSONObject(evaluateCore(read))
            val meta = entries.optString("meta")
            if (meta.isNotBlank() && JSONObject(meta).optInt("count") == count) {
                assertTrue(ids.all { entries.optString("d:$it").isNotBlank() })
                return
            }
            yield()
        }
    }

    private fun generalRecord(original: String): JSONObject {
        val record = compactionRecord(GENERAL_CHAT_CONTEXT_KEY, original).put("id", GENERAL_MAIN_STREAM_ID)
        val current = record.getJSONArray("messages")
        val history = JSONArray()
            .put(JSONObject().put("id", "old-question").put("segmentId", "seg-a")
                .put("role", "user").put("content", "旧段问题标记"))
            .put(JSONObject().put("id", "old-answer").put("segmentId", "seg-a")
                .put("role", "assistant").put("content", "Tokio 调度器采用任务窃取策略"))
        (0 until current.length()).forEach { history.put(current.getJSONObject(it).put("segmentId", "seg-b")) }
        return record.put("messages", history)
    }

    private fun generalQuestion(requestId: String, content: String, segmentId: String = "seg-b"): JSONObject {
        val user = JSONObject().put("role", "user").put("content", content)
            .put("id", requestId).put("segmentId", segmentId)
        return chat(GENERAL_CHAT_CONTEXT_KEY).put("conversationId", GENERAL_MAIN_STREAM_ID)
            .put("requestId", requestId).put("incremental", true).put("messages", JSONArray().put(user))
    }

    private fun frequentTermRecord(): JSONObject {
        val messages = JSONArray().put(JSONObject()
            .put("id", "archived").put("segmentId", "seg-a").put("role", "user")
            .put("content", "caption ".repeat(30) + "原稿校验码 QX4729"))
        repeat(256) { i ->
            messages.put(JSONObject().put("id", "note-$i").put("role", "user").put("segmentId", "archive")
                .put("content", "caption 近期备忘 仅供核对 排期与文案 需要重新检查用词和时间轴"))
        }
        return compactionRecord(GENERAL_CHAT_CONTEXT_KEY, "").put("id", GENERAL_MAIN_STREAM_ID)
            .put("messages", messages)
    }

    private fun historyToolCall(name: String, args: String): String {
        val tool = """{"name":"$name","arguments":${JSONObject.quote(args)}}"""
        val call = """{"index":0,"id":"call_$name","type":"function","function":$tool}"""
        return """data: {"choices":[{"index":0,"delta":{"tool_calls":[$call]}}]}""" + "\n\n" +
            """data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}""" + "\n\ndata: [DONE]\n\n"
    }

    @Test
    fun generalAndVideoRecallUseSharedPointersAndReadOnlyTheRequestedSegment() {
        val requests = CopyOnWriteArrayList<String>()
        val replies = ArrayDeque<String>()
        val provider = client { chain ->
            val request = chain.request()
            requests.add(Buffer().also { request.body!!.writeTo(it) }.readUtf8())
            request.reply(200, replies.removeFirst().toByteArray(), "Content-Type", "text/event-stream")
        }.build()
        exercise(provider) {
            val video = compactionRecord(KEY, "本视频私有提问")
            video.getJSONArray("messages").getJSONObject(1).put("content", "OrbitCache 采用环形缓存")
            val other = compactionRecord("youtube|abcdefghijk|0", "RainVault 启用冷备份").put("isVideoContext", true)
            other.getJSONArray("messages").getJSONObject(0).put("attachments", JSONArray(
                """[{"name":"原始.txt","mime":"text/plain","content":"含敏感原文","byteLength":15}]"""
            ))
            dispatch("saveConversation", JSONArray().put(video))
            dispatch("saveConversation", JSONArray().put(other))
            dispatch("saveConversation", JSONArray().put(generalRecord("普通提问")))
            awaitIndex(20, listOf("old-answer", "a1"))
            val recent = JSONArray(evaluateCore("""__bsStorage.readGeneralMessages('{"recent":20}')"""))
            assertFalse(recent.toString().contains("含敏感原文"))
            val videoId = recent.getJSONObject(1).getString("id")
            val otherId = recent.getJSONObject(6).getString("id")
            replies.addLast(historyToolCall("conversation_read", """{"msgId":"$videoId","around":0}"""))
            replies.addLast(sse("读取完毕") + CHAT_DONE)
            next(generalQuestion("recall-video", "之前说过的 OrbitCache 是什么？"), "done")
            assertTrue(requests.first().contains(videoId) && requests.first().contains("环形缓存"))
            assertFalse(requests.last().contains("本视频私有提问"))
            assertTrue(requests.last().contains("OrbitCache 采用环形缓存"))

            replies.addLast(historyToolCall("conversation_search", """{"query":"Tokio"}"""))
            replies.addLast(historyToolCall("conversation_read", """{"msgId":"old-answer","around":0}"""))
            replies.addLast(sse("已核对") + CHAT_DONE)
            val messages = video.getJSONArray("messages").put(JSONObject().put("role", "user")
                .put("content", "之前说过的 Tokio 调度器、RainVault 和 OrbitCache 是什么？"))
            next(chat().put("messages", messages), "done")
            assertEquals(5, requests.size)
            assertTrue(requests[2].contains("old-answer") && requests[2].contains("任务窃取策略"))
            assertTrue(requests[2].contains(otherId) && requests[2].contains("冷备份"))
            assertFalse(requests[2].contains("[$videoId"))
            assertTrue(requests[3].contains("[old-answer |"))
            assertTrue(requests.last().contains("Tokio 调度器采用任务窃取策略"))
            assertFalse(requests.last().contains("旧段问题标记"))
            assertFalse(requests.last().contains("含敏感原文"))
        }
    }

    @Test
    fun frequentTermSearchReturnsEarliestHitAndReadsOnlyRequestedText() {
        val requests = CopyOnWriteArrayList<String>()
        val replies = ArrayDeque(listOf(
            historyToolCall("conversation_search", """{"query":"caption","limit":1}"""),
            historyToolCall("conversation_read", """{"msgId":"archived","around":0}"""),
            sse("已核对") + CHAT_DONE
        ))
        val provider = client { chain ->
            val request = chain.request()
            requests.add(Buffer().also { request.body!!.writeTo(it) }.readUtf8())
            request.reply(200, replies.removeFirst().toByteArray(), "Content-Type", "text/event-stream")
        }.build()
        exercise(provider) {
            dispatch("saveConversation", JSONArray().put(frequentTermRecord()))
            awaitIndex(257, listOf("archived", "note-255"))
            next(generalQuestion("retrieve", "查找最相关的历史记录并核对原文"), "done")
            assertEquals(3, requests.size)
            assertFalse(requests.first().contains("QX4729"))
            assertTrue(requests[1].contains("[archived |"))
            assertFalse(requests[1].contains("QX4729"))
            assertTrue(requests.last().contains("原稿校验码 QX4729"))
            assertFalse(requests.last().contains("近期备忘"))
        }
    }

    @Test
    fun generalSegmentsCompactAndRecall() {
        val firstReply = "遥测校验码 QX4729。" + distinctReply(4_200)
        val server = CompactionServer(firstAnswer = firstReply)
        exercise(server.client) {
            val key = GENERAL_CHAT_CONTEXT_KEY
            val id = GENERAL_MAIN_STREAM_ID
            val original = "轨道参数".repeat(2_650)
            val record = generalRecord(original)
            dispatch("saveConversation", JSONArray().put(record))
            next(generalQuestion("probe-1", "继续分析"), "done")
            assertTrue(server.requests.single().contains(original))
            assertFalse(server.requests.single().contains("旧段问题标记"))
            server.summaryRequested.await()
            awaitSegmentIndex("seg-b", 10, listOf("old-answer", "q1", "probe-1"))
            assertTrue(server.summaries.single().contains(original))
            assertFalse(server.summaries.single().contains("旧段问题标记"))
            val saved = JSONObject(dispatch("loadConversation", JSONArray().put(id).put(key))).getJSONArray("messages")
            assertEquals(original, saved.getJSONObject(2).getString("content"))
            assertEquals("seg-b", saved.getJSONObject(9).getString("segmentId"))
            val active = JSONObject(evaluateCore("__bsStorage.readGeneralSegment('seg-b')"))
            assertEquals(10, active.getInt("messageCount"))
            assertEquals(8, active.getJSONArray("messages").length())
            assertEquals("q1", active.getJSONArray("messages").getJSONObject(0).getString("id"))
            val hits = JSONArray(evaluateCore("__bsStorage.readGeneralMessages(JSON.stringify({ids:['old-answer']}))"))
            assertEquals(1, hits.length())
            assertEquals("Tokio 调度器采用任务窃取策略", hits.getJSONObject(0).getJSONObject("message").getString("content"))
            next(generalQuestion("probe-2", "之前说过的 Tokio 调度器是什么？"), "done")
            val followup = server.requests.last()
            assertEquals(2, server.requests.size)
            assertEquals(1, server.summaries.size)
            assertTrue(followup.contains("归档结论：轨道周期九十分钟"))
            assertFalse(followup.contains(original))
            assertTrue(followup.contains("遥测校验码 QX4729"))
            assertTrue(followup.contains("old-answer") && followup.contains("任务窃取策略"))
            assertFalse(followup.contains("旧段问题标记"))
        }
    }

    @Test
    fun overflowCompactsHistoryAndRetriesOnce() {
        val server = CompactionServer(rejectFirst = true)
        exercise(server.client) {
            val original = "轨道参数".repeat(500)
            val record = compactionRecord(KEY, original)
            dispatch("saveConversation", JSONArray().put(record))
            val messages = record.getJSONArray("messages").put(JSONObject().put("role", "user").put("content", "最新问题"))
            next(chat().put("messages", messages), "done")
            assertEquals(2, server.requests.size)
            assertTrue(server.requests.first().contains(original))
            assertTrue(server.summaries.single().contains(original))
            assertFalse(server.requests.last().contains(original))
            assertTrue(server.requests.last().contains("归档结论：轨道周期九十分钟"))
            assertTrue(server.requests.last().contains("最新问题"))
            val saved = JSONObject(dispatch("loadConversation", JSONArray().put("conv-1")))
            assertEquals(8, saved.getJSONArray("messages").length())
            assertTrue(saved.has("summaryAnchor"))
        }
    }

    @Test
    fun deepOverviewUsesChatThinkingAndPersistsAsCurrentOverview() {
        val replies = ArrayDeque(listOf("快速总结", "深入总结"))
        val bodies = CopyOnWriteArrayList<JSONObject>()
        val client = client { chain ->
            val request = chain.request()
            val buffer = Buffer()
            request.body?.writeTo(buffer)
            bodies.add(JSONObject(buffer.readUtf8()))
            val data = sse("""{"summary":"${replies.removeFirst()}"}""") + CHAT_DONE
            request.reply(200, data.toByteArray(), "Content-Type", "text/event-stream")
        }.build()
        exercise(client) {
            val provider = JSONObject("""
                {"id":"ds","name":"DeepSeek","presetId":"deepseek","baseUrl":"https://service.test/v1",
                 "protocol":"openai","models":["deepseek-v4-pro"],"apiKey":"fixture"}
            """.trimIndent())
            dispatch("saveProviders", JSONArray().put("ai").put(JSONArray().put(provider)))
            dispatch(
                "saveSettings",
                JSONArray().put(
                    JSONObject()
                        .put("defaultModel", "ds")
                        .put("defaultAiModel", "deepseek-v4-pro")
                        .put("chatThinkingLevel", "low")
                        .put("enableCostGuard", false)
                )
            )
            next(JSONObject().put("clipKey", KEY).put("kind", "overview").put("requestId", "ov-fast"), "overview-ready")
            assertEquals("disabled", bodies[0].optJSONObject("thinking")?.optString("type"))
            next(
                JSONObject().put("clipKey", KEY).put("kind", "overview").put("requestId", "ov-deep").put("deep", true),
                "overview-ready"
            )
            assertEquals("high", bodies[1].optString("reasoning_effort"))
            val snapshot = JSONObject(open(VIDEO_ID).json).getJSONObject("snapshot")
            assertEquals("深入总结", snapshot.getJSONObject("overview").getString("summary"))
        }
    }

    @Test
    fun completedOverviewSurvivesNavigationAndChatFinishesWithoutAView() {
        val responses = ArrayDeque(listOf(
            """{"summary":"摘要","chapters":[{"timestampSeconds":1,"title":"章节","summary":"内容\n\n> [0:10] 原话"}]}""",
            "回答"
        ))
        val client = client { chain ->
            val request = chain.request()
            check(request.method == "POST" && request.header("Cookie") == null)
            val data = sse(responses.removeFirst()) + CHAT_DONE
            request.reply(200, data.toByteArray(), "Content-Type", "text/event-stream")
        }.build()
        exercise(client) {
            next(JSONObject().put("clipKey", KEY).put("kind", "overview").put("requestId", "ov"), "overview-ready")
            next(chat(), "done")
            open("cheese:ss3")
            assertEquals("[]", dispatch("listConversations", JSONArray()))
            val snapshot = JSONObject(open(VIDEO_ID).json).getJSONObject("snapshot")
            assertEquals("摘要", snapshot.getJSONObject("overview").getString("summary"))
            assertEquals("conv-1", snapshot.getString("conversationId"))
            val messages = JSONObject(dispatch("loadConversation", JSONArray().put("conv-1"))).getJSONArray("messages")
            assertEquals("回答", messages.getJSONObject(1).getString("content"))
            assertEquals("思考", messages.getJSONObject(1).getString("thinking"))
            dispatch("deleteConversation", JSONArray().put("conv-1"))
            assertEquals("null", dispatch("loadConversation", JSONArray().put("conv-1")))
        }
    }

    @Test
    fun deletingConversationDuringStreamingKeepsLateAnswerOutOfStorageAndCurrentSnapshot() {
        val requested = CompletableDeferred<Unit>()
        val release = CountDownLatch(1)
        val client = client { chain ->
            requested.complete(Unit)
            check(release.await(10, TimeUnit.SECONDS))
            val data = sse("迟到回答") + CHAT_DONE
            chain.request().reply(200, data.toByteArray(), "Content-Type", "text/event-stream")
        }.build()
        exercise(client) {
            dispatch("saveConversation", JSONArray().put(compactionRecord(KEY, "第一次提问")))
            coroutineScope {
                val answer = async { next(chat(), "done") }
                try {
                    requested.await()
                    dispatch("deleteConversation", JSONArray().put("conv-1"))
                } finally {
                    release.countDown()
                }
                answer.await()
            }
            assertEquals("null", dispatch("loadConversation", JSONArray().put("conv-1")))
            assertEquals(null, checkNotNull(state.value?.snapshotModel).conversationId)
            assertEquals("[]", dispatch("listConversations", JSONArray()))
        }
    }

    @Test
    fun stoppingOneGeneralSegmentKeepsItsSiblingLiveAndPreservesBothAnswers() {
        val first = Pipe(8192)
        val second = Pipe(8192)
        val responses = ArrayDeque(listOf(first, second))
        val client = client { responses.removeFirst().chatStream(it.request()) }.eventListener(object : EventListener() {
            override fun canceled(call: Call) {
                if (call.request().url.host == "service.test") first.cancel()
            }
        }).build()
        exercise(client) {
            try {
                val key = GENERAL_CHAT_CONTEXT_KEY
                val a = generalQuestion("chat-a", "甲的问题", "seg-a")
                next(a, "token")
                next(generalQuestion("chat-b", "乙的问题"), "token")
                val active = checkNotNull(subscribe(key).first().snapshotModel).activeTasks
                assertEquals(mapOf("chat-a" to "seg-a", "chat-b" to "seg-b"), active.associate { it.requestId to it.segmentId })
                assertTrue(runCatching {
                    dispatch("startTask", JSONArray().put(generalQuestion("chat-duplicate", "不能重复")))
                }.isFailure)
                dispatch("cancelTask", JSONArray().put(a))
                assertEquals("chat-b", checkNotNull(subscribe(key).first().snapshotModel).activeTasks.single().requestId)
                finishPipe(second, "chat-b")
                val saved = JSONObject(dispatch("loadConversation", JSONArray().put(GENERAL_MAIN_STREAM_ID).put(key)))
                val messages = saved.getJSONArray("messages")
                assertEquals(4, messages.length())
                assertEquals("seg-a", messages.getJSONObject(1).getString("segmentId"))
                assertTrue(messages.getJSONObject(1).getBoolean("stopped"))
                assertEquals("seg-b", messages.getJSONObject(3).getString("segmentId"))
                assertFalse(messages.getJSONObject(3).optBoolean("stopped"))
            } finally {
                first.cancel()
                second.cancel()
            }
        }
    }

    @Test
    fun videoTopicsCanFinishOutOfOrderWithoutOverwritingThePendingQuestion() {
        val first = Pipe(8192)
        val replies = ArrayDeque(listOf(
            Interceptor { first.chatStream(it.request()) },
            Interceptor { it.request().reply(200, (sse("第二个回答") + CHAT_DONE).toByteArray(), "Content-Type", "text/event-stream") }
        ))
        exercise(client { replies.removeFirst().intercept(it) }.build()) {
            try {
                next(chat(), "token")
                val duplicate = chat().put("requestId", "chat-duplicate")
                assertTrue(runCatching { dispatch("startTask", JSONArray().put(duplicate)) }.isFailure)
                next(chat().put("requestId", "chat-2").put("conversationId", "conv-2"), "done")
                assertEquals("chat-1", subscribe(KEY).first().snapshotModel!!.activeTasks.single().requestId)
                val second = JSONObject(dispatch("loadConversation", JSONArray().put("conv-2")))
                assertEquals("第二个回答", second.getJSONArray("messages").getJSONObject(1).getString("content"))
                finishPipe(first, "chat-1")
                val saved = JSONObject(dispatch("loadConversation", JSONArray().put("conv-1")))
                assertEquals("部分回答", saved.getJSONArray("messages").getJSONObject(1).getString("content"))
            } finally {
                first.cancel()
            }
        }
    }

    private suspend fun ReaderHost.finishPipe(pipe: Pipe, requestId: String) = coroutineScope {
        val terminal = async(start = CoroutineStart.UNDISPATCHED) {
            events.first { it.requestId == requestId && (it.type == "failed" || it.payload.optJSONObject("event")?.optString("type") == "done") }
        }
        val end = Buffer().writeUtf8(CHAT_DONE)
        pipe.sink.write(end, end.size)
        pipe.sink.close()
        assertEquals("chat", terminal.await().type)
    }

    @Test
    fun reattachingRestoresPartialTurnAndStoppingCancelsBlockedRead() {
        val pipe = Pipe(4096)
        val cancelled = CompletableDeferred<Unit>()
        val responses = ArrayDeque(listOf(
            Interceptor { pipe.chatStream(it.request()) },
            Interceptor { it.request().reply(200, (sse("新回答") + CHAT_DONE).toByteArray(), "Content-Type", "text/event-stream") }
        ))
        val client = client { responses.removeFirst().intercept(it) }.eventListener(object : EventListener() {
            override fun canceled(call: Call) {
                if (call.request().url.host == "service.test") {
                    cancelled.complete(Unit)
                    pipe.cancel()
                }
            }
        }).build()
        exercise(client) {
            next(chat(), "token")
            val foreground = checkNotNull(state.value)
            val active = JSONObject(subscribe(KEY).first().json).getJSONObject("snapshot")
                .getJSONArray("activeTasks").getJSONObject(0)
            assertEquals(0, JSONObject(foreground.json).getJSONObject("snapshot").getJSONArray("activeTasks").length())
            assertEquals(1, checkNotNull(subscribe(KEY).first().snapshotModel).activeTasks.size)
            assertEquals("部分回答", active.getString("partialText"))
            assertEquals("思考", active.getString("partialThinking"))
            val elapsed = active.getLong("processElapsedMs")
            assertTrue(elapsed >= 0L)
            assertTrue(runCatching { dispatch("startTask", JSONArray().put(chat())) }.isFailure)
            dispatch("cancelTask", JSONArray().put(chat().put("requestId", "other")))
            assertFalse(cancelled.isCompleted)
            coroutineScope {
                val terminal = async(start = CoroutineStart.UNDISPATCHED) { events.first { it.type == "cancelled" } }
                dispatch("cancelTask", JSONArray().put(chat()))
                cancelled.await()
                assertEquals(KEY, terminal.await().clipKey)
            }
            val messages = JSONObject(dispatch("loadConversation", JSONArray().put("conv-1"))).getJSONArray("messages")
            assertEquals("部分回答", messages.getJSONObject(1).getString("content"))
            assertEquals(elapsed, messages.getJSONObject(1).getLong("processElapsedMs"))
            assertTrue(messages.getJSONObject(1).getBoolean("stopped"))
            next(chat().put("requestId", "chat-2").put("conversationId", "conv-2"), "done")
            val nextTurn = JSONObject(dispatch("loadConversation", JSONArray().put("conv-2")))
            assertEquals("新回答", nextTurn.getJSONArray("messages").getJSONObject(1).getString("content"))
        }
    }

    @Test
    fun multimodalChatHonorsInlineDefaultThinkingAndPersistsToolTurns() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val database = "generation-mm-${UUID.randomUUID()}.db"
        val capturedAiBodies = CopyOnWriteArrayList<JSONObject>()
        val capturedSearchBodies = CopyOnWriteArrayList<JSONObject>()
        val aiResponses = ArrayDeque(
            listOf(
                sse("全局高思考回答") + CHAT_DONE,
                "data: {\"choices\":[{\"index\":0,\"delta\":{\"reasoning_content\":\"先联网查证最新文档。\",\"tool_calls\":[{\"index\":0,\"id\":\"call_search_1\",\"type\":\"function\",\"function\":{\"name\":\"web_search\",\"arguments\":\"{\\\"query\\\":\\\"Compose Android 17\\\"}\"}}]}}]}\n\n" +
                    "data: {\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"tool_calls\"}]}\n\n" +
                    "data: [DONE]\n\n",
                "data: {\"choices\":[{\"index\":0,\"delta\":{\"reasoning_content\":\"结合搜索结果完成汇总。\"}}]}\n\n" +
                    "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"已核实 Android 17 与附件要点。\"}}]}\n\n" +
                    CHAT_DONE
            )
        )
        val okHttp = PublicVideoServer().client.newBuilder().apply {
            interceptors().add(0) { chain ->
                val request = chain.request()
                when (request.url.host) {
                    "service.test" -> {
                        val buffer = Buffer()
                        request.body?.writeTo(buffer)
                        capturedAiBodies.add(JSONObject(buffer.readUtf8()))
                        val data = aiResponses.removeFirst()
                        request.reply(200, data.toByteArray(), "Content-Type", "text/event-stream")
                    }
                    "search.test" -> {
                        val buffer = Buffer()
                        request.body?.writeTo(buffer)
                        capturedSearchBodies.add(JSONObject(buffer.readUtf8()))
                        val payload = """
                            {"results":[{"title":"Android 17 Release Notes","url":"https://developer.android.com/android-17","content":"Compose and platform updates"}]}
                        """.trimIndent()
                        request.reply(200, payload.toByteArray(), "Content-Type", "application/json")
                    }
                    else -> chain.proceed(request)
                }
            }
        }.build()

        val bmp = Bitmap.createBitmap(24, 24, Bitmap.Config.ARGB_8888)
        Canvas(bmp).drawColor(Color.rgb(20, 96, 180))
        val imageAttachment = try {
            ImageWebpCompressor.compressBitmap(bmp, name = "frame.webp").getOrThrow()
        } finally {
            bmp.recycle()
        }
        val rawBase64 = imageAttachment.dataUrl.substringAfter("base64,", "")
        assertTrue(rawBase64.isNotEmpty())

        val host = ReaderHost(context, NativeStorage(context, database), NativeHttp(okHttp))
        try {
            val aiProvider = JSONObject(
                """
                {"id":"mock","name":"Mock","presetId":"custom","baseUrl":"https://service.test/v1",
                 "protocol":"openai","models":["o3"],"apiKey":"fixture"}
                """.trimIndent()
            )
            val searchProvider = JSONObject(
                """
                {"id":"tavily-mock","name":"Tavily Mock","presetId":"tavily","type":"tavily",
                 "baseUrl":"https://search.test","enabled":true,"apiKey":"search-key"}
                """.trimIndent()
            )
            host.dispatch("saveProviders", JSONArray().put("ai").put(JSONArray().put(aiProvider)))
            host.dispatch("saveProviders", JSONArray().put("search").put(JSONArray().put(searchProvider)))
            host.dispatch(
                "saveSettings",
                JSONArray().put(
                    JSONObject()
                        .put("defaultModel", "mock")
                        .put("defaultAiModel", "o3")
                        .put("chatThinkingLevel", "high")
                        .put("webSearchEnabled", true)
                        .put("activeSearchProviderId", "tavily-mock")
                        .put("enableCostGuard", false)
                )
            )
            host.open(VIDEO_ID)

            withTimeout(20_000) {
                // 1. Baseline: no inline thinkingLevel inherits chatThinkingLevel="high"
                val baselineTask = JSONObject()
                    .put("clipKey", KEY)
                    .put("kind", "chat")
                    .put("requestId", "chat-global-high")
                    .put("conversationId", "conv-global-high")
                    .put("messages", JSONArray("""[{"role":"user","content":"基线问题"}]"""))
                host.next(baselineTask, "done")
                assertEquals(1, capturedAiBodies.size)
                assertEquals("high", capturedAiBodies[0].optString("reasoning_effort"))

                // 2. Multimodal chat with explicit inline thinkingLevel="default" + web_search tool turn
                val observedChatEventTypes = CopyOnWriteArrayList<String>()
                var sawToolCallQuery = ""
                var sawToolResultUrl = ""
                var sawToolTurnCount = 0
                val doneDeferred = CompletableDeferred<Unit>()
                val collector = launch(start = CoroutineStart.UNDISPATCHED) {
                    host.events.collect { ev ->
                        if (ev.requestId != "chat-mm-1") return@collect
                        if (ev.type == "failed") {
                            doneDeferred.completeExceptionally(AssertionError("Chat failed: ${ev.json}"))
                            return@collect
                        }
                        if (ev.type == "chat") {
                            val inner = JSONObject(ev.json).getJSONObject("event")
                            val innerType = inner.getString("type")
                            observedChatEventTypes.add(innerType)
                            when (innerType) {
                                "tool-call" -> sawToolCallQuery = inner.optJSONObject("args")?.optString("query").orEmpty()
                                "tool-result" -> {
                                    val sources = inner.optJSONArray("sources")
                                    if (sources != null && sources.length() > 0) {
                                        sawToolResultUrl = sources.getJSONObject(0).optString("url")
                                    }
                                }
                                "tool-turn" -> sawToolTurnCount = inner.optJSONArray("messages")?.length() ?: 0
                                "done" -> doneDeferred.complete(Unit)
                            }
                        }
                    }
                }
                val textAttachment = ChatTextAttachment(
                    id = "att-1",
                    name = "spec.md",
                    mime = "text/markdown",
                    sizeBytes = "Android 17 checklist item".toByteArray(Charsets.UTF_8).size.toLong(),
                    text = "Android 17 checklist item"
                )
                val multimodalUserMsg = ChatMessageRecord(
                    id = "u-mm-1",
                    role = "user",
                    content = "结合截图与附件联网核实 Android 17 细节",
                    userInput = "结合截图与附件联网核实 Android 17 细节",
                    images = listOf(imageAttachment),
                    attachments = listOf(textAttachment)
                ).toJson()
                val multimodalTask = JSONObject()
                    .put("clipKey", KEY)
                    .put("kind", "chat")
                    .put("requestId", "chat-mm-1")
                    .put("conversationId", "conv-multimodal")
                    .put("thinkingLevel", "default")
                    .put("messages", JSONArray().put(multimodalUserMsg))

                host.dispatch("startTask", JSONArray().put(multimodalTask))
                doneDeferred.await()
                collector.cancel()

                // Verify outbound wire payloads
                assertEquals(3, capturedAiBodies.size)
                val firstTurnBody = capturedAiBodies[1]
                assertFalse(
                    "Explicit inline thinkingLevel='default' must override chatThinkingLevel 'high' and omit reasoning_effort: $firstTurnBody",
                    firstTurnBody.has("reasoning_effort")
                )
                val outboundMessages = firstTurnBody.getJSONArray("messages")
                val outboundUser = (outboundMessages.length() - 1 downTo 0)
                    .map { outboundMessages.getJSONObject(it) }
                    .first { it.optString("role") == "user" }
                val contentParts = outboundUser.getJSONArray("content")
                val imagePart = (0 until contentParts.length())
                    .map { contentParts.getJSONObject(it) }
                    .firstOrNull { it.optString("type") == "image_url" }
                assertNotNull("Outbound request must include image_url part: $outboundUser", imagePart)
                val imageUrl = imagePart!!.getJSONObject("image_url").getString("url")
                assertEquals("data:image/webp;base64,$rawBase64", imageUrl)
                val textPayload = (0 until contentParts.length())
                    .map { contentParts.getJSONObject(it) }
                    .filter { it.optString("type") == "text" }
                    .joinToString("\n") { it.optString("text") }
                assertTrue("Outbound request must include text attachment content", textPayload.contains("Android 17 checklist item"))
                assertTrue("Outbound request must include text attachment name", textPayload.contains("spec.md"))

                assertEquals(1, capturedSearchBodies.size)
                assertEquals("Compose Android 17", capturedSearchBodies[0].optString("query"))

                // Verify tool-call / tool-result / tool-turn events streamed through ReaderHost
                assertTrue("Expected tool-call event, saw $observedChatEventTypes", "tool-call" in observedChatEventTypes)
                assertTrue("Expected tool-result event, saw $observedChatEventTypes", "tool-result" in observedChatEventTypes)
                assertTrue("Expected tool-turn event, saw $observedChatEventTypes", "tool-turn" in observedChatEventTypes)
                assertEquals("Compose Android 17", sawToolCallQuery)
                assertEquals("https://developer.android.com/android-17", sawToolResultUrl)
                assertTrue("Expected tool-turn messages >= 2, got $sawToolTurnCount", sawToolTurnCount >= 2)

                // Verify persistence & projection when reloading conversation from storage
                val reloadedRaw = host.dispatch("loadConversation", JSONArray().put("conv-multimodal"))
                val reloadedRecord = ChatConversationRecord.fromJson(JSONObject(reloadedRaw))
                val displayed = ChatMessageRecord.buildDisplayMessages(reloadedRecord.messages)
                assertEquals(2, displayed.size)
                assertEquals(1, displayed[0].images.size)
                assertEquals("spec.md", displayed[0].attachments.single().name)
                assertEquals("已核实 Android 17 与附件要点。", displayed[1].content)
                assertEquals(1, displayed[1].toolSteps.size)
                assertEquals("Compose Android 17", displayed[1].toolSteps[0].query)
                assertEquals("https://developer.android.com/android-17", displayed[1].toolSteps[0].sources.single().url)
            }
        } finally {
            host.close()
            context.deleteDatabase(database)
        }
    }
}
