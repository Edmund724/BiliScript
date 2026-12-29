package com.biliscript.reader

import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import com.biliscript.mobile.reader.ReadingArchive
import java.util.concurrent.Executors
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class DiagramSeekingTest {
    private val jumps = mutableListOf<Double?>()
    private val flow = """~~~biliscript-flow
        |{"title":"请求链","nodes":["浏览器","网关","缓存"],
        |"steps":[{"label":"绕过","detail":"访问网关","path":[0,1],"timestamp":125},
        |{"label":"命中","detail":"直接读取缓存","path":[0,2],"timestamp":462}]}
        |~~~""".trimMargin()
    private val chart = """~~~biliscript-chart
        |{"title":"请求量","x":["甲","乙"],"timestamps":[125,150],
        |"series":[{"type":"line","name":"记录数","values":[2,4]}]}
        |~~~""".trimMargin()

    private fun stream(content: String) =
        """data: {"choices":[{"index":0,"delta":{"content":${JsonPrimitive(content)}},"finish_reason":"stop"}]}""" +
            "\n\ndata: [DONE]\n\n"

    private fun replay(answer: String, untimedChinese: Boolean = false, duration: Int? = null) = Replay({ name ->
        val data = asset(name)
        if (duration != null && name == "meta.json") {
            JsonObject(data.asObject() + ("sampleDuration" to JsonPrimitive(duration))).toString()
        } else data
    }, fixture = { url, _ ->
        when {
            url == "https://service.test/v1/chat/completions" -> stream(answer)
            untimedChinese && url.endsWith("-en.json") ->
                """{"body":[{"from":1,"to":150,"content":"EN-1 timestamped"}]}"""
            untimedChinese && url.endsWith("-zh.json") ->
                """{"body":[{"from":0,"to":0,"content":"中文无时间字幕"}]}"""
            else -> null
        }
    }) { yield() }

    private fun show(
        source: ReaderSource,
        archive: ReadingArchive? = null,
        restore: String? = null,
        test: ComposeUiTest.(Video) -> Unit
    ) {
        Executors.newSingleThreadExecutor().asCoroutineDispatcher().use { dispatcher ->
            val reader = CoreReader(dispatcher, source, ::installPlatform)
            try {
                val video = runBlocking { reader.open() }
                val reading = archive?.let { ReadingState(it, video, restore) }
                runDesktopComposeUiTest(width = 900, height = 960) {
                    setContent {
                        ReaderApp(reader, copy = {}, prepared = video, reading = reading,
                            onBack = {}, onOpenVideo = { jumps += it })
                    }
                    test(video)
                }
            } finally {
                runBlocking { reader.close() }
            }
        }
    }

    private fun ComposeUiTest.ask() {
        onNodeWithTag("question").performTextInput("用图表说明")
        onNodeWithTag("send").performClick()
    }

    private fun ComposeUiTest.waitFor(matcher: SemanticsMatcher) {
        waitUntil(timeoutMillis = 15_000) { onAllNodes(matcher, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
    }

    @Test fun flowUsesFirstTrackAndRejectsTimestampsAfterTheVideoEnds() {
        show(replay(flow)) { video ->
            assertTrue(video.tracks.first().timestampsReliable)
            assertTrue(video.tracks.last().timestampsReliable)
            assertEquals(461.0, video.duration, 0.0)
            ask()
            waitFor(hasText("访问网关"))
            onNodeWithContentDescription("跳转到 02:05").assertIsDisplayed().performClick()
            onNodeWithContentDescription("下一项").performClick()
            onNodeWithText("直接读取缓存").assertIsDisplayed()
            onNodeWithContentDescription("跳转到 07:42").assertDoesNotExist()
            assertEquals(listOf(125.0), jumps)
        }
    }

    @Test fun unknownDurationKeepsTheFlowVisibleWithoutSeekingEvenAtZero() {
        val start = flow.replace("\"timestamp\":125", "\"timestamp\":0")
        show(replay(start, duration = 0)) { video ->
            assertEquals(0.0, video.duration, 0.0)
            assertTrue(video.tracks.first().timestampsReliable)
            ask()
            waitFor(hasText("访问网关"))
            onNodeWithContentDescription("跳转到 00:00").assertDoesNotExist()
            assertTrue(jumps.isEmpty())
        }
    }

    private class Archive : ReadingArchive {
        private val records = mutableMapOf<String, String>()
        override fun visit(clip: String, title: String, author: String, url: String, coverUrl: String): String? = null
        override fun select(clip: String, track: String, seconds: Double) {}
        override fun read(clip: String, track: String) = records[track]
        override fun readOverview(clip: String, track: String, revision: String): String? = null
        override fun cacheOverview(clip: String, track: String, revision: String, data: String) = true
        override fun save(clip: String, track: String, data: String, preview: String, conversationChanged: Boolean): Boolean {
            records[track] = data
            return true
        }
    }

    @Test fun chartRechecksTimingOnSwitchAndWhenRestoringTheSavedConversation() {
        val archive = Archive()
        val first = replay(chart, untimedChinese = true, duration = 150)
        val english = first.englishId
        show(object : ReaderSource by first {}, archive) {
            assertEquals("中文无时间字幕", it.tracks.first().cues.single().content)
            assertFalse(it.tracks.first().timestampsReliable)
            ask()
            waitFor(hasTestTag("diagram_chart_plot"))
            onNodeWithContentDescription("跳转到 02:05").assertDoesNotExist()
            onNodeWithTag("reader-actions").performClick()
            onNodeWithTag("subtitle_track_picker").performClick()
            onNodeWithTag("track-$english").performClick()
            waitFor(hasText("EN-1", substring = true))
            ask()
            waitFor(hasTestTag("diagram_chart_plot"))
            onNodeWithContentDescription("跳转到 02:05").performClick()
            assertEquals(listOf(125.0), jumps)
        }
        val restored = replay(chart, untimedChinese = true, duration = 150)
        show(object : ReaderSource by restored {}, archive, english) {
            waitFor(hasText("EN-1", substring = true))
            waitFor(hasTestTag("diagram_chart_plot"))
            onNodeWithContentDescription("下一项").performClick()
            onNodeWithContentDescription("跳转到 02:30").performClick()
            assertEquals(listOf(125.0, 150.0), jumps)
        }
    }
}
