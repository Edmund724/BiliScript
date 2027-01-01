package com.biliscript.reader

import androidx.compose.runtime.*
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.theme.ReaderThemeMode
import com.biliscript.mobile.chat.ChatFrame
import com.biliscript.mobile.chat.ChatComposerDraft
import com.biliscript.mobile.chat.ChatFollowUp
import com.biliscript.mobile.chat.ChatImageAttachment
import com.biliscript.mobile.reader.GeneralChatArchive
import java.io.File
import kotlin.io.encoding.Base64
import com.biliscript.mobile.chat.ChatQuoteAttachment
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import java.util.concurrent.Executors
import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

internal class TestChatArchive : GeneralChatArchive {
    val saved = mutableMapOf<String, String>()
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

class GeneralChatTest {
    private val requests = mutableListOf<JsonObject>()
    private val archive = TestChatArchive()
    private val saved get() = archive.saved
    private fun respond(url: String, body: ByteArray?): String {
        check(url == "https://service.test/v1/chat/completions") { "普通提问不应预取视频内容" }
        requests += checkNotNull(body).decodeToString().asObject()
        return """
            data: {"choices":[{"index":0,"delta":{"content":"普通回答"},"finish_reason":"stop"}]}

            data: [DONE]
        """.trimIndent() + "\n\n"
    }

    private suspend fun withEngine(source: ReaderSource, block: suspend (CoreReader) -> Unit) {
        Executors.newSingleThreadExecutor().asCoroutineDispatcher().use { dispatcher ->
            val reader = CoreReader(dispatcher, source, ::installPlatform, archive)
            try {
                block(reader)
            } finally {
                reader.close()
            }
        }
    }

    @Test fun manualCompressionKeepsFullHistoryAndRestoresOnlyTheUneditedPrefix() = runBlocking {
        val source = Replay(::asset) { yield() }
        val initial = TurnHistory(
            Turn("先讨论原文", 0.0, "这是首轮原始内容。".repeat(100)),
            Turn("第二问", 0.0, "第二回答"),
            Turn("最后一问", 0.0, "最后的回应")
        )
        withEngine(source) { reader ->
            reader.saveGeneral("history", initial)
            val chat = GeneralChatState(reader, this, { 0L }, "history", initial)
            var notice = ""
            val menu = chat.compaction { notice = it }
            chat.draft = "另一个草稿"
            assertTrue(menu.available())
            menu.onCompact()
            chat.awaitReply()
            assertNull(chat.error)
            assertTrue(notice.startsWith("对话已压缩"))
            assertEquals(initial, reader.loadGeneral("history"))
            assertFalse(menu.available())
            assertEquals("另一个草稿", chat.draft)
        }
        withEngine(source) { reader ->
            val chat = GeneralChatState(reader, this, { 0L }, "history", checkNotNull(reader.loadGeneral("history")))
            chat.ask("继续")
            chat.awaitReply()
            assertNull(chat.error)
            val compressed = source.messages.toString()
            assertTrue(compressed.contains("离线样本的前序讨论已归档。"))
            assertFalse(compressed.contains("这是首轮原始内容。"))
            assertTrue(compressed.contains("最后的回应"))
            assertEquals(initial.first().answer, chat.turns.first().answer)
            chat.resend(0, "另一个起点")
            chat.awaitReply()
            chat.ask("新问题")
            chat.awaitReply()
            assertNull(chat.error)
            assertFalse(source.messages.toString().contains("离线样本的前序讨论已归档。"))
            assertEquals("另一个起点", reader.loadGeneral("history")?.first()?.question)
        }
    }

    @Test fun costProtectedCompressionCanStopBeforeSendingAndDoesNotLeavePendingWorkerState() = runBlocking {
        withTimeout(30_000) {
            val source = Replay(::asset) { yield() }
            source.model = ChatModel("https://service.test/v1", "fixture-model", "fixture", enableCostGuard = true)
            val turns = TurnHistory(
                Turn("起点", 0.0, "较长的材料".repeat(150)),
                Turn("第二问", 0.0, "回答"),
                Turn("第三问", 0.0, "结尾")
            )
            withEngine(source) { reader ->
                reader.saveGeneral("guard", turns)
                val chat = GeneralChatState(reader, this, { 0L }, "guard", turns)
                val tools = chat.compaction {}
                tools.onCompact()
                val prompt = reader.costPrompt.filterNotNull().first()
                assertTrue(prompt.message.contains("压缩对话"))
                assertTrue(chat.compacting)
                chat.stop()
                chat.awaitReply()
                assertFalse(chat.compacting)
                assertTrue(source.messages.isEmpty())
                assertNull(reader.costPrompt.value)
                assertEquals(turns, reader.loadGeneral("guard"))
                assertTrue(tools.available())
                tools.onCompact()
                reader.costPrompt.filterNotNull().first().decision.complete(true)
                chat.awaitReply()
                assertNull(chat.error)
                assertFalse(tools.available())
                assertTrue(source.idle)
            }
        }
    }

    @Test fun fileAndImageReachTheProviderAndSurviveRetryAndReopening() = runBlocking {
        val source = Replay(::asset, ::respond) { yield() }
        val bytes = File("sample/logo.png").readBytes()
        val url = "data:image/png;base64," + Base64.encode(bytes)
        val image = ChatImageAttachment("img", "图标.png", "image/png", url, bytes.size.toLong())
        val text = "第一段📚\r\n第二段".encodeToByteArray()
        val id = "files"
        withEngine(source) { reader ->
            val file = reader.readTextAttachment("笔记.md", "text/markdown", text, 0)
            assertEquals("第一段📚\n第二段", file.text)
            assertEquals(text.size.toLong(), file.sizeBytes)
            val chat = GeneralChatState(reader, this, { 0L }, id, TurnHistory())
            chat.input = chat.input.copy(attachments = listOf(file), images = listOf(image))
            chat.ask("")
            chat.awaitReply()
            assertNull(chat.error)
            assertFalse(chat.input.hasPayload)
            val user = requests.single().getValue("messages").jsonArray.last().jsonObject.getValue("content").jsonArray
            val prompt = user.single { it.jsonObject.string("type") == "text" }.jsonObject.string("text")
            assertTrue(prompt.contains("请分析我附加的文件或图片。"))
            assertTrue(prompt.contains(file.text))
            val picture = user.single { it.jsonObject.string("type") == "image_url" }.jsonObject
            assertTrue(url == picture.getValue("image_url").jsonObject.string("url"))
            chat.draft = "下一个问题"
            chat.resend(0, "重新分析")
            chat.awaitReply()
            assertEquals("下一个问题", chat.draft)
            assertTrue(requests.last().toString().contains("重新分析"))
            assertEquals(listOf(file), chat.turns.single().attachments)
            assertTrue(chat.turns.single().images.single() == image)
        }
        withEngine(Replay(::asset, ::respond) { yield() }) { reader ->
            val history = checkNotNull(reader.loadGeneral(id))
            assertEquals("重新分析", history.single().question)
            assertTrue(history.single().images.single() == image)
            assertEquals("第一段📚\n第二段", history.single().attachments.single().text)
            assertTrue(reader.askGeneral(id, Turn("补充"), history) {})
            val messages = requests.last().getValue("messages").jsonArray
            assertTrue(messages.toString().contains("第一段📚"))
            reader.deleteGeneral(id)
            assertNull(reader.loadGeneral(id))
        }
    }

    @Test fun rejectedFilesUseCoreValidationBeforeAnyRequest() = runBlocking {
        withEngine(Replay(::asset, ::respond) { yield() }) { reader ->
            val limits = reader.textAttachmentLimits()
            suspend fun reject(bytes: ByteArray, count: Int): String {
                val failure = runCatching { reader.readTextAttachment("稿件.txt", "text/plain", bytes, count) }
                    .exceptionOrNull()
                return (failure as AttachmentRejected).message.orEmpty()
            }
            assertTrue(reject(byteArrayOf(), 0).contains("空文件"))
            assertTrue(reject(byteArrayOf(0xc3.toByte()), 0).contains("UTF-8"))
            assertTrue(reject(byteArrayOf(0, 1), 0).contains("二进制"))
            assertTrue(reject(ByteArray(limits.maxBytes + 1), 0).contains("上限"))
            assertTrue(reject("原文".encodeToByteArray(), limits.maxCount).contains("最多"))
            assertTrue(requests.isEmpty())
            assertTrue(saved.isEmpty())
        }
    }

    @Test fun startWithoutOpeningVideoUsesOnlyTheGeneralContext() = runBlocking {
        val source = Replay(::asset, ::respond) { yield() }
        withEngine(source) { reader ->
            val frames = mutableListOf<ChatFrame>()
            assertTrue(reader.askGeneral("conversation-1", Turn("你好")) { frames.add(it) })
            assertEquals("普通回答", frames.joinToString("") { it.data })
            assertTrue(frames.all { it.conversationId == "conversation-1" })
            val request = requests.single()
            val system = request.getValue("messages").jsonArray.first().jsonObject.string("content")
            assertTrue(system.contains("通用 AI 对话模式"))
            assertFalse(system.contains("暂无字幕"))
            assertFalse(system.contains("中文第1段"))
            val tools = request.getValue("tools").jsonArray.map { it.jsonObject.getValue("function").jsonObject.string("name") }
            assertFalse("web_search" in tools)
            assertTrue("get_bilibili_video_info" in tools && "query_bilibili_personal_library" in tools)
            assertFalse(tools.any { it in setOf("read_transcript_range", "fetch_danmaku_summary", "fetch_hot_comments") })
            assertTrue(source.idle)
        }
    }

    @Test fun generalChatSearchUsesTheConfirmedProviderAndReturnsSourcesToTheConversation() = runBlocking {
        val endpoint = "https://search.test"
        val search = ChatModel(endpoint, "", "", false, "custom-search", "检索", "custom", "tavily",
            emptyList(), true, false)
        val route = SearchSnapshot(listOf(search), enabled = true, activeId = search.providerId, allowPaid = false)
        val sent = mutableListOf<String>()
        val arguments = JsonPrimitive("""{"query":"关键词"}""")
        val stream = """data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"one","type":"function","function":{"name":"web_search","arguments":$arguments}}]},"finish_reason":"tool_calls"}]}""" +
            "\n\ndata: [DONE]\n\n"
        val source = Replay(::asset, fixture = { url, body ->
            sent.add(url)
            when {
                url == "$endpoint/search" -> {
                    check(checkNotNull(body).decodeToString().asObject().string("query") == "关键词")
                    """{"results":[{"title":"搜索资料","content":"有据可查","url":"https://result.test/article"}]}"""
                }
                sent.size == 1 -> {
                    val request = checkNotNull(body).decodeToString().asObject()
                    check(request.getValue("tools").jsonArray.any { it.jsonObject.getValue("function").jsonObject.string("name") == "web_search" })
                    stream
                }
                else -> respond(url, body)
            }
        }) { yield() }
        source.model = SavedModels(listOf(checkNotNull(source.model)), 0, emptyList(), route).current
        withEngine(source) { reader ->
            val conversation = GeneralConversations(reader, this) { 150L }.current
            conversation.ask("查找公开资料")
            conversation.awaitReply()
            assertEquals(listOf("https://service.test/v1/chat/completions", "$endpoint/search",
                "https://service.test/v1/chat/completions"), sent)
            val answer = conversation.turns.single()
            assertEquals("普通回答", answer.answer)
            assertEquals("https://result.test/article", answer.toolSteps.single().sources.single().url)
            assertTrue(requests.single().getValue("messages").toString().contains("有据可查"))
            assertTrue(source.idle)
        }
    }

    @Test fun unicodeReplyFromOneLargeHttpChunkSurvivesRestartAndFollowUp() = runBlocking {
        val pieces = List(1024) { "𠮷📚e\u0301$it " }
        val stream = pieces.joinToString("") { piece ->
            """data: {"choices":[{"index":0,"delta":{"content":"$piece"},"finish_reason":null}]}""" + "\n\n"
        } +
            """data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}""" + "\n\ndata: [DONE]\n\n"
        val source = Replay(::asset, fixture = { url, _ ->
            check(url == "https://service.test/v1/chat/completions")
            stream
        }) { yield() }
        val text = pieces.joinToString("")
        withEngine(source) { reader ->
            val answer = StringBuilder()
            assertTrue(reader.askGeneral("unicode", Turn("读音📚")) { answer.append(it.data) })
            assertEquals(text, answer.toString())
            assertTrue(source.idle)
            reader.saveGeneral("unicode", TurnHistory(Turn("读音📚", 0.0, answer.toString())))
        }
        withEngine(Replay(::asset, ::respond) { yield() }) { reader ->
            val history = checkNotNull(reader.loadGeneral("unicode"))
            assertEquals(text, history.single().answer)
            assertTrue(reader.askGeneral("unicode", Turn("再来一个例子"), history) {})
            val messages = requests.single().getValue("messages").jsonArray.map { it.jsonObject }
            assertEquals(text, messages.single { it.string("role") == "assistant" }.string("content"))
        }
    }

    private suspend fun seedConversations(reader: CoreReader) {
        repeat(21) { index ->
            reader.saveGeneral("chat-$index", TurnHistory(Turn("历史 $index", 0.0, "回复")))
        }
        // 离线写入可能在同一毫秒内完成，构造有明确先后顺序的持久化记录。
        saved.replaceAll { _, raw ->
            val row = raw.asObject()
            val index = row.string("id").substringAfterLast('-').toInt()
            JsonObject(row + ("updatedAt" to JsonPrimitive(1_800_000_000_000L + index))).toString()
        }
    }

    @Test fun nextSavedConversationAppliesTheLocalLimitAndRevokesOnlyPrunedHistory() = runBlocking {
        withEngine(Replay(::asset, ::respond) { yield() }) { reader ->
            seedConversations(reader)
            val sessions = GeneralConversations(reader, this) { 100L }
            sessions.refresh("")
            coroutineContext.job.children.toList().joinAll()
            assertEquals(21, sessions.history.size)
            val device = TaskDevice()
            device.enable()
            device.deliver(TaskTarget(TaskKind.GENERAL_CHAT, "chat-0"))
            val keep = device.deliver(TaskTarget(TaskKind.GENERAL_CHAT, "chat-20"))
            device.inBackground = false
            reader.taskHost = device.host
            reader.chatHistoryLimit = 20
            assertEquals(21, reader.generalConversations().size)
            sessions.current.ask("新问题")
            sessions.current.awaitReply()
            val ids = reader.generalConversations().map { it.id }.toSet()
            assertEquals((2..20).map { "chat-$it" }.toSet() + sessions.current.id, ids)
            assertEquals(ids - sessions.current.id, sessions.history.map { it.id }.toSet())
            assertEquals(setOf(keep), device.notifications.keys)
            reader.chatHistoryLimit = 0
            reader.saveGeneral("again", TurnHistory(Turn("取消限制", 0.0, "回复")))
            assertEquals(21, reader.generalConversations().size)
            assertNull(reader.loadGeneral("chat-0"))
        }
    }

    @Test fun workerKeepsGeneralHistorySeparateAcrossRuntimesAndDeletesByConversation() = runBlocking {
        val turns = TurnHistory(
            Turn("为什么", 0.0, "第一条回复", thinking = "分析", processElapsedMs = 90),
            Turn("解释一下", 0.0, "唯一片段", stopped = true,
                quote = ChatQuoteAttachment("第一条回复", sourceRole = "assistant"))
        )
        withEngine(Replay(::asset, ::respond) { yield() }) { reader ->
            assertTrue(reader.generalConversations().isEmpty())
            assertNull(reader.loadGeneral("not-created"))
            assertTrue(saved.isEmpty())
            reader.saveGeneral("a", turns)
            reader.saveGeneral("b", TurnHistory(Turn("另一条", 0.0, "单独保留")))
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
            reader.saveGeneral("a", TurnHistory(turns.first()))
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
                fun request() = async { reader.askGeneral("ordinary", Turn(question)) {} }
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
                reader.stop("ordinary")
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

    // 第一个 SSE 事件由两次 read 返回。第三次 read 等待放行或 worker 取消 HTTP。
    private class Pause(private val target: Int) {
        val ready = CompletableDeferred<Unit>()
        val resume = CompletableDeferred<Unit>()
        private var reads = 0
        suspend fun read(number: Int) {
            if (number == target && ++reads == 3) {
                ready.complete(Unit)
                resume.await()
            }
        }
    }

    @Test fun aBackgroundAnswerPersistsBeforeNotificationAndLeavesTheQueueForForegroundConfirmation() = runBlocking {
        withTimeout(30_000) {
            val pause = Pause(1)
            withEngine(Replay(::asset, nextFrame = pause::read)) { reader ->
                val device = TaskDevice()
                device.enable()
                reader.taskHost = device.host
                val sessions = GeneralConversations(reader, this) { 10L }
                val chat = sessions.current
                chat.ask("第一问")
                pause.ready.await()
                chat.draft = "等到前台"
                chat.followUps().submit(false)
                chat.draft = "保留草稿"
                device.inBackground = true
                pause.resume.complete(Unit)
                chat.awaitReply()
                assertEquals(chat.turns, reader.loadGeneral(chat.id))
                assertEquals(1, chat.turns.size)
                assertTrue(chat.followUps().items.single().paused)
                assertEquals("保留草稿", chat.draft)
                device.authorizations.removeFirst()(true)
                device.posts.removeFirst()(true)
                assertEquals(1, device.grants.single().ends)
                val token = device.notifications.keys.single()
                assertEquals(true, device.notifications[token])
                device.inBackground = false
                var restored: TaskTarget? = null
                device.host.observeTap { restored = it }
                device.host.handleTap(token)
                device.authorizations.removeFirst()(true)
                assertEquals(TaskTarget(TaskKind.GENERAL_CHAT, chat.id, chat.activeSegmentId), restored)
                chat.followUps().resume()
                chat.awaitReply()
                assertEquals("等到前台", chat.turns.last().question)
                assertEquals("保留草稿", chat.draft)
                assertEquals(listOf(1, 1), device.grants.map { it.ends })
                assertTrue(device.notifications.isEmpty())
            }
        }
    }

    @Test fun anExpiredReplyStopsTheWorkerAndCannotConsumeAnotherDraftInTheBackground() = runBlocking {
        withTimeout(30_000) {
            val pause = Pause(1)
            withEngine(Replay(::asset, nextFrame = pause::read)) { reader ->
                val device = TaskDevice()
                device.enable()
                reader.taskHost = device.host
                val chat = GeneralConversations(reader, this) { 0L }.current
                chat.ask("中断的回答")
                pause.ready.await()
                device.inBackground = true
                device.grants.single().expire()
                chat.awaitReply()
                assertTrue(chat.turns.single().stopped)
                chat.draft = "新的输入"
                chat.ask(chat.draft)
                assertEquals("新的输入", chat.draft)
                assertEquals(1, chat.turns.size)
                assertTrue(device.notifications.isEmpty())
                assertTrue(device.authorizations.isEmpty())
                assertEquals(1, device.grants.single().ends)
                device.inBackground = false
                chat.resend(0)
                chat.awaitReply()
                assertFalse(chat.turns.single().stopped)
                assertEquals("新的输入", chat.draft)
            }
        }
    }

    @Test fun queuedDraftWaitsForCompletionAndKeepsItsOwnQuote() = runBlocking {
        withTimeout(30_000) {
            val pause = Pause(1)
            val source = Replay(::asset, nextFrame = pause::read)
            withEngine(source) { reader ->
                val chat = GeneralConversations(reader, this) { 10L }.current
                chat.ask("第一问")
                pause.ready.await()
                val queue = chat.followUps()
                chat.draft = "下一问"
                chat.quote = ChatQuoteAttachment("引用内容", sourceLabel = "引用")
                queue.submit(false)
                assertFalse(chat.input.hasPayload)
                assertEquals("下一问", queue.items.single().draft.text)
                assertEquals(1, chat.turns.size)
                chat.draft = "未发送的草稿"
                pause.resume.complete(Unit)
                chat.awaitReply()
                assertNull(chat.error)
                assertEquals(listOf("第一问", "下一问"), chat.turns.map { it.question })
                assertEquals("引用内容", chat.turns.last().quote?.text)
                assertEquals("未发送的草稿", chat.draft)
                assertTrue(queue.items.isEmpty())
                assertEquals(chat.turns, reader.loadGeneral(chat.id))
            }
        }
    }

    @Test fun stoppedReplyDoesNotSendQueuedTextAndRestoringAnotherConversationKeepsItPaused() = runBlocking {
        withTimeout(30_000) {
            val pause = Pause(2)
            withEngine(Replay(::asset, nextFrame = pause::read)) { reader ->
                val sessions = GeneralConversations(reader, this) { 10L }
                val chat = sessions.current
                chat.ask("先建立历史")
                chat.awaitReply()
                chat.ask("停止这一步")
                pause.ready.await()
                chat.draft = "等待我确认"
                chat.followUps().submit(false)
                chat.stop()
                chat.awaitReply()
                assertTrue(chat.turns.last().stopped)
                assertTrue(chat.followUps().items.single().paused)
                sessions.newConversation()
                assertTrue(sessions.current.followUps().items.isEmpty())
                sessions.open(chat.id)
                val restored = sessions.current
                assertTrue(restored.followUps().items.single().paused)
                assertEquals(2, restored.turns.size)
                restored.followUps().resume()
                restored.awaitReply()
                assertFalse(restored.turns.last().stopped)
                assertEquals("等待我确认", restored.turns.last().question)
            }
        }
    }

    @Test fun immediateQuestionsAreGroupedAndEditingOneTruncatesOnlyLaterQuestions() = runBlocking {
        withTimeout(30_000) {
            val pause = Pause(1)
            withEngine(Replay(::asset, nextFrame = pause::read)) { reader ->
                val chat = GeneralConversations(reader, this) { 10L }.current
                chat.ask("第一问")
                pause.ready.await()
                val queue = chat.followUps()
                chat.draft = "整理要点"
                queue.submit(true)
                chat.draft = "列出三条"
                queue.submit(true)
                chat.draft = "说明原因"
                queue.submit(true)
                pause.resume.complete(Unit)
                chat.awaitReply()
                assertNull(chat.error)
                assertEquals(2, chat.turns.size)
                assertEquals(listOf("列出三条", "说明原因"), chat.turns.last().followUpQuestions)
                val history = checkNotNull(reader.loadGeneral(chat.id))
                assertEquals(chat.turns, history)
                val reopened = GeneralChatState(reader, this, { 20L }, chat.id, history)
                reopened.resend(1)
                reopened.awaitReply()
                assertEquals(history.last().followUpQuestions, reopened.turns.last().followUpQuestions)
                reopened.editFollowUp(1, 1, "只给一条")
                reopened.awaitReply()
                assertEquals("整理要点", reopened.turns.last().question)
                assertEquals(listOf("只给一条"), reopened.turns.last().followUpQuestions)
                assertEquals(reopened.turns, reader.loadGeneral(chat.id))
                reopened.resend(1, "改掉首问")
                reopened.awaitReply()
                assertTrue(reopened.turns.last().followUpQuestions.isEmpty())
                assertEquals(reopened.turns, reader.loadGeneral(chat.id))
            }
        }
    }

    @Test fun generalSessionKeepsDraftAndReferencesOnRetryThenRestoresEachConversation() = runBlocking {
        withTimeout(30_000) {
            val pause = Pause(1)
            val source = Replay(::asset, nextFrame = pause::read)
            withEngine(source) { reader ->
                val sessions = GeneralConversations(reader, this) { 10L }
                val first = sessions.current
                sessions.newConversation()
                assertSame(first, sessions.current)
                val forReading = async(start = CoroutineStart.UNDISPATCHED) { first.completedReplies.first() }
                first.draft = "第一条"
                first.ask(first.draft)
                pause.ready.await()
                first.draft = "未发出的追问"
                first.stop()
                first.awaitReply()
                assertTrue(first.turns.single().stopped)
                assertTrue(first.turns.single().answer.isNotBlank())
                assertEquals(first.turns.toList(), reader.loadGeneral(first.id))
                assertEquals(1, source.interrupted)
                first.resend(0, "修改提问")
                first.awaitReply()
                assertEquals("未发出的追问", first.draft)
                assertEquals("修改提问", first.turns.single().question)
                assertEquals("这是离线普通对话的回答。", first.turns.single().answer)
                assertEquals(0 to first.turns.single(), forReading.await())
                assertFalse(first.turns.single().stopped)
                assertFalse(source.messages.toString().contains("第一条"))
                val quote = ChatQuoteAttachment(first.turns.single().answer, sourceRole = "assistant")
                first.quote = quote
                sessions.newConversation()
                val next = sessions.current
                assertNotEquals(first.entryId, next.entryId)
                assertEquals("", next.draft)
                assertNull(next.quote)
                assertEquals(1, reader.generalConversations().size)
                next.draft = "未发送的新问题"
                sessions.selectSegment(first.entryId)
                assertEquals("未发出的追问", sessions.current.draft)
                assertEquals(quote, sessions.current.quote)
                sessions.current.ask("")
                sessions.current.awaitReply()
                assertEquals("请解析这段引用内容。", sessions.current.turns.last().question)
                assertEquals(quote, reader.loadGeneral(first.id)?.last()?.quote)
                assertEquals(quote.toPromptPrefix() + "请解析这段引用内容。", source.messages.last().jsonObject.string("content"))
                sessions.newConversation()
                val second = sessions.current
                assertEquals("未发送的新问题", second.draft)
                second.ask(second.draft)
                second.awaitReply()
                assertFalse(source.messages.toString().contains("修改提问"))
                assertEquals(GENERAL_MAIN_STREAM_ID, reader.generalConversations().single().id)
                val reopened = GeneralConversations(reader, this) { 20L }
                reopened.ensureMainStreamLoaded()
                assertEquals(second.entryId, reopened.current.entryId)
                assertEquals("未发送的新问题", reopened.current.turns.single().question)
                reopened.refresh("")
                assertEquals(2, reopened.entries { "2027-01-01" }.size)
                reopened.selectSegment(first.entryId)
                assertEquals(2, reopened.current.turns.size)
                reopened.current.ask("继续第一段")
                reopened.current.awaitReply()
                assertTrue(source.messages.toString().contains("修改提问"))
                assertFalse(source.messages.toString().contains("未发送的新问题"))
                reopened.delete(first.entryId)
                assertEquals(second.entryId, reopened.current.entryId)
                assertEquals(second.turns, reader.loadGeneral(GENERAL_MAIN_STREAM_ID))
                assertTrue(source.idle)
            }
        }
    }

    @Test fun newCommandStartsAnEmptyDraftButQuotedTextRemainsAQuestion() = runBlocking {
        val source = Replay(::asset) { yield() }
        withEngine(source) { reader ->
            val chats = GeneralConversations(reader, this) { 20L }
            chats.ensureMainStreamLoaded()
            chats.submit("首问")
            chats.current.awaitReply()
            val first = chats.current.entryId
            chats.current.draft = "  /NEW "
            chats.submit(chats.current.draft)
            assertNotEquals(first, chats.current.entryId)
            assertTrue(chats.current.turns.isEmpty())
            assertEquals("", chats.current.draft)
            assertEquals("首问", reader.loadGeneral(GENERAL_MAIN_STREAM_ID)?.single()?.question)
            chats.current.quote = ChatQuoteAttachment("引用内容", sourceRole = "assistant")
            chats.submit("/new")
            chats.current.awaitReply()
            assertEquals("/new", chats.current.turns.single().question)
            assertTrue(source.messages.last().jsonObject.string("content").contains("引用内容"))
            chats.selectSegment(first)
            assertEquals("", chats.current.draft)
        }
    }

    @Test fun directorySearchCombinesWordsAcrossTurnsAndOpensOnlyTheMatchedSegment() = runBlocking {
        withEngine(Replay(::asset) { yield() }) { reader ->
            val chats = GeneralConversations(reader, this) { 0L }
            chats.ensureMainStreamLoaded()
            chats.submit("冬季旅行")
            chats.current.awaitReply()
            val first = chats.current.entryId
            chats.submit("如何打包行李")
            chats.current.awaitReply()
            chats.newConversation()
            chats.submit("夏季旅行")
            chats.current.awaitReply()
            chats.refresh("冬季 行李")
            val result = chats.entries(includeLive = false) { "2027-01-01" }.single()
            assertEquals(first, result.id)
            assertEquals("冬季 行李", result.matchedQuery)
            chats.selectSegment(first)
            assertEquals(listOf("冬季旅行", "如何打包行李"), chats.current.turns.map { it.question })
        }
    }

    @Test fun freshEngineRecallsEarlySegmentsAfterBackfillAndDropsDeletedText() = runBlocking {
        val source = Replay(::asset, ::respond) { yield() }
        val question = Turn("之前你说过的 Tokio 调度器是什么？", segmentId = "new")
        withEngine(source) { reader ->
            val old = Turn("介绍 Rust Tokio 调度器", answer = "Tokio 使用 work-stealing 调度器", segmentId = "old")
            reader.saveGeneral(GENERAL_MAIN_STREAM_ID, TurnHistory(old))
            val rows = List(52) { StoredTurn(Turn("其他问题 $it", answer = "无关材料 $it", segmentId = "other")) }
            reader.saveGeneral(GENERAL_MAIN_STREAM_ID, TurnHistory(rows))
        }
        withEngine(source) { reader ->
            reader.backfillGeneralIndex()
            assertTrue(reader.askGeneral(GENERAL_MAIN_STREAM_ID, question) {})
            val first = requests.single().getValue("messages").toString()
            assertTrue(first.contains("old-assistant-0"))
            assertFalse(first.contains("无关材料"))
            reader.deleteGeneralSegment("old")
            assertTrue(reader.askGeneral(GENERAL_MAIN_STREAM_ID, question) {})
            assertFalse(requests.last().getValue("messages").toString().contains("work-stealing"))
        }
    }

    @Test fun automaticCompressionRetainsOtherSegmentsForRecallAndPreservesOriginalText() = runBlocking {
        val source = Replay(::asset) { yield() }
        withEngine(source) { reader ->
            val old = Turn("介绍 Rust Tokio 调度器", answer = "Tokio 使用 work-stealing 调度器", segmentId = "A")
            reader.saveGeneral(GENERAL_MAIN_STREAM_ID, TurnHistory(old))
            val first = Turn("归档材料", answer = "文".repeat(16000), segmentId = "B")
            val second = Turn("下一步", answer = "准备演示", segmentId = "B")
            reader.saveGeneral(GENERAL_MAIN_STREAM_ID, TurnHistory(first, second))
            coroutineScope {
                val chats = GeneralConversations(reader, this) { 20L }
                chats.ensureMainStreamLoaded()
                chats.selectSegment("B")
                chats.submit("继续")
                chats.current.awaitReply()
                assertNull(chats.current.error)
            }
            val summary = source.messages.toString()
            assertTrue(summary.contains("【新增待归档对话】"))
            assertFalse(summary.contains("Tokio"))
            val chats = GeneralConversations(reader, this) { 30L }
            chats.ensureMainStreamLoaded()
            assertEquals(first.answer, chats.current.turns.first().answer)
            chats.submit("之前你说过的 Tokio 调度器是什么？")
            chats.current.awaitReply()
            assertNull(chats.current.error)
            val request = source.messages.toString()
            assertTrue(request.contains("离线样本的前序讨论已归档。"))
            assertTrue(request.contains("准备演示"))
            assertTrue(request.contains("A-assistant-0"))
            assertFalse(request.contains(first.answer))
        }
    }

    @Test fun automaticTimeoutKeepsTheOldSegmentAvailableForExplicitFollowUp() = runBlocking {
        val source = Replay(::asset) { yield() }
        withEngine(source) { reader ->
            val old = Turn("早先的问题", answer = "此前的回答", segmentId = "first", createdAtMs = 1L)
            reader.saveGeneral(GENERAL_MAIN_STREAM_ID, TurnHistory(old))
            val sessions = GeneralConversations(reader, this) { 20L }
            sessions.ensureMainStreamLoaded()
            assertEquals("first", sessions.current.entryId)
            sessions.current.queue.pending.enqueue(ChatFollowUp(
                checkNotNull(reader.followUpTarget(0.0)), ChatComposerDraft("先前的追问"), steer = false, paused = true
            ))
            sessions.current.ask("另一个话题")
            sessions.current.awaitReply()
            assertNull(sessions.current.error)
            val recent = sessions.current.entryId
            assertNotEquals("first", recent)
            assertEquals("另一个话题", sessions.current.turns.single().question)
            assertTrue(sessions.current.followUps().items.isEmpty())
            sessions.selectSegment("first")
            assertEquals("先前的追问", sessions.current.followUps().items.single().draft.text)
            assertTrue(sessions.current.followUps().items.single().paused)
            sessions.current.ask("新的问题")
            sessions.current.awaitReply()
            assertEquals("first", sessions.current.entryId)
            assertEquals(2, sessions.current.turns.size)
            assertTrue(source.messages.toString().contains("此前的回答"))
            sessions.delete(recent)
            assertEquals(sessions.current.turns, reader.loadGeneral(GENERAL_MAIN_STREAM_ID))
        }
    }

    @Test fun deletingAnActiveConversationWaitsForTheLastFrameAndDoesNotRecreateIt() = runBlocking {
        withTimeout(30_000) {
            val pause = Pause(2)
            val source = Replay(::asset, nextFrame = pause::read)
            withEngine(source) { reader ->
                val sessions = GeneralConversations(reader, this) { 10L }
                val first = sessions.current
                first.ask("首问")
                first.awaitReply()
                assertEquals(first.id, reader.generalConversations().single().id)
                first.ask("追问")
                pause.ready.await()
                sessions.delete(first.entryId)
                assertNotEquals(first.entryId, sessions.current.entryId)
                assertFalse(first.busy)
                assertTrue(reader.generalConversations().isEmpty())
                assertNull(reader.loadGeneral(first.id))
                assertTrue(saved.isEmpty())
                assertTrue(source.idle)
            }
        }
    }

    @Test fun unconfiguredAndDeclinedRequestsLeaveNoEmptyConversation() = runBlocking {
        withTimeout(30_000) {
            val source = Replay(::asset, ::respond) { yield() }
            source.model = null
            withEngine(source) { reader ->
                val sessions = GeneralConversations(reader, this) { 20L }
                val first = sessions.current
                first.draft = "没有模型"
                first.ask(first.draft)
                assertTrue(first.turns.isEmpty())
                assertEquals("没有模型", first.draft)
                source.model = ChatModel("https://service.test/v1", "fixture-model", "fixture", true)
                first.ask("书".repeat(950_000))
                reader.costPrompt.filterNotNull().first().decision.complete(false)
                first.awaitReply()
                assertFalse(first.saved)
                assertTrue(first.turns.single().stopped)
                assertTrue(requests.isEmpty())
                assertTrue(reader.generalConversations().isEmpty())
                assertTrue(saved.isEmpty())
            }
        }
    }

    @Composable
    private fun ChatTab(chats: GeneralConversations, shown: Boolean) {
        SampleTheme(ReaderThemeMode.LIGHT) {
            if (shown) chats.ChatPanel(onModels = {}, sendAnki = { _, _ -> })
        }
    }

    @OptIn(ExperimentalTestApi::class)
    @Test fun streamCompletesAwayFromTheChatPanelAndComesBackWithItsDraft() = runBlocking {
        val pause = Pause(1)
        val replay = Replay(::asset, nextFrame = pause::read)
        val source = object : ReaderSource by replay {}
        withEngine(source) { reader ->
            runDesktopComposeUiTest(width = 390, height = 844) {
                var visible by mutableStateOf(true)
                lateinit var sessions: GeneralConversations
                setContent {
                    val scope = rememberCoroutineScope()
                    sessions = remember { GeneralConversations(reader, scope) { 10L } }
                    ChatTab(sessions, visible)
                }
                onNodeWithTag("question").performTextInput("普通提问")
                onNodeWithTag("send").performClick()
                try {
                    waitUntil(timeoutMillis = 15_000) { pause.ready.isCompleted }
                    onNodeWithTag("chat_model_selector").assertIsNotEnabled()
                    onNodeWithTag("question").performTextInput("回来再发送")
                    runOnIdle { visible = false }
                    onNodeWithTag("reader_chat_panel").assertDoesNotExist()
                } finally {
                    pause.resume.complete(Unit)
                    waitUntil(timeoutMillis = 15_000) { !sessions.current.busy }
                }
                runOnIdle { visible = true }
                onNodeWithTag("answer-0").assertTextContains("这是离线普通对话的回答。", substring = true)
                onNodeWithTag("question").assertTextContains("回来再发送")
                onNodeWithTag("chat_model_selector").assertIsEnabled().assertTextContains("fixture-model")
                onNodeWithTag("selected").assertDoesNotExist()
                onNodeWithTag("context").assertDoesNotExist()
                onNodeWithTag("send").assertIsEnabled()
                assertEquals(1, saved.size)
                assertTrue(source.idle)
            }
        }
    }

    private fun toolReply(url: String, body: ByteArray?): String? {
        if (url != "https://service.test/v1/chat/completions") return null
        if (requests.isNotEmpty()) return respond(url, body)
        requests += checkNotNull(body).decodeToString().asObject()
        val bvid = asset("meta.json").asObject().string("sampleBvid")
        return """
            data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"video-1","type":"function","function":{"name":"get_bilibili_video_info","arguments":"{\"video\":\"$bvid\"}"}}]},"finish_reason":"tool_calls"}]}

            data: [DONE]
        """.trimIndent() + "\n\n"
    }

    @Test fun steerAtToolBoundaryJoinsTheCurrentTurnAndStaysBehindItsToolResultInHistory() = runBlocking {
        withTimeout(30_000) {
            val entered = CompletableDeferred<Unit>()
            val resume = CompletableDeferred<Unit>()
            val replay = Replay(::asset, ::toolReply) {
                entered.complete(Unit)
                resume.await()
            }
            withEngine(replay) { reader ->
                val chat = GeneralConversations(reader, this) { 20L }.current
                chat.ask("查询公开视频信息")
                entered.await()
                chat.draft = "再核对标题"
                chat.followUps().submit(true)
                resume.complete(Unit)
                chat.awaitReply()
                assertNull(chat.error)
                assertTrue(chat.followUps().items.isEmpty())
                assertEquals(listOf("再核对标题"), chat.turns.single().followUpQuestions)
                assertEquals("普通回答", chat.turns.single().answer)
                assertEquals(2, requests.size)
                val sent = requests.last().getValue("messages").jsonArray.map { it.jsonObject }
                assertEquals("再核对标题", sent.last().string("content"))
                val saved = checkNotNull(reader.loadGeneral(chat.id))
                assertEquals(listOf("assistant", "tool", "user"), saved.rows.single().toolMessages.map { it.string("role") })
                assertEquals(chat.turns, saved)
            }
        }
    }

    @Test fun generalFollowUpRestoresOnlyTheToolExchangeFromThisConversation() = runBlocking {
        withTimeout(30_000) {
            val first = Replay(::asset, ::toolReply) { yield() }
            first.model = ChatModel("https://service.test/v1", "fixture-model", "test-only-credential")
            val id = "general-tools"
            withEngine(first) { reader ->
                val chat = GeneralChatState(reader, this, { 20L }, id, TurnHistory())
                chat.ask("查询公开视频信息")
                chat.awaitReply()
                assertNull(chat.error)
                assertEquals("普通回答", chat.turns.single().answer)
                assertEquals("get_bilibili_video_info", chat.turns.single().toolSteps.single().name)
                val record = saved.values.single()
                assertFalse("test-only-credential" in record)
                assertFalse("https://service.test" in record)
                assertFalse("Authorization" in record)
            }
            withEngine(Replay(::asset, ::toolReply) { yield() }) { reader ->
                val sessions = GeneralConversations(reader, this) { 20L }
                sessions.open(id)
                val chat = sessions.current
                assertEquals(1, chat.turns.size)
                chat.ask("继续")
                chat.awaitReply()
                assertNull(chat.error)
                assertEquals(3, requests.size)
                val original = requests[1].getValue("messages").jsonArray.last().jsonObject
                assertEquals("tool", original.string("role"))
                val messages = requests.last().getValue("messages").jsonArray.map { it.jsonObject }
                val tool = messages.single { it.string("role") == "tool" }
                assertEquals("video-1", tool.string("tool_call_id"))
                assertEquals(original.string("content"), tool.string("content"))
                val call = messages.single { "tool_calls" in it }.getValue("tool_calls").jsonArray.single().jsonObject
                assertEquals(tool.string("tool_call_id"), call.string("id"))
                assertEquals("继续", messages.last().string("content"))
                chat.resend(0, "改问其他内容")
                chat.awaitReply()
                assertFalse(requests.last().getValue("messages").toString().contains("video-1"))
                assertFalse(saved.values.single().contains("video-1"))
            }
        }
    }

    private val lookupStarted = CompletableDeferred<Unit>()

    private suspend fun holdLookup(reply: Int) {
        if (reply == 2) {
            lookupStarted.complete(Unit)
            awaitCancellation()
        }
    }

    private fun waitingToolReply(url: String, body: ByteArray?): String? =
        if (url.startsWith("https://service.test/")) toolReply(url, body) else "data: waiting\n\n"

    @Test fun stoppingAnActiveToolChangesItsStoredStepToCancelled() = runBlocking {
        withTimeout(30_000) {
            val source = Replay(::asset, ::waitingToolReply, nextFrame = ::holdLookup)
            withEngine(source) { reader ->
                val chat = GeneralChatState(reader, this, { 10L }, "stopped-tool", TurnHistory())
                chat.ask("查询视频资料")
                lookupStarted.await()
                chat.stop()
                chat.awaitReply()
                assertTrue(source.idle)
                assertNull(chat.error)
                assertTrue(chat.turns.single().stopped)
                assertEquals("cancelled", chat.turns.single().toolSteps.single().status)
                val stored = checkNotNull(reader.loadGeneral(chat.id))
                assertEquals("cancelled", stored.single().toolSteps.single().status)
                assertTrue(stored.rows.single().toolMessages.isEmpty())
            }
        }
    }
}
