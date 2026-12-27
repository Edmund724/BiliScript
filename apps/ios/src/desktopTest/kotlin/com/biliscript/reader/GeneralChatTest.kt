package com.biliscript.reader

import com.biliscript.mobile.chat.ChatFrame
import com.biliscript.mobile.chat.ChatQuoteAttachment
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import java.util.concurrent.Executors
import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class GeneralChatTest {
    private val requests = mutableListOf<JsonObject>()
    private val saved = mutableMapOf<String, String>()
    private val archive = object : GeneralChatArchive {
        override fun chatAssetKeys() = JsonArray(saved.keys.map(::JsonPrimitive)).toString()
        override fun readChatAsset(key: String) = saved[key]
        override fun writeChatAssets(rows: String): Boolean {
            Json.parseToJsonElement(rows).jsonArray.forEach { item ->
                val row = item.jsonObject
                saved[row.string("key")] = row.string("json")
            }
            return true
        }
        override fun removeChatAssets(keys: String): Boolean {
            Json.parseToJsonElement(keys).jsonArray.forEach { saved.remove(it.jsonPrimitive.content) }
            return true
        }
    }
    private fun respond(url: String, body: ByteArray?): String {
        check(url == "https://service.test/v1/chat/completions") { "普通提问不应预取视频内容" }
        requests += checkNotNull(body).decodeToString().asObject()
        return """
            data: {"choices":[{"index":0,"delta":{"content":"普通回答"},"finish_reason":"stop"}]}

            data: [DONE]
        """.trimIndent() + "\n\n"
    }

    private suspend fun withEngine(source: Replay, block: suspend (CoreReader) -> Unit) {
        Executors.newSingleThreadExecutor().asCoroutineDispatcher().use { dispatcher ->
            val reader = CoreReader(dispatcher, source, ::installPlatform, archive)
            try {
                block(reader)
            } finally {
                reader.close()
            }
        }
    }

    @Test fun startWithoutOpeningVideoUsesOnlyTheGeneralContext() = runBlocking {
        val source = Replay(::asset, ::respond) { yield() }
        withEngine(source) { reader ->
            val frames = mutableListOf<ChatFrame>()
            assertTrue(reader.askGeneral("conversation-1", "你好", emptyList()) { frames.add(it) })
            assertEquals("普通回答", frames.joinToString("") { it.data })
            assertTrue(frames.all { it.conversationId == "conversation-1" })
            val request = requests.single()
            val system = request.getValue("messages").jsonArray.first().jsonObject.string("content")
            assertTrue(system.contains("通用 AI 对话模式"))
            assertFalse(system.contains("暂无字幕"))
            assertFalse(system.contains("中文第1段"))
            val tools = request.getValue("tools").jsonArray.map { it.jsonObject.getValue("function").jsonObject.string("name") }
            assertTrue("get_bilibili_video_info" in tools && "query_bilibili_personal_library" in tools)
            assertFalse(tools.any { it in setOf("read_transcript_range", "fetch_danmaku_summary", "fetch_hot_comments") })
            assertTrue(source.idle)
        }
    }

    @Test fun workerKeepsGeneralHistorySeparateAcrossRuntimesAndDeletesByConversation() = runBlocking {
        val turns = listOf(
            Turn("为什么", 0.0, "第一条回复", thinking = "分析", processElapsedMs = 90),
            Turn("解释一下", 0.0, "唯一片段", stopped = true,
                quote = ChatQuoteAttachment("第一条回复", sourceRole = "assistant"))
        )
        withEngine(Replay(::asset, ::respond) { yield() }) { reader ->
            assertTrue(reader.generalConversations().isEmpty())
            assertNull(reader.loadGeneral("not-created"))
            assertTrue(saved.isEmpty())
            reader.saveGeneral("a", turns)
            reader.saveGeneral("b", listOf(Turn("另一条", 0.0, "单独保留")))
            assertEquals(2, saved.size)
            val row = saved.values.map { it.asObject() }.single { it.string("id") == "a" }
            assertEquals("general", row.string("contextKey"))
            assertEquals(JsonNull, row["contextRef"])
            assertFalse(row.getValue("isVideoContext").jsonPrimitive.boolean)
            assertFalse(row.getValue("messages").jsonArray.any { "at" in it.jsonObject })
            assertFalse(row.toString().contains("fixture"))
        }
        withEngine(Replay(::asset, ::respond) { yield() }) { reader ->
            val match = reader.generalConversations("唯一片段").single()
            assertEquals("a", match.id)
            assertTrue(match.excerpt.contains("唯一片段"))
            assertEquals("为什么", match.title)
            assertEquals(4, match.messageCount)
            assertEquals(turns, reader.loadGeneral("a"))
            reader.saveGeneral("a", turns.take(1))
            assertEquals(turns.take(1), reader.loadGeneral("a"))
            assertTrue(reader.generalConversations("唯一片段").isEmpty())
            reader.deleteGeneral("a")
            assertNull(reader.loadGeneral("a"))
            assertEquals("b", reader.generalConversations().single().id)
            assertEquals(1, saved.size)
            assertTrue(requests.isEmpty())
        }
    }

    @Test fun costConsentCannotSurviveAccountSwitchStopOrDenial() = runBlocking {
        withTimeout(45_000) {
            val source = Replay(::asset, ::respond) { yield() }
            val original = ChatModel("https://service.test/v1", "fixture-model", "fixture", true)
            source.model = original
            withEngine(source) { reader ->
                val question = "书".repeat(950_000)
                suspend fun prompt() = reader.costPrompt.filterNotNull().first()
                fun request() = async { reader.askGeneral("ordinary", question, emptyList()) {} }
                val declined = request()
                prompt().decision.complete(false)
                assertFalse(declined.await())
                val stale = request()
                val pending = prompt()
                source.model = ChatModel(original.baseUrl, original.name, "other", true)
                pending.decision.complete(true)
                assertFalse(stale.await())
                source.model = original
                val cancelled = request()
                prompt()
                reader.stop()
                assertFalse(cancelled.await())
                assertNull(reader.costPrompt.value)
                assertTrue(requests.isEmpty())
                assertTrue(saved.isEmpty())
                val approved = request()
                prompt().decision.complete(true)
                assertTrue(approved.await())
                assertEquals(1, requests.size)
                assertTrue(source.idle)
            }
        }
    }
}
