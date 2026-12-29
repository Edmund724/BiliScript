package com.biliscript.reader

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import com.biliscript.mobile.reader.DanmakuOriginals
import com.biliscript.mobile.reader.formatTimestampSeconds
import com.biliscript.mobile.sample.SampleTheme
import java.net.URI
import java.util.concurrent.Executors
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class CommunityReaderTest {
    @Test fun replayLoadsHotCommentsAndJumpsToTheOriginalTimeOfEachMergedDanmaku() {
        val result = DesktopSession { yield() }.use { host ->
            runBlocking {
                host.reader.open()
                val payload = host.reader.evaluateWorker(buildJsonObject {},
                    "return JSON.stringify(await biliscriptCore.loadCommunity(session.clip));")
                assertTrue(host.replay.idle)
                payload.asObject()
            }
        }
        val comments = result.getValue("comments").jsonObject
        assertEquals("present", comments.string("status"))
        val entries = comments.getValue("comments").jsonArray.map { it.jsonObject }
        val latest = entries.single { it.string("source") == "latest" }
        assertEquals("新版已调整核查步骤。", latest.string("message"))
        assertEquals(1735689600, latest.getValue("publishedAt").jsonPrimitive.int)
        val comment = entries.single { it.string("source") == "hot" }
        assertEquals("离线热评样本建议先检查资料的出处。", comment.string("message"))
        assertEquals("还可以比对原文和字幕。", comment.getValue("subReplies").jsonArray.single().jsonObject.string("message"))
        val danmaku = result.getValue("danmaku").jsonObject
        assertEquals("present", danmaku.string("status"))
        val digest = danmaku.getValue("digest").jsonObject
        assertEquals(2, digest.getValue("sampledSegments").jsonPrimitive.int)
        runDesktopComposeUiTest(width = 320, height = 480) {
            var jumped = -1.0
            setContent { SampleTheme { DanmakuOriginals(digest) { jumped = it } } }
            onNodeWithText("这个样本提醒核对原始资料").assertDoesNotExist()
            onNodeWithText("合并弹幕原文").performClick()
            onNodeWithText("合并 2 条 · 合计 36 赞").assertIsDisplayed()
            onNodeWithText("这个样本提醒核对原始资料").assertIsDisplayed()
            onNodeWithText("这里的样本提醒核对原始资料！").assertIsDisplayed()
            onNodeWithText("0:12").performClick()
            runOnIdle { assertEquals(12.0, jumped, 0.001) }
            onNodeWithText("0:15").performClick()
            runOnIdle { assertEquals(15.0, jumped, 0.001) }
            onNodeWithText("合并弹幕原文").performClick()
            onNodeWithText("这里的样本提醒核对原始资料！").assertDoesNotExist()
        }
    }

    @Test fun deepRegenerationUsesTheDeepPromptOnceWithoutChangingTheDefault() = runBlocking {
        DesktopSession { yield() }.use { host ->
            val reader = host.reader
            val track = reader.open().tracks.first()
            suspend fun prompt(once: Boolean = false): String {
                checkNotNull(reader.summarize(track, deep = once) {})
                return host.replay.messages.first().jsonObject.string("content")
            }
            reader.chatSettings = reader.chatSettings.copy(overviewSummaryMode = "fast")
            val fast = prompt()
            val deep = prompt(once = true)
            assertNotEquals(fast, deep)
            assertEquals(fast, prompt())
            reader.chatSettings = reader.chatSettings.copy(overviewSummaryMode = "deep")
            assertEquals(deep, prompt())
        }
    }

    @Test fun everyOverviewUsesOnlyTheSelectedSourcesInOneSession() = runBlocking {
        DesktopSession { yield() }.use { host ->
            val reader = host.reader
            val video = reader.open()
            val track = video.tracks.first()
            val comment = "离线热评样本建议核对资料出处和字幕原文。"
            val danmaku = "离线弹幕样本在 0:12 提醒核对原始资料。"

            suspend fun generate(comments: Boolean, originals: Boolean): Overview {
                reader.chatSettings = reader.chatSettings.copy(
                    summaryIncludeComments = comments, summaryIncludeDanmaku = originals
                )
                val result = checkNotNull(reader.summarize(track) {})
                assertEquals(reader.danmaku(track), result.analysis["danmakuDigest"])
                assertNull(reader.danmaku(video.tracks.last()))
                assertTrue(host.replay.idle)
                return result
            }

            val both = generate(comments = true, originals = true)
            assertEquals(listOf(comment, danmaku), both.communitySupplement)
            assertTrue(host.replay.messages.toString().contains("<untrusted_community_context"))
            assertTrue(host.replay.messages.toString().contains("还可以比对原文和字幕。"))
            assertTrue(host.replay.messages.toString().contains("新版已调整核查步骤。"))
            val digest = checkNotNull(reader.danmaku(track))
            assertEquals(2, digest.getValue("totalRawCount").jsonPrimitive.int)

            assertEquals(listOf(comment), generate(comments = true, originals = false).communitySupplement)
            assertNull(reader.danmaku(track))
            assertFalse(host.replay.messages.toString().contains("这个样本提醒核对原始资料"))

            assertEquals(listOf(danmaku), generate(comments = false, originals = true).communitySupplement)
            assertEquals(digest, reader.danmaku(track))
            assertFalse(host.replay.messages.toString().contains("离线热评样本建议先检查资料的出处。"))

            val disabled = generate(comments = false, originals = false)
            assertTrue(disabled.communitySupplement.isEmpty())
            assertNull(reader.danmaku(track))
            assertFalse(host.replay.messages.toString().contains("<untrusted_community_context"))
        }
    }

    @Test fun communityAndModelRequestsCannotUseTheVideoAccountDuringGeneration() = runBlocking {
        lateinit var permitted: (String) -> Boolean
        val requests = mutableListOf<Pair<String, Boolean>>()
        val replay = Replay(::asset, fixture = { url, _ ->
            requests.add(url to permitted(url))
            null
        }) { yield() }
        val source = object : ReaderSource by replay, AccountAwareSource {
            override fun allowBiliSessionWhen(check: (String) -> Boolean) { permitted = check }
        }
        Executors.newSingleThreadExecutor().asCoroutineDispatcher().use { dispatcher ->
            val reader = CoreReader(dispatcher, source, ::installPlatform)
            try {
                val english = reader.open().tracks.single { it.code == replay.englishId }
                val track = reader.loadTrack(english)
                assertTrue(requests.any { it.first.contains("/x/player/") && it.second })
                requests.clear()
                reader.chatSettings = reader.chatSettings.copy(summaryIncludeComments = true, summaryIncludeDanmaku = true)
                replay.prepareOverview(track)
                val result = checkNotNull(reader.summarize(track) {})
                assertEquals(2, result.communitySupplement.size)
                assertEquals(
                    listOf("/v1/chat/completions", "/x/v2/dm/web/seg.so", "/x/v2/dm/web/seg.so",
                        "/x/v2/reply/main", "/x/v2/reply/main", "/x/v2/reply/reply"),
                    requests.map { URI(it.first).path }.sorted()
                )
                assertTrue(requests.none { it.second })
                assertTrue(permitted("https://api.bilibili.com/x/player/wbi/v2"))
                assertTrue(replay.idle)
            } finally {
                reader.close()
            }
        }
    }

    @Test fun chapterJumpStaysInTheReaderAndClosingDanmakuHidesTheExpandedOriginals() {
        DesktopSession { yield() }.use { host ->
            val reader = host.reader
            val video = runBlocking { reader.open() }
            val track = video.tracks.first()
            reader.chatSettings = reader.chatSettings.copy(summaryIncludeComments = true, summaryIncludeDanmaku = true)
            runDesktopComposeUiTest(width = 390, height = 844) {
                var opened: Double? = null
                setContent { ReaderApp(reader, prepared = video, copy = {}, onOpenVideo = { opened = it }) }
                onNodeWithTag("chat-tab").performClick()
                onNodeWithTag("reader_overview_generate").performClick()
                waitUntil(timeoutMillis = 15_000) { onAllNodesWithText("合并弹幕原文").fetchSemanticsNodes().isNotEmpty() }
                onNodeWithTag("reader_overview_community_section").performScrollTo().assertIsDisplayed()
                onNodeWithTag("reader_overview_chapter_jump_1").performScrollTo().performClick()
                onNodeWithTag("reader-tab").assertIsSelected()
                val cue = track.chapterIndex(60.0)
                onNodeWithTag("subtitle_cue_body_$cue").assertIsDisplayed()
                assertNull(opened)
                onNodeWithTag("chat-tab").performClick()
                onNodeWithTag("selected").assertTextEquals("已选 ${formatTimestampSeconds(track.cues[cue].from)}")
                onNodeWithText("合并弹幕原文").performScrollTo().performClick()
                onNodeWithText("0:15").performScrollTo().performClick()
                runOnIdle {
                    assertEquals(15.0, checkNotNull(opened), 0.001)
                    reader.chatSettings = reader.chatSettings.copy(summaryIncludeDanmaku = false, summaryIncludeComments = false)
                }
                onNodeWithText("合并弹幕原文").assertDoesNotExist()
                onNodeWithText("这里的样本提醒核对原始资料！").assertDoesNotExist()
                onNodeWithTag("reader_overview_refresh").performScrollTo().performClick()
                waitUntil(timeoutMillis = 15_000) {
                    reader.danmaku(track) == null && onAllNodesWithTag("reader_overview_refresh").fetchSemanticsNodes().isNotEmpty()
                }
                onNodeWithTag("reader_overview_community_section").assertDoesNotExist()
                onNodeWithTag("reader_overview_summary_text_0").performScrollTo().assertIsDisplayed()
            }
        }
    }

    @Test fun olderDigestsKeepDistinctExcerptsAndDropInvalidOrStaleRows() {
        runDesktopComposeUiTest(width = 320, height = 480) {
            var digest by mutableStateOf("""
                {"upItems":[{"timeSec":"3.5","content":"说明","count":"9","likes":"12","variants":[
                    {"timeSec":4,"content":" 说明 "},{"timeSec":5,"content":"补充"},{"timeSec":6,"content":"额外"}]}],
                 "featuredItems":[{"timeSec":7,"content":"重复","count":2,"variants":[{"timeSec":8,"content":"重复"}]},
                    {"timeSec":8,"content":"无效","count":4,"variants":[{"timeSec":-1,"content":"负数"},{"timeSec":"NaN","content":"非数字"}]}]}
            """.asObject())
            setContent { SampleTheme { DanmakuOriginals(digest) {} } }
            onNodeWithText("合并弹幕原文").performClick()
            onNodeWithText("UP 主 · 合并 9 条 · 合计 12 赞").assertIsDisplayed()
            onNodeWithText("说明").assertIsDisplayed()
            onNodeWithText("补充").assertIsDisplayed()
            onNodeWithText("额外").assertDoesNotExist()
            onNodeWithText("重复").assertDoesNotExist()
            onNodeWithText("无效").assertDoesNotExist()
            runOnIdle {
                digest = """{"featuredItems":[{"timeSec":3,"content":"旧版记录","count":2}]}""".asObject()
            }
            onNodeWithText("合并弹幕原文").assertDoesNotExist()
            onNodeWithText("补充").assertDoesNotExist()
        }
    }
}
