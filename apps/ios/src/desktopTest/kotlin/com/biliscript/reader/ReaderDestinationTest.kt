package com.biliscript.reader

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.reader.ReaderDestination
import com.biliscript.mobile.reader.ReadingArchive
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class ReaderDestinationTest {
    @Test fun reopeningTheConversationKeepsSearchSelectionAndDraftAcrossTheSplit() {
        DesktopSession { yield() }.use { host ->
            val clip = runBlocking { host.reader.open() }
            runDesktopComposeUiTest(width = 600, height = 844) {
                var width by mutableStateOf(599.dp)
                lateinit var page: ReaderSessionState
                setContent {
                    val scope = rememberCoroutineScope()
                    page = remember { ReaderSessionState(clip, null, scope) }
                    Box(Modifier.requiredSize(width, 844.dp)) {
                        ReaderApp(reader = host.reader, copy = {}, retained = page)
                    }
                }
                onNodeWithTag("chat-tab").performClick()
                onNodeWithTag("question").performTextInput("保留草稿")
                onNodeWithTag("reader-tab").performClick()
                onNodeWithTag("reader_subtitle_search").performTextInput("AI")
                onNodeWithTag("subtitle_search_next").performClick()
                onNodeWithTag("subtitle_cue_body_3").performClick()
                onNodeWithTag("subtitle_selection_count").assertIsDisplayed()
                runOnIdle { page.visit(ReaderVisit(clip.tracks.first().code, ReaderDestination.CHAT)) }
                onNodeWithTag("chat-tab").assertIsSelected()
                onNodeWithTag("question").assertTextContains("保留草稿")
                runOnIdle { width = 600.dp }
                onNodeWithTag("reader_pane_divider").assertIsDisplayed()
                onNodeWithTag("reader_subtitle_search").assertTextContains("AI")
                onNodeWithTag("subtitle_search_match_count").assertTextEquals("2/20")
                onNodeWithTag("subtitle_cue_body_3").assertIsSelected()
                onNodeWithTag("subtitle_selection_count").assertIsDisplayed()
                onNodeWithTag("question").assertTextContains("保留草稿")
            }
        }
    }

    @Test fun taskLinksSelectTheRequestedPanelAndTrackWithoutSubstitutingAMissingTrack() {
        DesktopSession { yield() }.use { host ->
            val clip = runBlocking { host.reader.open() }
            val chat = TaskTarget(TaskKind.VIDEO_CHAT, clip.clipKey, "en")
            val captions = TaskTarget(TaskKind.TRANSCRIPTION, clip.clipKey)
            val missing = TaskTarget(TaskKind.OVERVIEW, clip.clipKey, "absent")
            runDesktopComposeUiTest(width = 390, height = 844) {
                lateinit var page: ReaderSessionState
                setContent {
                    val scope = rememberCoroutineScope()
                    page = remember { ReaderSessionState(clip, null, scope) }
                    ReaderApp(reader = host.reader, copy = {}, retained = page)
                }
                onNodeWithTag("reader_subtitle_search").performTextInput("AI")
                onNodeWithTag("chat-tab").performClick()
                onNodeWithTag("question").performTextInput("中文草稿")
                runOnIdle { page.visit(checkNotNull(chat.readerVisit())) }
                onNodeWithTag("question").assert(!hasText("中文草稿")).performTextInput("英文草稿")
                runOnIdle { page.visit(checkNotNull(captions.readerVisit())) }
                onNodeWithTag("reader-tab").assertIsSelected()
                onNodeWithTag("reader_subtitle_search").assertTextContains("AI")
                onNodeWithTag("subtitle_cue_body_1").assertTextContains("EN-", substring = true)
                runOnIdle { page.visit(checkNotNull(missing.readerVisit())) }
                onNodeWithText("原字幕轨已不可用，请选择其他字幕轨。").assertIsDisplayed()
                onNodeWithTag("reader-tab").assertIsSelected()
                runOnIdle { page.visit(checkNotNull(chat.readerVisit())) }
                onNodeWithTag("chat-tab").assertIsSelected()
                onNodeWithTag("question").assertTextContains("英文草稿")
                onNodeWithText("原字幕轨已不可用，请选择其他字幕轨。").assertDoesNotExist()
                runOnIdle { page.visit(ReaderVisit("zh", ReaderDestination.CHAT)) }
                onNodeWithTag("question").assertTextContains("中文草稿")
                assertNull(TaskTarget(TaskKind.GENERAL_CHAT, "ordinary").readerVisit())
            }
        }
    }

    private class Shelf(private val summary: Overview) : ReadingArchive {
        private var data: String? = null
        val progress = mutableListOf<Double>()
        override fun visit(clip: String, title: String, author: String, url: String, coverUrl: String) = null
        override fun select(clip: String, track: String, seconds: Double) { progress += seconds }
        override fun read(clip: String, track: String) = data
        override fun readOverview(clip: String, track: String, revision: String) = summary.analysis.toString()
        override fun cacheOverview(clip: String, track: String, revision: String, data: String) = true
        override fun save(clip: String, track: String, data: String, preview: String, conversationChanged: Boolean): Boolean {
            this.data = data
            return true
        }

        fun rememberConversation(clip: Video, track: Transcript) {
            val history = TurnHistory(List(40) { StoredTurn(Turn("问题$it", 0.0, "回答$it")) })
            ReadingState(this, clip).notes(track).save(history)
        }
    }

    @Test fun repeatedOverviewLinksExpandAndScrollOnlyOncePerVisitToTheSavedConversation() {
        DesktopSession { yield() }.use { host ->
            val clip = runBlocking { host.reader.open() }
            val track = clip.tracks.first()
            val overview = runBlocking { checkNotNull(host.reader.summarize(track) {}) }
            val shelf = Shelf(overview).apply { rememberConversation(clip, track) }
            val target = TaskTarget(TaskKind.OVERVIEW, clip.clipKey, track.code)
            val reading = ReadingState(shelf, clip, track.code)
            runDesktopComposeUiTest(width = 390, height = 844) {
                var visible by mutableStateOf(true)
                lateinit var page: ReaderSessionState
                setContent {
                    val scope = rememberCoroutineScope()
                    val pages = rememberSaveableStateHolder()
                    page = remember { ReaderSessionState(clip, reading, scope) }
                    if (visible) pages.SaveableStateProvider("reader") {
                        ReaderApp(reader = host.reader, copy = {}, retained = page)
                    }
                }
                onNodeWithTag("answer-39").assertIsDisplayed()
                onNodeWithTag("question").performTextInput("接着问")
                runOnIdle { page.visit(checkNotNull(target.readerVisit())) }
                onNodeWithTag("reader_overview_summary_text_0").assertIsDisplayed()
                onNodeWithTag("toggle-overview").performClick()
                onNodeWithTag("reader_overview_panel").assertDoesNotExist()
                runOnIdle { visible = false }
                onNodeWithTag("question").assertDoesNotExist()
                runOnIdle { visible = true }
                onNodeWithTag("toggle-overview").assertIsDisplayed()
                onNodeWithTag("reader_overview_panel").assertDoesNotExist()
                onNodeWithTag("reader_chat_messages").performScrollToIndex(32)
                onNodeWithTag("answer-15").assertIsDisplayed()
                runOnIdle { visible = false }
                onNodeWithTag("question").assertDoesNotExist()
                runOnIdle {
                    page.visit(checkNotNull(target.readerVisit()))
                    visible = true
                }
                onNodeWithTag("reader_overview_summary_text_0").assertTextContains("AI 幻觉", substring = true)
                    .assertIsDisplayed()
                onNodeWithTag("question").assertTextContains("接着问")
                assertEquals(emptyList<Double>(), shelf.progress)
            }
        }
    }
}
