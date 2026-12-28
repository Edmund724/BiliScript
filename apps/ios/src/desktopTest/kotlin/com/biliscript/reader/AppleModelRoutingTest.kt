@file:OptIn(ExperimentalUnsignedTypes::class)

package com.biliscript.reader

import com.dokar.quickjs.QuickJs
import com.dokar.quickjs.binding.asyncFunction
import com.dokar.quickjs.binding.function
import java.util.concurrent.Executors
import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class AppleModelRoutingTest {
    private fun service(protocol: String, endpoint: String = "https://provider.test", preset: String = "custom") =
        ChatModel(endpoint, "my-model", "local-only", true, "account", "测试", preset, protocol,
            listOf("my-model", "备用"), true, true)

    // 在原生网络出口接收真实 worker 的请求。仅替换外部服务返回的字节。
    private class Network(
        override val model: ChatModel, val replies: ArrayDeque<String>,
        val operation: ModelRequest, val approvedListUrl: String?
    ) : ReaderSource {
        override val link: String? = null
        override val idle get() = data.isEmpty()
        override fun loadSource() = asset("biliscript-core.js")
        private val data = mutableMapOf<String, ByteArray?>()
        val urls = mutableListOf<String>()
        val sent = mutableListOf<Map<String, String>>()

        override fun bind(js: QuickJs, generationModel: () -> ChatModel) {
            js.function("__httpReserve") { urls.size.toString() }
            js.asyncFunction("__httpOpen") { args ->
                val options = (args[1] as String).asObject()
                check(!options.toString().contains(model.apiKey))
                val body = (args[2] as? UByteArray)?.asByteArray()?.decodeToString().orEmpty()
                check(!body.contains(model.apiKey))
                val url = options.string("url")
                val headers = generationModel().requestHeaders(
                    operation, url, options.string("method"), options.getValue("headers").jsonObject, approvedListUrl
                )
                urls.add(url)
                sent.add(headers)
                data[args[0] as String] = replies.removeFirst().encodeToByteArray()
                buildJsonObject {
                    put("url", url)
                    put("status", 200)
                    putJsonObject("headers") { put("content-type", "application/json") }
                }.toString()
            }
            js.asyncFunction("__httpRead") { args ->
                val id = args[0] as String
                data[id]?.asUByteArray().also { data[id] = null }
            }
            js.function("__httpCancel") { args -> data.remove(args[0] as String); Unit }
        }
    }

    private suspend fun exercise(
        model: ChatModel, reply: String, nextPage: String? = null, list: Boolean = false,
        approved: String? = null, expected: List<String> = emptyList()
    ): Network {
        val network = Network(model, ArrayDeque(listOfNotNull(reply, nextPage)),
            if (list) ModelRequest.LIST else ModelRequest.GENERATE, approved)
        Executors.newSingleThreadExecutor().asCoroutineDispatcher().use { thread ->
            val reader = CoreReader(thread, network, ::installPlatform)
            try {
                assertEquals(expected, reader.probe(list))
                assertTrue(network.idle)
                assertTrue(network.replies.isEmpty())
                return network
            } finally {
                reader.close()
            }
        }
    }

    @Test fun openAiAndResponsesUseSeparatePathsAndOnlyTheSelectedCredential() = runBlocking {
        val chat = exercise(service("openai"), """{"choices":[{"message":{"role":"assistant","content":"ok"}}]}""")
        assertEquals("https://provider.test/chat/completions", chat.urls.single())
        assertEquals("Bearer local-only", chat.sent.single()["Authorization"])
        val responses = exercise(service("openai-responses"), """{"status":"incomplete","output":[]}""")
        assertEquals("https://provider.test/responses", responses.urls.single())
        assertEquals("Bearer local-only", responses.sent.single()["Authorization"])
    }

    @Test fun anthropicMessagesAreBoundToTheSelectedEndpointAndApiVersion() = runBlocking {
        val call = exercise(service("anthropic"), """{"role":"assistant","type":"message","content":[]}""")
        assertEquals("https://provider.test/v1/messages", call.urls.single())
        assertEquals("local-only", call.sent.single()["x-api-key"])
        assertEquals("2023-06-01", call.sent.single()["anthropic-version"])
        assertNull(call.sent.single()["Authorization"])
    }

    @Test fun alternatePresetModelDirectoryRequiresExplicitSingleRequestConsent() = runBlocking {
        val model = service("anthropic", "https://api.deepseek.com/anthropic", "deepseek")
        val reply = """{"data":[{"id":"chat"}]}"""
        val endpoint = "https://api.deepseek.com/v1/models"
        assertTrue(runCatching { exercise(model, reply, list = true, expected = listOf("chat")) }.isFailure)
        val listed = exercise(model, reply, list = true, approved = endpoint, expected = listOf("chat"))
        assertEquals(endpoint, listed.urls.single())
        assertEquals("Bearer local-only", listed.sent.single()["Authorization"])
    }

    @Test fun geminiProbeAndModelPaginationPreserveUrlAndCredentialScope() = runBlocking {
        val model = service("gemini", "https://provider.test/v1beta")
        val call = exercise(model, """{"candidates":[{"finishReason":"MAX_TOKENS"}]}""")
        assertEquals("https://provider.test/v1beta/models/my-model:generateContent", call.urls.single())
        assertEquals("local-only", call.sent.single()["x-goog-api-key"])
        assertNull(call.sent.single()["Authorization"])
        val pages = exercise(
            model, """{"models":[{"name":"models/a"}],"nextPageToken":"a+/b="}""",
            """{"models":[{"name":"models/b"}]}""", list = true, expected = listOf("a", "b")
        )
        assertEquals(listOf(model.modelsUrl, model.modelsUrl + "?pageToken=a%2B%2Fb%3D"), pages.urls)
        assertTrue(pages.sent.all { it["x-goog-api-key"] == "local-only" })
    }

    @Test fun mismatchedSuccessBodiesAreRejectedByTheProtocolOfTheDraft() = runBlocking {
        val model = service("anthropic")
        assertTrue(runCatching { exercise(model, "<html></html>") }.isFailure)
        assertTrue(runCatching { exercise(model, """{"error":"invalid"}""") }.isFailure)
        assertTrue(runCatching { exercise(model, """{"choices":[{"message":{"role":"assistant","content":"ok"}}]}""") }.isFailure)
    }

    private suspend fun streamedAnswer(protocol: String, expectedPath: String, vararg data: String) {
        val model = service(protocol)
        val paths = mutableListOf<String>()
        val feed = data.joinToString("") { "data: $it\n\n" }
        val replay = Replay(::asset, fixture = { url, body ->
            if (url.startsWith(model.baseUrl)) {
                paths += url.removePrefix(model.baseUrl)
                check(!checkNotNull(body).decodeToString().contains(model.apiKey))
                feed
            } else null
        }) { yield() }
        replay.model = model
        Executors.newSingleThreadExecutor().asCoroutineDispatcher().use { thread ->
            val reader = CoreReader(thread, replay, ::installPlatform)
            try {
                val track = reader.open().tracks.first()
                val text = StringBuilder()
                assertTrue(reader.ask(Turn("说明本段"), track, 0) {
                    if (it.eventType == "token") text.append(it.data)
                })
                assertEquals("回答📚", text.toString())
                assertEquals(listOf(expectedPath), paths)
                assertTrue(replay.idle)
            } finally {
                reader.close()
            }
        }
    }

    @Test fun streamingUsesTheSelectedProviderOnTheCurrentSubtitleTrack() = runBlocking {
        streamedAnswer("openai", "/chat/completions",
            """{"choices":[{"index":0,"delta":{"content":"回答📚"},"finish_reason":"stop"}]}""", "[DONE]")
        streamedAnswer("openai-responses", "/responses",
            """{"type":"response.output_text.delta","delta":"回答📚"}""",
            """{"type":"response.completed","response":{"status":"completed","output":[]}}""")
        streamedAnswer("anthropic", "/v1/messages",
            """{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"回答📚"}}""",
            """{"type":"message_delta","delta":{"stop_reason":"end_turn"}}""",
            """{"type":"message_stop"}""")
        streamedAnswer("gemini", "/v1beta/models/my-model:streamGenerateContent?alt=sse",
            """{"candidates":[{"content":{"parts":[{"text":"回答📚"}]},"finishReason":"STOP"}]}""")
    }

    @Test fun staleTaskCredentialsCookiesHeaderInjectionAndExtraUrlsAreRejected() {
        val service = service("gemini")
        val supplied = buildJsonObject {
            put("x-goog-api-key", service.credentialRef)
            put("cOoKiE", "foreign")
            put("Cookie2", "foreign")
            put("Host", "foreign.test")
            put("Authorization", "foreign")
            put("X-Api-Key", "foreign")
            put("Ocp-Apim-Subscription-Key", "foreign")
            put("accept", "application/json")
        }
        val url = service.modelsUrl + "/my-model:streamGenerateContent?alt=sse"
        fun send(target: String, model: ChatModel = service) =
            model.requestHeaders(ModelRequest.GENERATE, target, "POST", supplied)
        assertEquals(mapOf("accept" to "application/json", "x-goog-api-key" to "local-only"), send(url))
        assertEquals(mapOf("accept" to "application/json"), supplied.publicRequestHeaders())
        assertThrows(IllegalArgumentException::class.java) { send(url, service("gemini")) }
        assertThrows(IllegalArgumentException::class.java) { send(url.replace("provider.test", "provider.test.evil")) }
        assertThrows(IllegalArgumentException::class.java) { send(url + "&other=1") }
        assertThrows(IllegalArgumentException::class.java) {
            service.requestHeaders(ModelRequest.LIST, service.modelsUrl + "?pageToken=t&extra=1", "GET", supplied)
        }
        assertThrows(IllegalArgumentException::class.java) {
            buildJsonObject { put("accept", "ok\r\nCookie: injected") }.publicRequestHeaders()
        }
    }
}
