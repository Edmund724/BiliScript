package com.biliscript.android

import com.biliscript.android.model.readActiveTask
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.biliscript.android.model.ChatMessageRecord
import com.biliscript.mobile.chat.ChatToolStep
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderThemeMode
import com.biliscript.android.model.ReaderUiEvent
import com.biliscript.mobile.chat.ChatProcess
import com.biliscript.mobile.chat.ChatProcessDuration
import com.biliscript.mobile.chat.GenerationStream
import com.biliscript.android.ui.theme.BiliScriptTheme
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ChatProcessTest {
    @get:Rule val composeRule = createComposeRule()

    @Test
    fun durationKeepsItsBoundsAcrossCarriesAndFractionalCompletion() {
        var seconds by mutableStateOf("9")
        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.EDITORIAL) {
                ChatProcessDuration(seconds, running = '.' !in seconds)
            }
        }
        val duration = composeRule.onNodeWithTag("chat_process_duration")
        val initial = duration.assertTextEquals("已用 9 秒").getUnclippedBoundsInRoot()
        composeRule.mainClock.autoAdvance = false
        seconds = "10"
        composeRule.mainClock.advanceTimeBy(112)
        assertEquals(initial, duration.assertTextEquals("已用 10 秒").getUnclippedBoundsInRoot())
        composeRule.mainClock.autoAdvance = true
        composeRule.runOnIdle { seconds = "99" }
        assertEquals(initial, duration.getUnclippedBoundsInRoot())
        composeRule.runOnIdle { seconds = "100" }
        assertEquals(initial, duration.assertTextEquals("已用 100 秒").getUnclippedBoundsInRoot())
        composeRule.runOnIdle { seconds = "100.8" }
        assertEquals(initial, duration.assertTextEquals("用时 100.8 秒").getUnclippedBoundsInRoot())
    }

    @Test
    fun stoppingParallelCallsWithTheSameQueryKeepsSettledResults() {
        val request = JSONObject().put("clipKey", "clip").put("requestId", "r1")
            .put("conversationId", "conversation").put("kind", "chat")
        val saved = NativeHttp().use { http ->
            val generation = Generation(GenerationTask(request.toWorkerJsonObject()), http)
            runBlocking {
                val stream = GenerationStream(this)
                fun push(event: JSONObject) {
                    val update = generation.event("chat").apply {
                        putString("conversationId", "conversation")
                        putJson("event", event.toWorkerJsonObject())
                    }
                    generation.accept(update)
                    val delta = ReaderUiEvent.fromReaderEvent(ReaderEvent(update.toJsonObject().toOrgJsonObject())) as ReaderUiEvent.ChatStream
                    stream.acceptChat(delta.frame) { _, _ -> "正在联网搜索" }
                }
                fun search(id: String) = JSONObject().put("type", "tool-call").put("name", "web_search")
                    .put("id", id).put("args", JSONObject().put("query", "复习方法"))
                push(search("a"))
                push(search("b"))
                push(search("c"))
                push(JSONObject().put("type", "tool-result").put("name", "web_search").put("id", "b").put("status", "done"))
                push(JSONObject().put("type", "tool-result").put("name", "web_search").put("id", "c").put("status", "failed"))
                val replay = readActiveTask(generation.preview(mutableMapOf()))
                assertNotNull(replay.processStartedAtMs)
                assertEquals(replay.processStartedAtMs, stream.state.value?.processStartedAtMs)
                assertEquals(replay.partialToolSteps, stream.state.value?.partialToolSteps)
                assertEquals(listOf("searching", "done", "failed"), replay.partialToolSteps.map { it.status })
            }
            generation.stop()
            ChatMessageRecord.fromJson(
                (generation.result(generation.event("cancelled")) as kotlinx.serialization.json.JsonObject).toOrgJsonObject()
            )
        }
        assertNotNull(saved.processElapsedMs)
        assertEquals(saved.processElapsedMs, ChatMessageRecord.fromJson(saved.toJson()).processElapsedMs)
        assertEquals("assistant_r1", saved.id)
        assertEquals(listOf("cancelled", "done", "failed"), saved.toolSteps.map { it.status })
        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.EDITORIAL) {
                ChatProcess(
                    "", saved.toolSteps, isStreaming = false, hasBody = false,
                    notice = null, startedAtMs = null, elapsedMs = saved.processElapsedMs
                )
            }
        }
        composeRule.onNodeWithText("失败", substring = true).assertDoesNotExist()
        composeRule.onNodeWithText("联网搜索", substring = true).assertDoesNotExist()
        composeRule.onNodeWithTag("chat_thought_chain_toggle")
            .assertTextContains("用时 ", substring = true)
            .performClick()
        composeRule.onNodeWithText("联网搜索 3 次").assertIsDisplayed()
        composeRule.onNodeWithText("已取消").assertIsDisplayed()
        composeRule.onNodeWithText("完成").assertIsDisplayed()
        composeRule.onNodeWithText("失败").assertIsDisplayed()
    }

    @Test
    fun answerRespectsManualExpansionAndPreservesProviderNotices() {
        var body by mutableStateOf(false)
        var notice by mutableStateOf<String?>(null)
        val steps = listOf(
            ChatToolStep("s", "read_subtitles"),
            ChatToolStep("a", "web_search", "间隔复习"),
            ChatToolStep("b", "web_search", "提取练习")
        )
        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.DARK, palette = ReaderPalette.FLYME) {
                ChatProcess(
                    "核对字幕", steps, isStreaming = true, hasBody = body, notice = notice,
                    startedAtMs = null, elapsedMs = if (body) 2400L else null
                )
            }
        }
        val toggle = composeRule.onNodeWithTag("chat_thought_chain_toggle")
        composeRule.onNodeWithTag("chat_thought_chain_body").assertDoesNotExist()
        composeRule.onNodeWithText("字幕", substring = true).assertDoesNotExist()
        toggle.performClick()
        composeRule.runOnIdle { body = true }
        toggle.assertTextEquals("用时 2.4 秒")
        composeRule.onNodeWithText("联网搜索 2 次").assertIsDisplayed()
        composeRule.onNodeWithText("正在思考", substring = true).assertDoesNotExist()
        composeRule.onNodeWithText("核对字幕").assertIsDisplayed()
        composeRule.onNodeWithText("间隔复习").assertIsDisplayed()
        composeRule.onNodeWithText("提取练习").assertIsDisplayed()
        toggle.performClick()
        composeRule.runOnIdle { notice = "联网搜索失败，请检查网络连接。" }
        composeRule.onNodeWithText("联网搜索失败，请检查网络连接。").assertIsDisplayed()
        composeRule.onNodeWithTag("chat_thought_chain_body").assertDoesNotExist()
    }
}
