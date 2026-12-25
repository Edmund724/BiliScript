package com.biliscript.android

import android.content.res.Configuration
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.core.view.WindowCompat
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class SystemBarsTest {
    @get:Rule
    val compose = createAndroidComposeRule<MainActivity>()

    @Test
    fun configurationChangeKeepsTransparentNavigationBarAndIconAppearance() {
        val window = compose.activity.window
        val appearance = compose.runOnIdle {
            assertFalse(window.isNavigationBarContrastEnforced)
            val controller = WindowCompat.getInsetsController(window, window.decorView)
            val icons = controller.isAppearanceLightStatusBars to controller.isAppearanceLightNavigationBars
            window.decorView.dispatchConfigurationChanged(Configuration(compose.activity.resources.configuration))
            icons
        }
        compose.runOnIdle {
            assertFalse(window.isNavigationBarContrastEnforced)
            val controller = WindowCompat.getInsetsController(window, window.decorView)
            assertEquals(appearance.first, controller.isAppearanceLightStatusBars)
            assertEquals(appearance.second, controller.isAppearanceLightNavigationBars)
        }
    }
}
