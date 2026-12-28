package com.biliscript.reader

import androidx.compose.runtime.*
import androidx.compose.ui.graphics.toAwtImage
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.theme.ReaderPalette
import com.biliscript.mobile.theme.ReaderThemeMode
import java.io.File
import java.util.concurrent.atomic.AtomicLong
import javax.imageio.ImageIO
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class VideoCacheRenderingTest {
    private class Parts(bytes: Long, private val limitReady: CompletableDeferred<Unit>? = null) : VideoCachePort, TranscriptionCacheLimit {
        val size = AtomicLong(bytes)
        val limit = AtomicLong()
        var accept = true
        override fun videoCacheLimitBytes(): Long {
            limitReady?.let { runBlocking { it.await() } }
            return limit.get()
        }
        override fun setVideoCacheLimitBytes(bytes: Long): Boolean {
            if (!accept) return false
            limit.set(bytes)
            return true
        }
        val clearing = CompletableDeferred<Unit>()
        val result = CompletableDeferred<Boolean>()
        override fun videoCacheBytes() = size.get()
        override fun clearVideoCache(): Boolean = runBlocking {
            clearing.complete(Unit)
            result.await().also { if (it) size.set(0) }
        }
    }

    private fun options() = DesktopSession { yield() }.use { runBlocking { it.reader.storageOptions() } }

    @Test fun limitsUseTheWorkerChoicesAndNeverKeepConsentAcrossTranscription() {
        val options = options()
        val search = SettingsResources { File("sample", it).readText() }.entries.associateBy { it.item.id }
        assertEquals("视频缓存上限", search.getValue("storage.cacheMax").title)
        assertEquals("普通对话保留上限", search.getValue("storage.chatHistoryMax").title)
        runDesktopComposeUiTest(width = 320, height = 720) {
            val cache = Parts(128)
            var transcribing by mutableStateOf(false)
            setContent {
                SampleTheme(ReaderThemeMode.DARK, ReaderPalette.EDITORIAL, 130) {
                    VideoCacheSettings(cache, transcribing, options) { "$it B" }
                }
            }
            waitUntil { onAllNodesWithText("不限").fetchSemanticsNodes().isNotEmpty() }
            val picker = onNodeWithTag("settings_video_cache_limit")
            picker.performClick()
            onNodeWithText("50 MB").performClick()
            onNodeWithText("确认设置").assertIsDisplayed()
            runOnIdle { transcribing = true }
            picker.assertIsNotEnabled()
            onNodeWithText("确认设置").assertDoesNotExist()
            runOnIdle { transcribing = false }
            picker.assertIsEnabled().performClick()
            onNodeWithText("150 MB").performClick()
            onNodeWithText("取消").performClick()
            assertEquals(0L, cache.limit.get())
            onNodeWithText("不限").assertIsDisplayed()
            picker.performClick()
            onNodeWithText("50 MB").performClick()
            onNodeWithText("确认设置").performClick()
            waitUntil { cache.limit.get() == 50L * 1024 * 1024 }
            picker.assertIsEnabled().assertTextContains("50 MB").performClick()
            onNodeWithText("不限").performClick()
            waitUntil { cache.limit.get() == 0L }
            onNodeWithText("确认设置").assertDoesNotExist()
            assertFalse(cache.clearing.isCompleted)
        }
    }

    @Test fun ordinaryHistoryOnlyChangesOnConfirmationAndCanReturnToUnlimited() {
        val options = options()
        runDesktopComposeUiTest(width = 360, height = 780) {
            val cache = Parts(128).apply { limit.set(50L * 1024 * 1024) }
            val changes = mutableListOf<Int>()
            var limit by mutableIntStateOf(0)
            setContent {
                SampleTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME, 130) {
                    VideoCacheSettings(cache, false, options, historyLimit = { choices ->
                        OrdinaryHistoryLimit(choices, limit) { changes += it; limit = it }
                    }) { "$it B" }
                }
            }
            waitUntil { onAllNodesWithText("50 MB").fetchSemanticsNodes().isNotEmpty() }
            val picker = onNodeWithTag("settings_chat_history")
            picker.assertTextContains("普通对话保留上限").assertTextContains("不限").performClick()
            onNodeWithText("20 条").performClick()
            onNodeWithText("最多保留 20 条普通对话？").assertIsDisplayed()
            onNodeWithText("下次保存普通对话时开始清理，保留当前和最近的普通对话。视频对话和书架内容不受影响。").assertIsDisplayed()
            onNodeWithText("取消").performClick()
            runOnIdle { assertTrue(changes.isEmpty()) }
            picker.assertTextContains("不限").performClick()
            onNodeWithText("50 条").performClick()
            onNodeWithText("确认设置").performClick()
            picker.assertTextContains("50 条").performClick()
            onNodeWithText("不限").performClick()
            onNodeWithText("确认设置").assertDoesNotExist()
            picker.assertTextContains("不限")
            runOnIdle { assertEquals(listOf(50, 0), changes) }
            assertEquals(50L * 1024 * 1024, cache.limit.get())
            assertFalse(cache.clearing.isCompleted)
        }
    }

    @Test fun historyNeverTakesTheVideoLimitPositionAndRemainsAvailableOnReadFailure() {
        val options = options()
        runDesktopComposeUiTest(width = 360, height = 780) {
            val limitReady = CompletableDeferred<Unit>()
            val cache = Parts(128, limitReady).apply { limit.set(-1) }
            var current by mutableIntStateOf(0)
            try {
                setContent {
                    SampleTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME, 130) {
                        VideoCacheSettings(cache, false, options, historyLimit = { choices ->
                            OrdinaryHistoryLimit(choices, current) { current = it }
                        }) { "$it B" }
                    }
                }
                onNodeWithTag("settings_cache_bytes").assertTextEquals("…")
                onNodeWithTag("settings_chat_history").assertDoesNotExist()
            } finally {
                limitReady.complete(Unit)
            }
            waitUntil { onAllNodesWithText("128 B").fetchSemanticsNodes().isNotEmpty() }
            onNodeWithText("无法读取缓存上限，请重新打开设置。").assertIsDisplayed()
            val history = onNodeWithTag("settings_chat_history")
            history.assertIsEnabled().assertTextContains("不限").performClick()
            onNodeWithText("20 条").performClick()
            onNodeWithText("确认设置").performClick()
            history.assertTextContains("20 条")
            assertEquals(-1L, cache.limit.get())
            assertFalse(cache.clearing.isCompleted)
        }
    }

    @Test fun failedLimitChangeRereadsThePreviousChoiceWithoutClearingData() {
        val options = options()
        runDesktopComposeUiTest(width = 390, height = 844) {
            val cache = Parts(96).apply {
                limit.set(150L * 1024 * 1024)
                accept = false
            }
            setContent {
                SampleTheme(ReaderThemeMode.LIGHT) {
                    VideoCacheSettings(cache, false, options) { "$it B" }
                }
            }
            waitUntil { onAllNodesWithText("150 MB").fetchSemanticsNodes().isNotEmpty() }
            onNodeWithTag("settings_video_cache_limit").performClick()
            onNodeWithText("50 MB").performClick()
            onNodeWithText("确认设置").performClick()
            waitUntil { onAllNodesWithText("无法确认清理结果", substring = true).fetchSemanticsNodes().isNotEmpty() }
            onNodeWithTag("settings_video_cache_limit").assertIsEnabled().assertTextContains("150 MB")
            onNodeWithTag("settings_cache_bytes").assertTextEquals("96 B")
            assertFalse(cache.clearing.isCompleted)
        }
    }

    @Test fun failedByteQueryDoesNotReportAnEmptyCacheOrOfferDeletion() {
        runDesktopComposeUiTest(width = 320, height = 520) {
            val cache = Parts(-1)
            setContent {
                SampleTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME, 130) {
                    VideoCacheSettings(cache, false) { "$it B" }
                }
            }
            waitUntil { onAllNodesWithText("读取失败").fetchSemanticsNodes().isNotEmpty() }
            onNodeWithTag("settings_cache_bytes").assertTextEquals("读取失败")
            onNodeWithTag("settings_clear_cache_button").assertIsNotEnabled()
            onNodeWithText("无法读取缓存，请重新打开设置。").assertIsDisplayed()
        }
    }

    @Test fun transcribingDismissesOldConsentAndConfirmedCleanupStaysBusyUntilRemeasured() {
        runDesktopComposeUiTest(width = 320, height = 720) {
            val cache = Parts(128)
            var transcribing by mutableStateOf(false)
            setContent {
                SampleTheme(ReaderThemeMode.DARK, ReaderPalette.EDITORIAL, 130) {
                    VideoCacheSettings(cache, transcribing) { "$it B" }
                }
            }
            waitUntil { onAllNodesWithText("128 B").fetchSemanticsNodes().isNotEmpty() }
            val clear = onNodeWithTag("settings_clear_cache_button")
            clear.performClick()
            onNodeWithText("确认清空").assertIsDisplayed()
            runOnIdle { transcribing = true }
            clear.assertIsNotEnabled()
            onNodeWithText("确认清空").assertDoesNotExist()
            runOnIdle { transcribing = false }
            onNodeWithText("确认清空").assertDoesNotExist()
            clear.performClick()
            val dialog = onNode(isRoot() and hasAnyDescendant(hasText("确认清空")))
            assertTrue(ImageIO.write(dialog.captureToImage().toAwtImage(), "png",
                File("build/clear-cache-320-editorial-dark-130.png")))
            try {
                onNodeWithText("确认清空").performClick()
                waitUntil { cache.clearing.isCompleted }
                clear.assertIsNotEnabled()
                clear.assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "处理中"))
            } finally {
                cache.result.complete(true)
            }
            waitUntil { onAllNodesWithText("0 B").fetchSemanticsNodes().isNotEmpty() }
            clear.assertIsNotEnabled()
        }
    }
}
