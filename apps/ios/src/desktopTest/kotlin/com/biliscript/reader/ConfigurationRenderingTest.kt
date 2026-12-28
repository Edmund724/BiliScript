package com.biliscript.reader

import androidx.compose.ui.graphics.toAwtImage
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.settings.BackupActions
import com.biliscript.mobile.theme.ReaderPalette
import com.biliscript.mobile.theme.ReaderThemeMode
import java.io.File
import javax.imageio.ImageIO
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class ConfigurationRenderingTest {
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
}
