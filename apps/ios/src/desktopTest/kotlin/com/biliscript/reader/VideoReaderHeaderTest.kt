package com.biliscript.reader

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toAwtImage
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.chat.LocalVideoHistory
import java.io.File
import javax.imageio.ImageIO
import kotlinx.coroutines.yield
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class VideoReaderHeaderTest {
    private fun ComposeUiTest.waitFor(tag: String) {
        waitUntil(timeoutMillis = 15_000) { onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty() }
    }

    private fun ComposeUiTest.capture(width: Int) {
        val picture = File("build/reports/reader-screenshots/video-header-$width-130.png")
        picture.parentFile.mkdirs()
        assertTrue(ImageIO.write(onNodeWithTag("workspace").captureToImage().toAwtImage(), "png", picture))
    }

    @Test fun switchingTracksRestoresTheLastCueWithoutReactivatingMultiSelection() {
        DesktopSession { yield() }.use { host ->
            runDesktopComposeUiTest(width = 390, height = 740) {
                setContent { DesktopContent(host.reader) }
                waitFor("workspace")
                onNodeWithTag("subtitle_cue_body_1").performClick()
                onNodeWithTag("chat-tab").performClick()
                onNodeWithTag("selected").assertTextEquals("已选 0:09")
                onNodeWithTag("en").performClick()
                waitFor("zh")
                onNodeWithTag("selected").assertTextEquals("已选 0:00")
                onNodeWithTag("zh").performClick()
                waitFor("en")
                onNodeWithTag("selected").assertTextEquals("已选 0:09")
                onNodeWithTag("reader-tab").performClick()
                onNodeWithTag("subtitle_selection_capsule").assertDoesNotExist()
                onNodeWithTag("subtitle_cue_body_1").assertIsDisplayed()
            }
        }
    }

    @Test fun aSingleHeaderKeepsHistoryBackAndPlaybackAcrossTheSplitThreshold() {
        DesktopSession { yield() }.use { host ->
            runDesktopComposeUiTest(width = 840, height = 740) {
                var width by mutableStateOf(320.dp)
                val actions = mutableListOf<String>()
                setContent {
                    Box(Modifier.requiredSize(width, 740.dp)) {
                        CompositionLocalProvider(LocalVideoHistory provides { actions += "历史" }) {
                            ReaderApp(
                                host.reader, copy = {}, fontSizeScale = 130,
                                onBack = { actions += "返回" },
                                onOpenVideo = { actions += "原视频" }
                            )
                        }
                    }
                }
                waitFor("workspace")
                val back = onNodeWithTag("reader-back")
                val history = onNodeWithTag("unified_chat_drawer_button")
                val link = onNodeWithTag("reader_open_bilibili_button")
                val tabs = onNodeWithTag("reader_video_tabs").getUnclippedBoundsInRoot()
                assertTrue(back.getUnclippedBoundsInRoot().right <= history.getUnclippedBoundsInRoot().left)
                assertTrue(history.getUnclippedBoundsInRoot().right <= tabs.left)
                assertTrue(tabs.right <= link.getUnclippedBoundsInRoot().left)
                capture(320)
                back.assertIsDisplayed().performClick()
                history.assertIsDisplayed().performClick()
                link.assertIsDisplayed().performClick()
                onNodeWithTag("reader_subtitles_list").performScrollToIndex(31)
                onNodeWithTag("subtitle_cue_body_31").assertIsDisplayed()
                onNodeWithTag("chat-tab").performClick()
                onNodeWithTag("question").performTextInput("未发送")
                runOnIdle { width = 599.dp }
                onNodeWithTag("chat-tab").assertIsSelected()
                runOnIdle { width = 600.dp }
                onNodeWithTag("reader_top_bar").assertIsDisplayed()
                onNodeWithTag("reader_pane_divider").assertIsDisplayed()
                onNodeWithTag("reader_video_tabs").assertDoesNotExist()
                onNodeWithTag("question").assertTextContains("未发送")
                onNodeWithTag("subtitle_cue_body_31").assertIsDisplayed()
                capture(600)
                history.assertIsDisplayed().performClick()
                link.assertIsDisplayed().performClick()
                back.assertIsDisplayed().performClick()
                runOnIdle { width = 320.dp }
                onNodeWithTag("chat-tab").assertIsSelected()
                onNodeWithTag("reader-tab").performClick()
                onNodeWithTag("subtitle_cue_body_31").assertIsDisplayed()
                runOnIdle { assertEquals(listOf("返回", "历史", "原视频", "历史", "原视频", "返回"), actions) }
            }
        }
    }
}
