package com.biliscript.reader

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.toAwtImage
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.settings.VideoOpenMode
import java.io.File
import javax.imageio.ImageIO
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class TranscriptionPreviewTest {
    private val link = "https://www.bilibili.com/video/av42?p=3"
    private val attempt = TranscriptionAttempt("part-3", link)
    private val starting = """{"message":"正在获取 B 站音轨","fraction":0}""".asObject()
    private val first = """{
        "message":"已转写 2 个音频片段","fraction":0.4,"preview":{
          "completedChunkIndices":[0,3],"totalChunks":null,
          "islands":[
            {"startSec":33,"startChunkIndex":3,"items":[{"from":33.4,"to":35,"content":"后半段原文"}]},
            {"startSec":0,"startChunkIndex":0,"items":[{"from":2,"to":3,"content":"开头原文"}]}
          ]
        }
    }""".asObject()
    private val next = """{
        "message":"已转写 3/4 个音频片段","fraction":0.75,"preview":{
          "completedChunkIndices":[0,1,3],"totalChunks":4,
          "islands":[
            {"startSec":0,"startChunkIndex":0,"items":[
              {"from":2,"to":3,"content":"开头原文"},{"from":12,"to":16,"content":"新增原文"}]},
            {"startSec":33,"startChunkIndex":3,"items":[{"from":33.4,"to":35,"content":"后半段原文"}]}
          ]
        }
    }""".asObject()

    @Test fun previewTracksCompletedIslandsAndOnlyExplicitStopCancelsTheAttempt() {
        runDesktopComposeUiTest(width = 320, height = 720) {
            var frame by mutableStateOf(attempt.frame(starting))
            var destination by mutableStateOf(VideoOpenMode.READER)
            var stops = 0
            var opened = ""
            setContent {
                SampleTheme(fontSizeScale = 130) {
                    frame?.let { current ->
                        TranscriptionPreview(
                            current, destination, onOpenVideo = { opened = checkNotNull(current.attempt.videoUrl).playbackUrl(it) },
                            onStop = { stops++ }
                        )
                    }
                }
            }
            val button = onNodeWithTag("transcription_preview")
            val dialog = onNodeWithTag("transcription_preview_dialog")
            button.assertDoesNotExist()
            runOnIdle { frame = attempt.frame(first) }
            button.assertIsDisplayed().performClick()
            dialog.assertIsDisplayed()
            val notice = onNodeWithTag("subtitle_asr_preview_header")
            onNodeWithText("转写完成后打开阅读器").assertIsDisplayed()
            notice.assertIsDisplayed()
            onNodeWithTag("subtitle_asr_chunk_progress").assertDoesNotExist()
            onNodeWithTag("subtitle_cue_body_0").assertTextContains("开头原文").assertIsNotEnabled()
            onNodeWithTag("subtitle_cue_body_1").assertTextContains("后半段原文").performTouchInput { longClick() }
            onNodeWithTag("subtitle_selection_capsule").assertDoesNotExist()
            onNodeWithTag("subtitle_cue_timestamp_1").performClick()
            runOnIdle { assertEquals("$link&t=33", opened) }
            onNodeWithTag("reader_subtitle_search").performTextInput("原文")
            onNodeWithTag("subtitle_search_match_count").assertTextEquals("1/2")
            val beforeTotal = JsonObject(next.getValue("preview").jsonObject + ("totalChunks" to JsonNull))
            val early = JsonObject(next + ("preview" to beforeTotal))
            runOnIdle {
                frame = attempt.frame(next)
                // 已持久化的同一批结果晚于分片总数通知到达。
                attempt.frame(early)?.let { frame = it }
            }
            onNodeWithTag("subtitle_search_match_count").assertTextEquals("1/3")
            onNodeWithTag("subtitle_asr_chunk_progress").assertTextEquals("已完成 3/4 个片段")
            onNodeWithTag("subtitle_cue_body_1").assertTextContains("新增原文")
            val image = File("build/reports/reader-screenshots/transcription-320-130.png")
            image.parentFile.mkdirs()
            assertTrue(ImageIO.write(dialog.captureToImage().toAwtImage(), "png", image))
            onNodeWithTag("transcription_preview_close").performClick()
            dialog.assertDoesNotExist()
            runOnIdle {
                assertEquals(0, stops)
                assertNull(attempt.frame(first))
            }
            button.performClick()
            onNodeWithTag("reader_subtitle_search").assertTextContains("原文")
            onNodeWithTag("subtitle_asr_cancel_button").performClick().assertIsNotEnabled()
            runOnIdle {
                assertEquals(1, stops)
                destination = VideoOpenMode.COPY
                frame = TranscriptionAttempt("part-3", link).frame(first)
            }
            dialog.assertDoesNotExist()
            button.assertIsEnabled().performClick()
            onNodeWithTag("reader_subtitle_search").assert(!hasText("原文"))
            onNodeWithText("转写完成后复制字幕和总结要求").assertIsDisplayed()
            runOnIdle {
                destination = VideoOpenMode.SHARE
                frame = TranscriptionAttempt("part-3", link).frame(first)
            }
            button.performClick()
            onNodeWithText("转写完成后打开系统分享").assertIsDisplayed()
            runOnIdle { frame = null }
            dialog.assertDoesNotExist()
            button.assertDoesNotExist()
            runOnIdle { assertEquals(1, stops) }
        }
    }
}
