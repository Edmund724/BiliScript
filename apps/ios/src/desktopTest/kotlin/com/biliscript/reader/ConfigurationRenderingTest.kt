package com.biliscript.reader

import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toAwtImage
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import androidx.compose.ui.text.TextLayoutResult
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.settings.*
import com.biliscript.mobile.theme.BiliConfirmDialog
import com.biliscript.mobile.theme.ReaderPalette
import com.biliscript.mobile.theme.ReaderThemeMode
import java.io.File
import javax.imageio.ImageIO
import kotlinx.coroutines.CompletableDeferred
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class ConfigurationRenderingTest {
    private fun review(width: Int, scale: Int) {
        val item = ModelInput(0, "https://service.example", "text", "fixture", true, "one",
            "模型", "custom", "openai", listOf("text"), false, true, true)
        val update = ConfigurationUpdate(listOf(item), listOf(item), listOf(item), null, null)
        val message = BackupPreview(update, AppearancePatch("light", "flyme", 100)).description
        runDesktopComposeUiTest(width = width, height = 480) {
            var confirmed = false
            setContent {
                SampleTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME, scale) {
                    BiliConfirmDialog("导入配置备份？", message, "确认导入", { confirmed = true }, {})
                }
            }
            val layouts = mutableListOf<TextLayoutResult>()
            onNodeWithText(message).performSemanticsAction(SemanticsActions.GetTextLayoutResult) {
                assertTrue(it(layouts))
            }
            assertFalse("密钥提示或最后一行被裁切", layouts.single().hasVisualOverflow)
            onNodeWithText(message).performTouchInput { swipeUp() }
            waitForIdle()
            assertTrue(ImageIO.write(onNode(isDialog()).captureToImage().toAwtImage(), "png",
                File("build/configuration-review-$width.png")))
            onNodeWithText("取消").assertIsDisplayed()
            onNodeWithText("确认导入").assertIsDisplayed().performClick()
            runOnIdle { assertTrue(confirmed) }
        }
    }

    @Test fun backupReviewShowsEveryWarning() = review(420, 100)
    @Test fun narrowBackupReviewKeepsWarningsAndActionsReachable() = review(320, 130)

    @Test fun narrowBackupPreservesAllThreeFileActions() {
        runDesktopComposeUiTest(width = 320, height = 680) {
            val actions = mutableListOf<String>()
            setContent {
                SampleTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME, 130) {
                    BackupActions(false, null, { actions += "share" }, { actions += "save" }, { actions += "import" })
                }
            }
            onNodeWithTag("settings_export_share_button").assertIsDisplayed().performClick()
            onNodeWithTag("settings_export_saf_button").assertIsDisplayed().performClick()
            onNodeWithTag("settings_import_button").assertIsDisplayed().performClick()
            runOnIdle { assertEquals(listOf("share", "save", "import"), actions) }
            assertTrue(ImageIO.write(onRoot().captureToImage().toAwtImage(), "png",
                File("build/configuration-backup-320-flyme-light-130.png")))
        }
    }

    @Test fun receiverAndRecognitionRemainCancellableAtLargeTextSize() {
        runDesktopComposeUiTest(width = 320, height = 630) {
            var step by mutableStateOf<TransferStep>(TransferStep.Idle())
            val code = TransferStep.Code("ABCDEFGHIJKL", "1234-ABCD-5678", CompletableDeferred())
            var copied = ""
            val cancel = { step = TransferStep.Idle() }
            setContent {
                SampleTheme(ReaderThemeMode.DARK, ReaderPalette.EDITORIAL, 130) {
                    TransferContent(step, { step = code }, cancel, { copied = it }) { state ->
                        TransferCameraPanel(state.stage == TransferStep.Code.Stage.RECOGNIZED,
                            cancel, Modifier.fillMaxSize()) {}
                    }
                }
            }
            onNodeWithText("接收 API Key").performClick()
            onNodeWithTag("transfer_code").assertIsDisplayed()
            onNodeWithText("复制接收码").performClick()
            runOnIdle { assertEquals(code.text, copied) }
            assertTrue(ImageIO.write(onRoot().captureToImage().toAwtImage(), "png",
                File("build/configuration-code-320-editorial-dark-130.png")))
            onNodeWithText("扫描迁移二维码").performClick()
            onNodeWithText("取消扫码").assertIsDisplayed()
            runOnIdle { code.stage = TransferStep.Code.Stage.RECOGNIZED }
            onNodeWithText("已识别二维码").assertIsDisplayed()
            onNodeWithText("取消扫码").performClick()
            onNodeWithTag("transfer_code").assertDoesNotExist()
            onNodeWithText("接收 API Key").assertIsDisplayed()
        }
    }

    @Test fun replacementRequiresItsOwnConfirmationAndCanBeRevokedBeforeSaving() {
        runDesktopComposeUiTest(width = 375, height = 850) {
            val review = TransferStep.Review(listOf(
                TransferEntry(0, "ai", "模型", "https://new.example", "https://old.example", "conflict"),
                TransferEntry(1, "asr", "转写", "https://asr.example", "", "add")
            ))
            setContent {
                SampleTheme(ReaderThemeMode.LIGHT, ReaderPalette.EDITORIAL, 100) {
                    TransferContent(review, {}, {}, {}) {}
                }
            }
            onNodeWithTag("transfer_entry_0").assertIsOff().performClick()
            onNodeWithText("允许替换").performClick()
            onNodeWithTag("transfer_entry_0").assertIsOn()
            onNodeWithText("确认导入（2）").assertIsDisplayed()
            onNodeWithTag("transfer_entry_0").performClick()
            onNodeWithTag("transfer_entry_0").assertIsOff()
            onNodeWithText("确认导入（1）").assertIsDisplayed()
            onNodeWithTag("transfer_entry_1").performClick()
            onNodeWithText("确认导入（0）").assertIsNotEnabled()
        }
    }
}
