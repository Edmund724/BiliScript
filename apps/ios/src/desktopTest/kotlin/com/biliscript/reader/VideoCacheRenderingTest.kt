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
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class VideoCacheRenderingTest {
    private class Parts(bytes: Long) : VideoCachePort {
        val size = AtomicLong(bytes)
        val clearing = CompletableDeferred<Unit>()
        val result = CompletableDeferred<Boolean>()
        override fun videoCacheBytes() = size.get()
        override fun clearVideoCache(): Boolean = runBlocking {
            clearing.complete(Unit)
            result.await().also { if (it) size.set(0) }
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
