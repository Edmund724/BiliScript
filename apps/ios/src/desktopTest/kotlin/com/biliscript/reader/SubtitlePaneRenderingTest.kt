package com.biliscript.reader

import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.reader.SubtitlePane
import com.biliscript.mobile.reader.rememberSubtitleSelection
import com.biliscript.mobile.sample.SampleTheme
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class SubtitlePaneRenderingTest {
    private val preview = List(40) { index ->
        Cue(index.toDouble(), index + 1.0, "第 $index 段" + if (index == 8 || index == 25) " 匹配" else "")
    }

    private fun ComposeUiTest.assertFirstMatch(index: Int) {
        val row = onNodeWithTag("subtitle_asr_preview_cue_$index").assertIsDisplayed()
        val list = onNodeWithTag("reader_subtitles_list")
        val offset = row.getUnclippedBoundsInRoot().top - list.getUnclippedBoundsInRoot().top
        assertTrue("预览第 $index 项应紧跟列表顶边，实际偏移 $offset", offset in 0.dp..24.dp)
    }

    @Test fun searchInAnAsrPreviewAccountsForTheBannerWithoutSelectingTheCue() {
        runDesktopComposeUiTest(width = 390, height = 570) {
            setContent {
                SampleTheme {
                    SubtitlePane(
                        clipKey = "clip", trackId = "asr", cues = preview, translated = false,
                        translationAvailable = false, query = "匹配", onQueryChange = {},
                        selection = rememberSubtitleSelection("clip", "asr", false, 0),
                        highlighted = emptySet(), isStreamingPreview = true,
                        onJump = {}, actions = {}, selectionActions = { error("实时预览不允许选段") }
                    )
                }
            }
            assertFirstMatch(8)
            onNodeWithTag("subtitle_search_next").performClick()
            assertFirstMatch(25)
            onNodeWithTag("subtitle_cue_body_25").assertIsNotEnabled().performTouchInput { click() }
            onNodeWithTag("subtitle_selection_capsule").assertDoesNotExist()
            onNodeWithTag("subtitle_search_prev").performClick()
            assertFirstMatch(8)
        }
    }
}
