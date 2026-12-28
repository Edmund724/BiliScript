package com.biliscript.reader

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toAwtImage
import androidx.compose.ui.hapticfeedback.HapticFeedback
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import com.biliscript.mobile.me.MobileProfile
import com.biliscript.mobile.navigation.MainTab
import com.biliscript.mobile.navigation.MobileTabShell
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.theme.*
import java.awt.image.BufferedImage
import java.io.File
import javax.imageio.ImageIO
import org.junit.Assert.*
import org.junit.Test

private fun SemanticsNodeInteraction.capturePill(name: String): BufferedImage {
    val bitmap = captureToImage().toAwtImage()
    val file = File("build/reports/pill-screenshots/$name.png")
    file.parentFile.mkdirs()
    check(ImageIO.write(bitmap, "png", file))
    return bitmap
}

@OptIn(ExperimentalTestApi::class)
class ApplePillEffectsTest {
    private fun checkPill(
        name: String, mode: ReaderThemeMode, palette: ReaderPalette,
        preferences: VisualPreferences, glass: Boolean
    ) = runDesktopComposeUiTest(width = 360, height = 464) {
        var selected by mutableStateOf(MainTab.ME)
        val haptics = mutableListOf<HapticFeedbackType>()
        val feedback = object : HapticFeedback {
            override fun performHapticFeedback(hapticFeedbackType: HapticFeedbackType) {
                haptics += hapticFeedbackType
            }
        }
        setContent {
            CompositionLocalProvider(
                LocalVisualPreferences provides preferences,
                LocalHapticFeedback provides feedback,
                LocalPillEffects provides ApplePillEffects
            ) {
                SampleTheme(mode, palette, 130) {
                    MobileTabShell(selected, { selected = it }, liveBackdropSupported = true) {
                        MobileProfile(
                            onOpenSettings = {}, onOpenWatchHistory = {},
                            onOpenFavorites = {}, onOpenWatchLater = {}, onOpenModels = {}
                        )
                    }
                }
            }
        }
        val shell = onNodeWithTag("main_tab_shell")
        val me = onNodeWithTag("main_tab_me")
        me.assertIsSelected()
        val rest = shell.capturePill("$name-rest")
        me.performTouchInput { down(center) }
        val pressed = shell.capturePill("$name-pressed")
        me.performTouchInput { up() }
        val pill = onNodeWithTag("main_bottom_nav_pill")
        val x = me.fetchSemanticsNode().boundsInRoot.center.x.toInt()
        val y = pill.fetchSemanticsNode().boundsInRoot.top.toInt() - 2
        assertEquals("玻璃边缘应能超出轨道，回退模式下保持原边界", glass, rest.getRGB(x, y) != pressed.getRGB(x, y))
        pill.performTouchInput {
            swipeLeft(startX = width * 5f / 6f, endX = centerX, durationMillis = 500)
        }
        onNodeWithTag("main_tab_chat").assertIsSelected()
        runOnIdle { assertEquals(listOf(HapticFeedbackType.SegmentTick), haptics) }
    }

    @Test fun backdropTracksBothContentAndLiveAccessibilityChanges() = runDesktopComposeUiTest(
        width = 390, height = 480
    ) {
        var showContrast by mutableStateOf(false)
        var preferences by mutableStateOf(VisualPreferences())
        setContent {
            CompositionLocalProvider(
                LocalVisualPreferences provides preferences,
                LocalPillEffects provides ApplePillEffects
            ) {
                SampleTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                    MobileTabShell(MainTab.ME, {}, liveBackdropSupported = true) {
                        val colors = BiliScriptTheme.colors
                        Row(Modifier.fillMaxSize()) {
                            Spacer(Modifier.weight(1f).fillMaxHeight().background(colors.canvas))
                            Spacer(Modifier.weight(1f).fillMaxHeight().background(
                                if (showContrast) colors.textPrimary else colors.canvas
                            ))
                        }
                    }
                }
            }
        }
        // 左半屏内容始终不变，只有实时背景模糊会让右侧深色影响左侧取样点。
        val pill = onNodeWithTag("main_bottom_nav_pill")
        fun leftSample() = pill.captureToImage().toAwtImage().run { getRGB(width / 2 - 13, height / 2) }
        val neutral = leftSample()
        runOnIdle { showContrast = true }
        val blended = leftSample()
        assertNotEquals(neutral, blended)
        runOnIdle { preferences = VisualPreferences(reducedTransparency = true) }
        val solid = leftSample()
        runOnIdle { showContrast = false }
        assertEquals(solid, leftSample())
        runOnIdle {
            showContrast = true
            preferences = VisualPreferences()
        }
        assertEquals(blended, leftSample())
    }

    @Test fun flymeLight() = checkPill(
        "flyme-light", ReaderThemeMode.LIGHT, ReaderPalette.FLYME, VisualPreferences(), glass = true
    )

    @Test fun flymeDark() = checkPill(
        "flyme-dark", ReaderThemeMode.DARK, ReaderPalette.FLYME, VisualPreferences(), glass = true
    )

    @Test fun editorialLight() = checkPill(
        "editorial-light", ReaderThemeMode.LIGHT, ReaderPalette.EDITORIAL, VisualPreferences(), glass = false
    )

    @Test fun editorialDark() = checkPill(
        "editorial-dark", ReaderThemeMode.DARK, ReaderPalette.EDITORIAL, VisualPreferences(), glass = false
    )

    @Test fun reducedMotion() = checkPill(
        "reduced-motion", ReaderThemeMode.LIGHT, ReaderPalette.FLYME, VisualPreferences(reducedMotion = true), glass = false
    )

    @Test fun reducedTransparency() = checkPill(
        "opaque", ReaderThemeMode.DARK, ReaderPalette.FLYME, VisualPreferences(reducedTransparency = true), glass = false
    )

    @Test fun highContrast() = checkPill(
        "high-contrast", ReaderThemeMode.LIGHT, ReaderPalette.FLYME, VisualPreferences(highContrast = true), glass = false
    )
}
