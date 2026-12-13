package com.biliscript.android

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.util.UUID
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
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

@RunWith(AndroidJUnit4::class)
class ReaderGenerationsTest {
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
    fun completedOverviewAndDraftSurviveNavigationAndChatFinishesWithoutAView() {
        val responses = ArrayDeque(listOf(
            """{"summary":"摘要","chapters":[{"timestampSeconds":1,"title":"章节","summary":"内容"}],"keyQuotes":[{"timestampSeconds":10,"quote":"金句"}]}""",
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
            dispatch("saveNoteDraft", JSONArray().put(KEY).put("笔记"))
            next(chat(), "done")
            open("cheese:ss3")
            assertEquals("[]", dispatch("listConversations", JSONArray()))
            val snapshot = JSONObject(open(VIDEO_ID).json).getJSONObject("snapshot")
            assertEquals("摘要", snapshot.getJSONObject("overview").getString("summary"))
            assertEquals("笔记", snapshot.getString("noteDraft"))
            assertEquals("conv-1", snapshot.getString("conversationId"))
            val messages = JSONObject(dispatch("loadConversation", JSONArray().put("conv-1"))).getJSONArray("messages")
            assertEquals("回答", messages.getJSONObject(1).getString("content"))
            assertEquals("思考", messages.getJSONObject(1).getString("thinking"))
            dispatch("deleteConversation", JSONArray().put("conv-1"))
            assertEquals("null", dispatch("loadConversation", JSONArray().put("conv-1")))
        }
    }

    @Test
    fun reattachingRestoresPartialTurnAndStoppingCancelsBlockedRead() {
        val pipe = Pipe(4096)
        val cancelled = CompletableDeferred<Unit>()
        val client = client { chain ->
            pipe.chatStream(chain.request())
        }.eventListener(object : EventListener() {
            override fun canceled(call: Call) {
                if (call.request().url.host == "service.test") {
                    cancelled.complete(Unit)
                    pipe.cancel()
                }
            }
        }).build()
        exercise(client) {
            next(chat(), "token")
            val active = JSONObject(subscribe(KEY).first().json).getJSONObject("snapshot")
                .getJSONArray("activeTasks").getJSONObject(0)
            assertEquals("部分回答", active.getString("partialText"))
            assertEquals("思考", active.getString("partialThinking"))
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
            assertTrue(messages.getJSONObject(1).getBoolean("stopped"))
        }
    }
}
