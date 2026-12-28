package com.biliscript.reader

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toAwtImage
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.settings.*
import com.biliscript.mobile.theme.ReaderPalette
import com.biliscript.mobile.theme.ReaderThemeMode
import java.io.File
import javax.imageio.ImageIO
import kotlinx.coroutines.CompletableDeferred
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class TransferLayoutTest {
    private fun scan(width: Int, height: Int) {
        runDesktopComposeUiTest(width = width, height = height) {
            var step by mutableStateOf<TransferStep>(TransferStep.Idle())
            val code = TransferStep.Code("ABCDEFGHIJKL", "1234-ABCD-5678", CompletableDeferred())
            val cancel = { step = TransferStep.Idle() }
            setContent {
                SampleTheme(ReaderThemeMode.DARK, ReaderPalette.EDITORIAL, 130) {
                    SettingsWorkspace(
                        statuses = SettingsSectionStatuses("", ""),
                        activeSection = SettingsSection.TRANSFER,
                        onSectionChange = {},
                        onBack = {},
                        paneLayout = { section -> transferPaneLayout(section, step) }
                    ) {
                        TransferContent(step, { step = code }, cancel, {}) { current ->
                            TransferCameraPanel(current.stage == TransferStep.Code.Stage.RECOGNIZED,
                                cancel, Modifier.fillMaxSize()) {
                                Box(Modifier.fillMaxSize().testTag("camera"))
                            }
                        }
                    }
                }
            }
            onNodeWithText("接收 API Key").performClick()
            onNodeWithText("扫描迁移二维码").performScrollTo().assertIsDisplayed().performClick()
            onNodeWithTag("camera").assertIsDisplayed()
            onNodeWithText("取消扫码").assertIsDisplayed()
            runOnIdle { code.stage = TransferStep.Code.Stage.RECOGNIZED }
            onNodeWithTag("camera").assertDoesNotExist()
            onNodeWithText("已识别二维码").assertIsDisplayed()
            assertTrue(ImageIO.write(onRoot().captureToImage().toAwtImage(), "png",
                File("build/transfer-recognized-${width}x$height-editorial-dark-130.png")))
            onNodeWithText("取消扫码").assertIsDisplayed().performClick()
            onNodeWithText("接收 API Key").assertIsDisplayed()
            val pane = onNodeWithTag("settings_detail_pane").getUnclippedBoundsInRoot()
            val panel = onNodeWithTag("settings_panel_transfer").getUnclippedBoundsInRoot()
            val back = onNodeWithTag("settings_back_button").getUnclippedBoundsInRoot()
            // 手机的标题栏覆盖内容窗格，双栏的标题栏位于窗格上方。
            val visibleTop = maxOf(pane.top, back.top + back.bottom)
            assertEquals((visibleTop + pane.bottom).value, (panel.top + panel.bottom).value, 1f)
        }
    }

    @Test fun reviewShowsUnsupportedCountAndOnlyAcceptsSupportedEntries() {
        runDesktopComposeUiTest(width = 320, height = 640) {
            val review = TransferStep.Review(listOf(
                TransferEntry(1, "search", "检索", "https://search.example", "", "add")
            ), skippedCount = 2)
            setContent {
                SampleTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME, 130) {
                    TransferContent(review, {}, {}, {}) {}
                }
            }
            onNodeWithText("已跳过本机不支持的 2 项凭据。").assertIsDisplayed()
            onNodeWithTag("transfer_entry_1").assertIsOn().performClick()
            onNodeWithText("已跳过本机不支持的 2 项凭据。").assertIsDisplayed()
            onNodeWithText("确认导入（0）").assertIsNotEnabled()
        }
    }

    @Test fun cameraAndCancelFitShortLandscapePane() = scan(720, 360)
    @Test fun receiverReturnsToCenterAfterScanningOnPhone() = scan(320, 640)
}
