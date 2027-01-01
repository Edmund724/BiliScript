package com.biliscript.reader

import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import com.biliscript.mobile.chat.ChatQuoteAttachment
import com.biliscript.mobile.reader.ReadingArchive
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class ChatEditingTest {
    private val records = mutableMapOf<Pair<String, String>, String>()
    private val archive = object : ReadingArchive {
        override fun visit(clip: String, title: String, author: String, url: String, coverUrl: String): String? = null
        override fun select(clip: String, track: String, seconds: Double) {}
        override fun read(clip: String, track: String) = records[clip to track]
        override fun readOverview(clip: String, track: String, revision: String): String? = null
        override fun cacheOverview(clip: String, track: String, revision: String, data: String) = true
        override fun save(clip: String, track: String, data: String, preview: String, conversationChanged: Boolean): Boolean {
            records[clip to track] = data
            return true
        }
    }

    private fun ComposeUiTest.waitFor(tag: String) {
        waitUntil(timeoutMillis = 15000) { onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty() }
    }

    // 输入框保留草稿时，生成过程中也能发送追问。
    private fun ComposeUiTest.waitForCompletion() {
        waitUntil(timeoutMillis = 15000) {
            onAllNodesWithTag("stop").fetchSemanticsNodes().isEmpty() &&
                onAllNodesWithTag("send").fetchSemanticsNodes().isNotEmpty()
        }
    }

    private fun ComposeUiTest.editSecondQuestion(text: String) {
        onNodeWithTag("chat_msg_user_menu_question-1").performTouchInput { longClick() }
        onNodeWithTag("chat_msg_edit_question-1").performClick()
        onNodeWithTag("chat_msg_edit_input_question-1").performTextReplacement(text)
        onNodeWithTag("chat_msg_edit_submit_question-1").performClick()
        waitForCompletion()
    }

    @Test fun editingAnEarlierQuestionKeepsItsQuoteAndTimestampButDiscardsLaterContext() {
        DesktopSession { yield() }.use { host ->
            val clip = runBlocking { host.reader.open() }
            val track = clip.tracks.first()
            val selected = track.cues[4].from
            val quote = ChatQuoteAttachment("引用片段", sourceRole = "assistant")
            val first = Turn("前一问", 0.0, "前一答", quote = quote)
            val reading = ReadingState(archive, clip)
            reading.notes(track).save(TurnHistory(
                first, Turn("旧问题", selected, "待替换回答", quote = quote), Turn("后续提问", 0.0, "已过时")
            ))
            runDesktopComposeUiTest(width = 1120, height = 960) {
                setContent { ReaderApp(host.reader, prepared = clip, reading = reading, copy = {}) }
                onNodeWithTag("question").performTextInput("修改后的提问")
                editSecondQuestion("修改后的提问")
                val saved = ReadingState(archive, clip).notes(track).history
                assertEquals(2, saved.size)
                assertEquals(first, saved.first())
                assertEquals("修改后的提问", saved.last().question)
                assertEquals(selected, saved.last().seconds, 0.0)
                assertEquals(quote, saved.last().quote)
                assertFalse(saved.last().stopped)
                onNodeWithTag("question").assertTextContains("修改后的提问")
                onNodeWithTag("answer-2").assertDoesNotExist()
                val request = host.replay.messages.takeLast(3).map { it.jsonObject.string("content") }
                assertEquals(listOf(quote.toPromptPrefix() + "前一问", "前一答", quote.toPromptPrefix() + "修改后的提问"), request)
                assertFalse(host.replay.messages.toString().contains("已过时"))
            }
        }
    }

    @Test fun regeneratingAnEarlierAnswerRespectsBusyStateAndKeepsANewDraftThroughStopAndRetry() {
        DesktopSession(pauseAfterFirstEvent()).use { host ->
            val clip = runBlocking { host.reader.open() }
            val track = clip.tracks.first()
            val reading = ReadingState(archive, clip)
            reading.notes(track).save(TurnHistory(
                Turn("前一问", 0.0, "前一答"), Turn("再问一遍", track.cues[2].from, "待替换回答"),
                Turn("后续提问", 0.0, "已过时")
            ))
            runDesktopComposeUiTest(width = 1120, height = 960) {
                setContent { ReaderApp(host.reader, prepared = clip, reading = reading, copy = {}) }
                onNodeWithTag("chat_msg_regenerate_answer-1").performClick()
                waitFor("stop")
                val restored = ReadingState(archive, clip).notes(track).history
                assertEquals(2, restored.size)
                assertEquals("再问一遍", restored.last().question)
                assertEquals("", restored.last().answer)
                assertTrue(restored.last().stopped)
                onNodeWithTag("question").performTextInput("还在输入")
                onNodeWithTag("chat_msg_user_menu_question-1").performTouchInput { longClick() }
                onNodeWithTag("chat_msg_edit_question-1").assertIsNotEnabled()
                onNodeWithTag("chat_user_copy_question-1").performClick()
                onNodeWithTag("stop").performClick()
                waitForCompletion()
                val stopped = ReadingState(archive, clip).notes(track).history
                assertEquals(2, stopped.size)
                assertTrue(stopped.last().stopped)
                onNodeWithTag("retry-1").performClick()
                waitForCompletion()
                onNodeWithTag("question").assertTextContains("还在输入")
                onNodeWithTag("answer-2").assertDoesNotExist()
                val saved = ReadingState(archive, clip).notes(track).history
                assertEquals(2, saved.size)
                assertFalse(saved.last().stopped)
                assertEquals("再问一遍", saved.last().question)
                assertEquals(track.cues[2].from, saved.last().seconds, 0.0)
                assertTrue(saved.last().answer.contains("附近的原文"))
                val answers = host.replay.messages.map { it.jsonObject }.filter { it.string("role") == "assistant" }
                assertEquals("前一答", answers.single().string("content"))
                assertTrue(host.replay.idle)
            }
        }
    }

    @Test fun aSubtitleQuoteIsSeparateFromTheDraftAndCanBeSentAloneAfterChangingTabs() {
        DesktopSession { yield() }.use { host ->
            val clip = runBlocking { host.reader.open() }
            val track = clip.tracks.first()
            val reading = ReadingState(archive, clip)
            runDesktopComposeUiTest(width = 390, height = 844) {
                setContent { ReaderApp(host.reader, prepared = clip, reading = reading, copy = {}) }
                onNodeWithTag("chat-tab").performClick()
                onNodeWithTag("question").performTextInput("草稿")
                onNodeWithTag("reader-tab").performClick()
                onNodeWithTag("subtitle_cue_body_0").performTouchInput { longClick() }
                onNodeWithTag("subtitle_action_ask_ai").performClick()
                onNodeWithTag("reader_chat_quote_banner").assertIsDisplayed()
                onNodeWithTag("question").assertTextContains("草稿")
                onNodeWithTag("reader-tab").performClick()
                onNodeWithTag("chat-tab").performClick()
                onNodeWithTag("context").performClick()
                waitForCompletion()
                onNodeWithTag("reader_chat_quote_banner").assertIsDisplayed()
                onNodeWithTag("question").assertTextContains("草稿").performTextClearance()
                onNodeWithTag("send").assertIsEnabled().performClick()
                waitForCompletion()
                onNodeWithTag("reader_chat_quote_banner").assertDoesNotExist()
                val saved = ReadingState(archive, clip).notes(track).history
                assertEquals(2, saved.size)
                assertNull(saved.first().quote)
                val quote = checkNotNull(saved.last().quote)
                assertEquals(track.cues.first().content, quote.text)
                assertEquals(track.cues.first().from, quote.startSec)
                assertEquals("请结合视频内容解析这段引用内容。", saved.last().question)
                assertEquals(quote.toPromptPrefix() + saved.last().question, host.replay.messages.last().jsonObject.string("content"))
            }
        }
    }

    @Test fun restoredReplyQuoteStaysWithItsTrackAndClearingItLeavesBothDraftsIntact() {
        DesktopSession { yield() }.use { host ->
            val clip = runBlocking { host.reader.open() }
            records[clip.clipKey to "zh"] =
                """{"marks":[],"turns":[{"question":"旧提问","at":0,"answer":"历史回答片段","stopped":false}]}"""
            val reading = ReadingState(archive, clip)
            runDesktopComposeUiTest(width = 390, height = 844) {
                setContent { ReaderApp(host.reader, prepared = clip, reading = reading, copy = {}) }
                onNodeWithTag("chat-tab").performClick()
                onNodeWithTag("question").performTextInput("追问草稿")
                onNodeWithTag("answer-0").performTouchInput { longClick() }
                onNodeWithTag("chat_msg_menu_select_answer-0").performClick()
                onNodeWithTag("chat_selection_quote").performClick()
                onNodeWithTag("reader_chat_quote_banner")
                    .assert(hasAnyDescendant(hasText("历史回答片段")))
                onNodeWithTag("question").assertTextContains("追问草稿")
                onNodeWithTag("reader-tab").performClick()
                onNodeWithTag("en").performClick()
                onNodeWithTag("chat-tab").performClick()
                onNodeWithTag("reader_chat_quote_banner").assertDoesNotExist()
                onNodeWithTag("question").performTextInput("另一条字幕轨")
                onNodeWithTag("reader-tab").performClick()
                onNodeWithTag("zh").performClick()
                onNodeWithTag("chat-tab").performClick()
                onNodeWithTag("reader_chat_quote_clear").performClick()
                onNodeWithTag("reader_chat_quote_banner").assertDoesNotExist()
                onNodeWithTag("question").assertTextContains("追问草稿")
                onNodeWithTag("reader-tab").performClick()
                onNodeWithTag("en").performClick()
                onNodeWithTag("chat-tab").performClick()
                onNodeWithTag("question").assertTextContains("另一条字幕轨")
            }
        }
    }
}
