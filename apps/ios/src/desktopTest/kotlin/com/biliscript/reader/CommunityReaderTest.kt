package com.biliscript.reader

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import com.biliscript.mobile.reader.DanmakuOriginals
import com.biliscript.mobile.sample.SampleTheme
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
        val comment = comments.getValue("comments").jsonArray.single().jsonObject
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
