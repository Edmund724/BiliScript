package com.biliscript.reader

import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import com.biliscript.mobile.core.ReadingInput
import com.biliscript.mobile.sample.SampleTheme
import java.net.URI
import java.util.concurrent.Executors
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class AppleArticleTest {
    private val detail = "/x/polymer/web-dynamic/v1/opus/detail"
    private val comments = "/x/v2/reply/main"
    private val model = "/v1/chat/completions"
    private val responses = mapOf(
        detail to """
            {"code":0,"data":{"item":{"basic":{"comment_type":17,"comment_id_str":"42"},"modules":[
                {"module_title":{"text":"核对资料"}},
                {"module_dynamic":{"desc":{"text":"查阅样本 BV17x411w7KC"},"major":{"draw":{
                    "items":[{"src":"https://i0.hdslb.com/bfs/new_dyn/a.jpg"}]}}}}
            ]}}}
        """.trimIndent(),
        comments to """{"code":0,"data":{"replies":[{"rpid":2,"content":{"message":"分母有误"}}]}}""",
        "/x/article/view" to """{"code":0,"data":{"is_preview":true,"content":"预览内容"}}"""
    )
    private val requests = mutableListOf<String>()
    private val replay = Replay(::asset, fixture = { url, _ ->
        val path = URI(url).path
        requests.add(path)
        responses[path]
    }) { yield() }

    @Test fun sharedArticleOpensAsAnEditableDraftAndFollowUpsReuseItsFirstAttachment() {
        val article = DesktopSession(replay).use { host ->
            val result = runBlocking { host.reader.resolveReadingInput("https://t.bilibili.com/42") }
            (result as ReadingInput.Article).article
        }
        Executors.newSingleThreadExecutor().asCoroutineDispatcher().use { thread ->
            val reader = CoreReader(thread, replay, ::installPlatform, generalChat = true)
            try {
                runDesktopComposeUiTest(width = 390, height = 844) {
                    var closed = false
                    lateinit var chats: GeneralConversations
                    setContent {
                        val scope = rememberCoroutineScope()
                        chats = remember { GeneralConversations(reader, scope) { 0L } }
                        SampleTheme {
                            AppleArticle(
                                article, conversations = { chats }, onBack = { closed = true },
                                onModels = {}, sendAnki = { _, _ -> }, backHandler = {}, coverBitmap = { null }
                            )
                        }
                    }
                    onNodeWithText("查阅样本 BV17x411w7KC").assertIsDisplayed()
                    onNodeWithText("查看原图 1").assertIsDisplayed()
                    onNodeWithText("分母有误", substring = true).assertIsDisplayed()
                    onNodeWithText("准备总结").performClick()
                    onNodeWithTag("question").assertTextContains("请总结", substring = true)
                    onNodeWithTag("chat_composer_file_txt_opus_42").assertIsDisplayed()
                    assertEquals(listOf(detail, comments, comments), requests)
                    onNodeWithTag("send").performClick()
                    waitUntil(timeoutMillis = 15_000) { !chats.current.busy }
                    onNodeWithTag("answer-0").assertTextContains("这是离线普通对话的回答。", substring = true)
                    onNodeWithTag("article-back").performClick()
                    assertFalse(closed)
                    onNodeWithText("提问").performClick()
                    onNodeWithTag("chat_composer_files").assertDoesNotExist()
                    onNodeWithTag("question").performTextInput("如何核对？")
                    onNodeWithTag("send").performClick()
                    waitUntil(timeoutMillis = 15_000) { !chats.current.busy }
                    assertNull(chats.current.error)
                    assertEquals(listOf(detail, comments, comments, model, model), requests)
                    val prompt = replay.messages.toString()
                    assertTrue(prompt.contains(article.text))
                    assertTrue(prompt.contains("分母有误"))
                    assertTrue(prompt.contains("如何核对？"))
                    val turns = checkNotNull(runBlocking { reader.loadGeneral(chats.current.id) })
                    assertEquals(article.attachment.text, turns.first().attachments.single().text)
                    assertTrue(turns.last().attachments.isEmpty())
                    onNodeWithTag("article-back").performClick()
                    onNodeWithTag("article-back").performClick()
                    assertTrue(closed)
                }
            } finally {
                runBlocking { reader.close() }
            }
        }
    }

    @Test fun rejectPreviewOnlyColumnWithoutFetchingSubtitlesOrCallingAModel() {
        DesktopSession(replay).use { host ->
            val failure = runCatching {
                runBlocking { host.reader.resolveReadingInput("https://www.bilibili.com/read/cv9") }
            }.exceptionOrNull()
            assertTrue(failure?.message.orEmpty().contains("受限"))
            assertEquals(listOf("/x/article/view"), requests)
        }
    }
}
