package com.biliscript.reader

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import com.biliscript.mobile.reader.quoteCardFileName
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class AppleSubtitleExportTest {
    private fun ComposeUiTest.waitFor(tag: String) {
        waitUntil(timeoutMillis = 15_000) { onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty() }
    }

    @Test fun saveAsKeepsThePreviewedPlainTextAfterShareFails() {
        DesktopSession { yield() }.use { host ->
            val video = runBlocking { host.reader.open() }
            val track = video.tracks.first()
            val settings = SubtitlePreferences(exportFormat = "txt", includeDateInFilename = false, includeTimestampInBody = false)
            val expected = runBlocking { host.reader.subtitleFile(track, "txt", settings) }
            runDesktopComposeUiTest(width = 360, height = 740) {
                var saved by mutableStateOf<ReaderFile?>(null)
                var deliver by mutableStateOf<suspend (ReaderFile, Boolean) -> Unit>(
                    { _, _ -> error("系统分享不可用") }
                )
                setContent {
                    CompositionLocalProvider(LocalSubtitlePreferences provides settings) {
                        val export = SubtitleExport(host.reader::subtitleFile, deliver)
                        ReaderApp(host.reader, prepared = video, copy = {}, export = export)
                    }
                }
                onNodeWithTag("reader-actions").performClick()
                onNodeWithTag("export").performClick()
                onNodeWithTag("export-txt").assertIsSelected()
                onNodeWithTag("subtitle_export_save_as_button").assertIsDisplayed()
                waitFor("subtitle_export_filename")
                onNodeWithTag("subtitle_export_filename").assertTextEquals(expected.name)
                onNodeWithTag("subtitle_export_downloads_button").assertDoesNotExist()
                onNodeWithTag("subtitle_export_share_button").assertIsEnabled().performClick()
                waitUntil(timeoutMillis = 15_000) {
                    onAllNodesWithText("无法调起系统分享，请稍后重试。").fetchSemanticsNodes().size == 1
                }
                onNodeWithTag("subtitle_export_filename").assertTextEquals(expected.name)
                runOnIdle {
                    deliver = { file, save ->
                        assertTrue(save)
                        saved = file
                    }
                }
                onNodeWithTag("subtitle_export_save_as_button").assertIsEnabled().performClick()
                waitUntil(timeoutMillis = 15_000) { saved != null }
                onNodeWithTag("subtitle_export_dialog").assertDoesNotExist()
                assertEquals(expected.name, checkNotNull(saved).name)
                assertEquals(track.cues.joinToString("\n") { it.content.trim() }, checkNotNull(saved).text)
                onNodeWithTag("subtitle_cue_body_0").assertIsDisplayed()
            }
        }
    }

    @Test fun quoteCardUsesTheSameDatePreferenceAsSubtitles() {
        DesktopSession { yield() }.use { host ->
            val video = runBlocking { host.reader.open() }
            val start = video.tracks.first().cues.first().from
            runDesktopComposeUiTest(width = 390, height = 844) {
                var saved by mutableStateOf<String?>(null)
                val write: suspend (String, ByteArray, QuoteCardAction) -> Unit = { name, _, _ -> saved = name }
                setContent {
                    CompositionLocalProvider(
                        LocalSubtitlePreferences provides SubtitlePreferences(includeDateInFilename = false),
                        LocalQuoteCardExport provides write
                    ) {
                        ReaderApp(host.reader, prepared = video, copy = {})
                    }
                }
                onNodeWithTag("subtitle_cue_body_0").performClick()
                onNodeWithTag("subtitle_action_quote_card").performClick()
                waitFor("quote_card_preview_image")
                onNodeWithTag("quote_card_save_as_button").performClick()
                waitUntil(timeoutMillis = 15_000) { saved != null }
                assertEquals(quoteCardFileName(video.title, video.uploadDate, start, false, ""), saved)
            }
        }
    }

    @Test fun failedTextShareReportsNoticeForSummaryAndSelection() {
        DesktopSession { yield() }.use { host ->
            val video = runBlocking { host.reader.open() }
            runDesktopComposeUiTest(width = 390, height = 844) {
                val notices = mutableListOf<String>()
                setContent {
                    CompositionLocalProvider(LocalReaderNotice provides { notices.add(it) }) {
                        ReaderApp(host.reader, prepared = video, copy = {}, share = { error("系统分享面板已被占用") })
                    }
                }
                onNodeWithTag("reader-actions").performClick()
                onNodeWithTag("share").performClick()
                runOnIdle { assertEquals(listOf("无法调起系统分享，请稍后重试。"), notices) }
                onNodeWithTag("subtitle_cue_body_0").performClick()
                onNodeWithTag("subtitle_action_share").performClick()
                runOnIdle {
                    assertEquals(
                        listOf("无法调起系统分享，请稍后重试。", "无法调起系统分享，请稍后重试。"),
                        notices
                    )
                }
            }
        }
    }
}
