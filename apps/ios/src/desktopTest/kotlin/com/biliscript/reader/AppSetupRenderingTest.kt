package com.biliscript.reader

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.*
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toAwtImage
import androidx.compose.ui.graphics.toComposeImageBitmap
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.onboarding.OnboardingContent
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.theme.ReaderPalette
import com.biliscript.mobile.theme.ReaderThemeMode
import java.io.File
import javax.imageio.ImageIO
import org.jetbrains.skia.Image as SkiaImage
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class AppSetupRenderingTest {
    @Test fun anonymousFirstLaunchCanStartDirectlyAtLargeTextSize() {
        runDesktopComposeUiTest(width = 320, height = 720) {
            var started = false
            val logo = SkiaImage.makeFromEncoded(File("sample/logo.png").readBytes()).toComposeImageBitmap()
            setContent {
                SampleTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME, 130) {
                    OnboardingContent(false, false, false, false, false, null, {}, {}, { started = true }) {
                        Image(logo, null, it.size(64.dp).background(Color.White, MaterialTheme.shapes.large).padding(2.dp))
                    }
                }
            }
            onNodeWithTag("onboarding_screen").assertIsDisplayed()
            onNodeWithText("粘贴视频链接，或从 B 站分享给 BiliScript。").assertIsDisplayed()
            onNodeWithText("配置 AI · API Key").assertIsDisplayed()
            onNodeWithText("登录 B 站").assertIsDisplayed()
            onNodeWithText("直接开始").assertIsDisplayed()
            assertTrue(ImageIO.write(onRoot().captureToImage().toAwtImage(), "png",
                File("build/onboarding-320-flyme-light-130.png")))
            onNodeWithTag("onboarding_finish_button").performClick()
            runOnIdle { assertTrue(started) }
        }
    }

    @Test fun modelAndLoginReturnsUpdateTheGuideWithoutFinishingIt() {
        runDesktopComposeUiTest(width = 390, height = 760) {
            var configured by mutableStateOf(false)
            var loggedIn by mutableStateOf(false)
            var started = false
            setContent {
                SampleTheme(ReaderThemeMode.DARK, ReaderPalette.EDITORIAL, 100) {
                    OnboardingContent(configured, true, loggedIn, false, false, null,
                        { configured = true }, { loggedIn = true }, { started = true }) {}
                }
            }
            onNodeWithText("待完善").assertIsDisplayed()
            onNodeWithText("配置 AI · API Key").performClick()
            onNodeWithText("已配置").assertIsDisplayed()
            onNodeWithText("登录 B 站").performClick()
            onNodeWithText("已登录", useUnmergedTree = true).assertIsDisplayed()
            onNodeWithText("B 站账号").assertHasNoClickAction()
            onNodeWithText("登录 B 站").assertDoesNotExist()
            runOnIdle { assertFalse(started) }
            onNodeWithText("在应用内开始").performClick()
            runOnIdle { assertTrue(started) }
        }
    }
}
