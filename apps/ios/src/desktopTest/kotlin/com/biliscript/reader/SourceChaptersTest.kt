package com.biliscript.reader

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import java.util.concurrent.Executors
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class SourceChaptersTest {
    private fun chapterVideo(
        native: Boolean, nextFrame: suspend (Int) -> Unit = {}, run: (CoreReader, Video, () -> Unit) -> Unit
    ) {
        val meta = asset("meta.json").asObject()
        val bvid = meta.string("sampleBvid")
        val view = """{"code":0,"data":{
            "bvid":"$bvid","aid":${meta.string("sampleAid")},"title":"双语课程",
            "desc":"0:00 简介开篇\n0:17 简介实例\n1:00 简介结尾",
            "owner":{"name":"BiliScript","mid":42},"pages":[
                {"cid":${meta.string("sampleCid")},"page":1,"part":"示例","duration":461}
            ]}}"""
        val bundle = asset("bundles.json").asObject().getValue(bvid).jsonObject
        val points = Json.parseToJsonElement("""[
            {"content":"原站导论","from":0,"to":60},
            {"content":"原站实例","from":60,"to":461}
        ]""")
        val player = JsonObject(bundle + ("data" to JsonObject(
            bundle.getValue("data").jsonObject + ("view_points" to points)
        )))
        val replay = Replay(::asset, fixture = { url, _ ->
            when {
                "/x/web-interface/view?" in url -> view
                !native && "/x/web-interface/nav" in url -> """{"code":0,"data":{"wbi_img":{
                    "img_url":"https://i0.hdslb.com/bfs/wbi/0123456789abcdef0123456789abcdef.png",
                    "sub_url":"https://i0.hdslb.com/bfs/wbi/fedcba9876543210fedcba9876543210.png"
                }}}"""
                !native && "/x/web-interface/view/conclusion/get?" in url && "w_rid=" in url ->
                    """{"code":0,"data":{"code":0,"model_result":{"result_type":2,"summary":"查看原始资料。",
                        "outline":[{"title":"核对信息","timestamp":42,
                        "part_outline":[{"timestamp":43,"content":"比对两个来源"}]}]}}}"""
                native && "/x/player/" in url -> player.toString()
                else -> null
            }
        }, nextFrame = nextFrame)
        val source = object : ReaderSource by replay {
            override var model: ChatModel? by mutableStateOf(null)
        }
        Executors.newSingleThreadExecutor().asCoroutineDispatcher().use { dispatcher ->
            val reader = CoreReader(dispatcher, source, ::installPlatform)
            try {
                val video = runBlocking { reader.open() }
                run(reader, video) {
                    replay.prepareOverview(video.tracks.first().copy(code = "zh"))
                    source.model = replay.model
                }
            } finally {
                runBlocking { reader.close() }
            }
        }
    }

    @Test fun descriptionAndOfficialChaptersOpenTheOriginalVideoWithoutAModel() {
        chapterVideo(native = false) { reader, video, configure ->
            assertEquals(listOf(0.0, 17.0, 60.0), video.sourceChapters.map { it.timeSec })
            assertEquals(listOf(17.0, 60.0, 461.0), video.sourceChapters.map { it.toSec })
            val opened = mutableListOf<String>()
            runDesktopComposeUiTest(width = 390, height = 844) {
                setContent {
                    ReaderApp(reader, prepared = video, copy = {}, onModels = configure,
                        onOpenVideo = { opened += video.url.playbackUrl(it) })
                }
                onNodeWithTag("chat-tab").performClick()
                onNodeWithText("简介时间轴").assertIsDisplayed()
                onNodeWithText("简介实例").assertIsDisplayed()
                onNodeWithTag("reader_overview_generate").assertDoesNotExist()
                onNodeWithTag("reader_overview_chapter_jump_1").performClick()
                waitUntil(timeoutMillis = 15_000) {
                    onAllNodesWithText("B 站 AI 总结").fetchSemanticsNodes().isNotEmpty()
                }
                onNodeWithText("查看原始资料。").performScrollTo().assertIsDisplayed()
                onNodeWithText("核对信息").performScrollTo().assertIsDisplayed()
                onNodeWithTag("reader_official_chapter_jump_0").performScrollTo().performClick()
                onNodeWithTag("chat-tab").assertIsSelected()
                runOnIdle {
                    assertEquals(listOf(video.url.playbackUrl(17.0), video.url.playbackUrl(42.0)), opened)
                    assertFalse(reader.configured)
                }
            }
        }
    }

    @Test fun nativeChaptersStayUsableBeforeDuringAndAfterGeneration() {
        val release = CompletableDeferred<Unit>()
        chapterVideo(native = true, nextFrame = { release.await() }) { reader, video, configure ->
            assertEquals(listOf("原站导论", "原站实例"), video.sourceChapters.map { it.title })
            val opened = mutableListOf<Double?>()
            runDesktopComposeUiTest(width = 840, height = 860) {
                try {
                    setContent {
                        ReaderApp(reader, prepared = video, copy = {}, onModels = configure, onOpenVideo = { opened += it })
                    }
                    onNodeWithText("简介实例").assertDoesNotExist()
                    onNodeWithText("B 站章节").assertIsDisplayed()
                    onNodeWithText("B 站 AI 总结").assertDoesNotExist()
                    onNodeWithText("原站实例").assertIsDisplayed()
                    onNodeWithTag("setup-chat").assertDoesNotExist()
                    val jump = onNodeWithTag("reader_overview_chapter_jump_1")
                    jump.performClick()
                    onNodeWithTag("reader_overview_open_ai_settings").performClick()
                    onNodeWithTag("reader_overview_generate").performClick()
                    onNodeWithTag("reader_overview_progress").assertIsDisplayed()
                    onNodeWithText("原站实例").assertIsDisplayed()
                    jump.performClick()
                    release.complete(Unit)
                    waitUntil(timeoutMillis = 15_000) {
                        onAllNodesWithTag("reader_overview_summary_text_0").fetchSemanticsNodes().isNotEmpty()
                    }
                    onNodeWithTag("reader_overview_summary_text_0").assertTextContains("AI 幻觉", substring = true)
                    // 生成完成后，核心将简介里的时间线作为正式概览的章节。
                    jump.performScrollTo().performClick()
                    onNodeWithText("简介实例").assertIsDisplayed()
                    runOnIdle { assertEquals(listOf(60.0, 60.0, 17.0), opened) }
                } finally {
                    release.complete(Unit)
                }
            }
        }
    }
}
